use hantek6xx4_lib::{
    CaptureOptions, Channel, Config, Scope, Sweep, UsbTransport, VoltsPerDiv, protocol as p,
};
use std::time::Instant;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const COUNT: usize = 100;

fn profile() -> Result<Config> {
    let mut cfg = Config::default();
    cfg.channels[0].enabled = false;
    cfg.channels[1].enabled = false;
    cfg.channels[2].volts_per_div = VoltsPerDiv::from_index(6)?;
    cfg.channels[3].volts_per_div = VoltsPerDiv::from_index(7)?;
    cfg.trigger.source = Channel::Ch4;
    cfg.trigger.level = 152;
    cfg.trigger.sweep = Sweep::Normal;
    cfg.validate()?;
    Ok(cfg)
}

// Emit only the fixed, non-unit-specific parts of the V1.00/E005 profile.
fn export(cfg: &Config) {
    let mask = cfg.channel_mask();
    let k = p::channel_mode(cfg.enabled_count(), cfg.timebase);
    let interval = p::sample_interval_ns(cfg.timebase, k);
    let t = &cfg.trigger;
    let ranges = cfg.channels.map(|c| c.volts_per_div.index());
    let adc = p::adc_register_writes(mask, ranges, cfg.timebase);
    let (a, b) = p::cmd_relays(&cfg.channels);
    let mut steps = Vec::new();
    let mut step =
        |cmd: &[u8], delay: u64| steps.push(format!("{{\"bytes\":{cmd:?},\"delay\":{delay}}}"));
    for (chip, reg, value, delay) in p::INIT_SEQUENCE {
        step(&p::spi_write(chip, reg, value), delay);
    }
    step(
        &p::spi_write(p::SpiChip::Adc, 0x55, p::adc_gain_register(100, k)),
        0,
    );
    for &(reg, value) in &adc {
        step(&p::spi_write(p::SpiChip::Adc, reg, value), 3);
    }
    step(&p::cmd_timebase(cfg.timebase), 0);
    step(
        &p::cmd_horizontal(
            interval,
            cfg.buffer_len,
            t.horizontal_position_percent,
            0xe005,
        ),
        0,
    );
    step(&a, 4);
    step(&b, 50);
    for (reg, value) in adc {
        step(&p::spi_write(p::SpiChip::Adc, reg, value), 3);
    }
    step(
        &p::cmd_trigger_source(cfg.timebase, mask, t.source.index(), false),
        0,
    );
    let zeros = cfg
        .channels
        .map(|c| hantek6xx4_lib::zero_code_for_position(c.position, c.volts_per_div, k));
    let bytes = cfg.buffer_len * p::frame_stride(cfg.enabled_count()) as u32;
    assert_eq!((k, ranges, bytes), (4, [8, 8, 6, 7], 8192));
    println!(
        "{{\"steps\":[{}],\"zero\":{:?},\"counts\":{},\"interval\":{},\"count\":{},\"bytes\":{},",
        steps.join(","),
        zeros,
        hantek6xx4_lib::counts_per_div(k),
        interval,
        COUNT,
        bytes
    );
    println!(
        "\"level\":{:?},\"edge\":{:?},\"reset\":{:?},\"start\":{:?},\"state\":{:?},\"status\":{:?},\"stop\":{:?},\"readback\":{:?},\"preamble\":{:?}}}",
        p::cmd_trigger_level(t.level),
        p::cmd_trigger_mode_edge(t.slope),
        p::CMD_RESET,
        p::cmd_start(t.sweep),
        p::CMD_STATE,
        p::CMD_BUFFER_STATUS,
        p::CMD_STOP,
        p::cmd_readback(bytes),
        p::preamble()
    );
}

fn main() -> Result<()> {
    let cfg = profile()?;
    let mut args = std::env::args().skip(1);
    let (Some(target), None) = (args.next(), args.next()) else {
        return Err("usage: dual BUS:DEVICE | --profile".into());
    };
    if target == "--profile" {
        export(&cfg);
        return Ok(());
    }
    let (bus, addr) = target.split_once(':').ok_or("expected BUS:DEVICE")?;
    let address = (bus.parse::<u8>()?, addr.parse::<u8>()?);
    let dev = UsbTransport::devices()?
        .into_iter()
        .find(|d| (d.bus, d.address) == address && (d.vendor_id, d.product_id) == (0x04b5, 0x6cde))
        .ok_or("scope not found")?;
    let mut scope = Scope::open_device(dev)?;
    let info = scope.info();
    if info.name != "6000" || info.pcb_version != "V1.00" || info.fpga_version != 0xe005 {
        return Err("unsupported board".into());
    }
    scope.configure(&cfg)?;
    let mut times = [0.0; COUNT];
    let start = Instant::now();
    for (i, time) in times.iter_mut().enumerate() {
        let arm = Instant::now();
        let capture = scope.capture(CaptureOptions::default());
        *time = arm.elapsed().as_secs_f64() * 1000.0;
        let frame = match capture {
            Ok(frame) => frame,
            Err(err) => {
                eprintln!("{i} complete, 1 failed, stopping");
                scope.stop()?;
                return Err(err.into());
            }
        };
        if !frame.triggered || frame.samples[2].len() != 4096 || frame.samples[3].len() != 4096 {
            scope.stop()?;
            return Err("incomplete or untriggered capture".into());
        }
        if i == COUNT - 1 {
            for ch in [Channel::Ch3, Channel::Ch4] {
                let samples = &frame.samples[ch.index()];
                let vpp = frame.code_to_volts(ch, *samples.iter().max().unwrap())
                    - frame.code_to_volts(ch, *samples.iter().min().unwrap());
                println!("{ch:?}: {vpp:.3} Vpp");
            }
        }
    }
    let rate = COUNT as f64 / start.elapsed().as_secs_f64();
    scope.stop()?;
    times.sort_unstable_by(f64::total_cmp);
    println!(
        "{COUNT} triggered, 0 failed · {rate:.2} frames/s · median {:.2} ms · p95 {:.2} ms · missed edges unknown",
        (times[49] + times[50]) / 2.0,
        times[94]
    );
    Ok(())
}

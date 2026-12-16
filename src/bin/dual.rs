use hantek6xx4_lib::{
    CaptureOptions, Channel, Config, Coupling, Scope, Sweep, TimeBase, UsbTransport, VoltsPerDiv,
    protocol as p,
};
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const COUNT: usize = 100;
// The Windows read path expands raw ADC deltas by 1.28 before measuring
// eight divisions over 255 codes. Keep fractional precision and headroom.
const COUNTS_PER_DIV: f64 = 255.0 / (8.0 * 1.28);

fn profile() -> Result<Config> {
    let mut cfg = Config::default();
    cfg.channels[0].enabled = false;
    cfg.channels[1].enabled = false;
    cfg.channels[2].volts_per_div = VoltsPerDiv::from_index(6)?;
    cfg.channels[3].volts_per_div = VoltsPerDiv::from_index(7)?;
    cfg.trigger.source = Channel::Ch4;
    cfg.trigger.level = (128.0 + COUNTS_PER_DIV).round() as u8;
    cfg.trigger.sweep = Sweep::Normal;
    cfg.validate()?;
    Ok(cfg)
}

// One representative timebase per ADC mode. Only expose masks for which
// the driver actually selects that mode, including nonadjacent pairs.
fn adc_profile(timebase: TimeBase, slot: u8) -> Result<String> {
    let k = 1u8 << slot;
    let gain = p::spi_write(p::SpiChip::Adc, 0x55, p::adc_gain_register(100, k));
    let counts = COUNTS_PER_DIV;
    let mut zero = Vec::new();
    for index in 0..VoltsPerDiv::COUNT {
        let range = VoltsPerDiv::from_index(index)?;
        zero.push([0, 128, 255].map(|pos| hantek6xx4_lib::zero_code_for_position(pos, range, k)));
    }
    let adc = (1u8..=15)
        .map(|mask| {
            if p::channel_mode(mask.count_ones() as usize, timebase) != k {
                return Vec::new();
            }
            p::adc_register_writes(mask, [8; 4], timebase)
                .into_iter()
                .map(|(reg, value)| p::spi_write(p::SpiChip::Adc, reg, value))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    Ok(format!(
        "{{\"slot\":{slot},\"inputs\":{k},\"gain\":{gain:?},\"counts\":{counts},\"zero\":{zero:?},\"adc\":{adc:?}}}"
    ))
}

// Export protocol tables from the pinned driver, without any per-unit data or USB access.
fn export(cfg: &Config) -> Result<()> {
    const FPGA: u16 = 0xe005;
    const DEPTHS: [u32; 5] = [4096, 8192, 16384, 32768, 65536];
    const POSITIONS: [u8; 5] = [10, 25, 50, 75, 90];
    let base = TimeBase::from_index(8)?; // 1 µs/div
    let single = TimeBase::from_index(6)?;
    let dual = TimeBase::from_index(7)?;
    let modes = [
        adc_profile(single, 0)?,
        adc_profile(dual, 1)?,
        adc_profile(base, 2)?,
    ]
    .join(",");
    // Register 0x2b encodes an ordered pair, not four independent nibbles.
    // Repeating the same range gives the single-input encoding.
    let pair_gain = (0..VoltsPerDiv::COUNT)
        .map(|a| {
            (0..VoltsPerDiv::COUNT)
                .map(|b| {
                    let word = p::adc_register_writes(3, [a, b, 8, 8], dual)[4].1;
                    if a == b {
                        assert_eq!(word, p::adc_register_writes(1, [a, 8, 8, 8], single)[4].1);
                    }
                    word
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let steps = p::INIT_SEQUENCE
        .iter()
        .map(|&(chip, reg, value, delay)| {
            let bytes = p::spi_write(chip, reg, value);
            format!("{{\"bytes\":{bytes:?},\"delay\":{delay}}}")
        })
        .collect::<Vec<_>>()
        .join(",");
    let routes_at = |timebase| {
        (1u8..=15)
            .map(|mask| {
                Channel::ALL.map(|ch| p::cmd_trigger_source(timebase, mask, ch.index(), false))
            })
            .collect::<Vec<_>>()
    };
    let routes = [single, dual, base, TimeBase::from_index(9)?].map(routes_at);
    let mut times = Vec::new();
    for index in 6..=20 {
        let timebase = TimeBase::from_index(index)?;
        let route = usize::from(index.min(9) - 6);
        assert_eq!(routes_at(timebase), routes[route]);
        let k = p::channel_mode(1, timebase);
        let slot = k.trailing_zeros();
        assert!((1..=usize::from(k)).all(|n| p::channel_mode(n, timebase) == k));
        let interval = p::sample_interval_ns(timebase, k);
        // The plot uses 250 samples/div even at the fixed-rate interleaved settings.
        let us = interval / 4.0;
        let clock = p::cmd_timebase(timebase);
        let horizontal = DEPTHS.map(|samples| {
            POSITIONS.map(|percent| p::cmd_horizontal(interval, samples, percent.into(), FPGA))
        });
        times.push(format!(
            "{{\"us\":{us},\"slot\":{slot},\"intervalNs\":{interval},\"clock\":{clock:?},\"horizontal\":{horizontal:?},\"route\":{route}}}"
        ));
    }
    let mut ranges = Vec::new();
    for index in 0..VoltsPerDiv::COUNT {
        let range = VoltsPerDiv::from_index(index)?;
        let volts = range.volts();
        let gain = p::adc_register_writes(15, [index, 8, 8, 8], base)[4].1;
        let mut channels = cfg.channels;
        channels[0].volts_per_div = range;
        let (dc, _) = p::cmd_relays(&channels);
        channels[0].coupling = Coupling::Ac;
        let (ac, _) = p::cmd_relays(&channels);
        ranges.push(format!(
            "{{\"volts\":{volts},\"gain\":{gain},\"dc\":{},\"ac\":{}}}",
            dc[2], ac[2]
        ));
    }
    let depths = DEPTHS.map(|samples| {
        let layouts = (1..=4)
            .take_while(|&n| samples * p::frame_stride(n) as u32 <= 65536)
            .map(|enabled| {
                let stride = p::frame_stride(enabled);
                let bytes = samples * stride as u32;
                let readback = p::cmd_readback(bytes);
                format!("{{\"stride\":{stride},\"bytes\":{bytes},\"readback\":{readback:?}}}")
            })
            .collect::<Vec<_>>()
            .join(",");
        format!("{{\"samples\":{samples},\"layouts\":[{layouts}]}}")
    });
    let counters = |standard, max| {
        (1..=max)
            .map(|line| p::video_line_counter(standard, line))
            .collect::<Vec<_>>()
    };
    use hantek6xx4_lib::{
        VideoStandard::{Ntsc, PalSecam},
        VideoSync,
    };
    let video = p::cmd_video_trigger(PalSecam, VideoSync::AllLines, false, 128);
    println!(
        "{{\"positions\":{POSITIONS:?},\"video\":{video:?},\"pal\":{:?},\"ntsc\":{:?},",
        counters(PalSecam, 625),
        counters(Ntsc, 525)
    );
    println!(
        "\"init\":[{steps}],\"ranges\":[{}],\"times\":[{}],\"modes\":[{modes}],\"pairGain\":{pair_gain:?},\"routes\":{routes:?},\"depths\":[{}],\"count\":{COUNT},\"samples\":{},\"fpga\":{FPGA},",
        ranges.join(","),
        times.join(","),
        depths.join(","),
        cfg.buffer_len,
    );
    println!(
        "\"rising\":{:?},\"falling\":{:?},\"reset\":{:?},\"normal\":{:?},\"auto\":{:?},\"state\":{:?},\"status\":{:?},\"stop\":{:?},\"preamble\":{:?}}}",
        p::cmd_trigger_mode_edge(hantek6xx4_lib::Slope::Rising),
        p::cmd_trigger_mode_edge(hantek6xx4_lib::Slope::Falling),
        p::CMD_RESET,
        p::cmd_start(Sweep::Normal),
        p::cmd_start(Sweep::Auto),
        p::CMD_STATE,
        p::CMD_BUFFER_STATUS,
        p::CMD_STOP,
        p::preamble()
    );
    Ok(())
}

// Keep the edge phase across reads: a missing word can straddle two USB transfers.
#[derive(Default)]
struct RollCheck {
    samples: usize,
    high: Option<bool>,
    edge: Option<usize>,
    intervals: usize,
    irregular: usize,
}

impl RollCheck {
    fn push(&mut self, high: bool) {
        if self.high.replace(high).is_some_and(|prev| prev != high)
            && let Some(previous) = self.edge.replace(self.samples)
        {
            self.intervals += 1;
            // 1 kHz compensation at 25 kS/s: 12 or 13 samples per half-cycle.
            if !(12..=13).contains(&(self.samples - previous)) {
                self.irregular += 1;
            }
        }
        self.samples += 1;
    }
}

fn roll(scope: &mut Scope<UsbTransport>) -> Result<()> {
    scope.start_roll()?;
    let start = Instant::now();
    let mut check = RollCheck::default();
    let mut reads = 0;
    let mut previous = start;
    let mut longest = Duration::ZERO;
    while start.elapsed() < Duration::from_secs(2) {
        std::thread::sleep(Duration::from_millis(25));
        let before = Instant::now();
        let frame = scope.poll_roll()?;
        // Include both USB polls, not just the time between completed transfers.
        longest = longest.max(previous.elapsed());
        previous = before;
        if longest >= Duration::from_millis(600) {
            return Err("possible RAM overrun: poll window exceeded 600 ms".into());
        }
        let ch4 = &frame.samples[3];
        if frame.sample_interval_ns != 40_000.0
            || frame.samples.iter().any(|s| s.len() != ch4.len())
        {
            return Err("unexpected roll layout or interval".into());
        }
        if !ch4.is_empty() {
            reads += 1;
        }
        for &code in ch4 {
            check.push((f64::from(code) - 128.0) * frame.volts_per_div[3] > COUNTS_PER_DIV);
        }
    }
    let rate = check.samples as f64 / start.elapsed().as_secs_f64();
    println!(
        "{} samples/input · {rate:.0} S/s · {reads} nonempty reads · longest poll window {:.1} ms · {} irregular / {} CH4 half-cycles",
        check.samples,
        longest.as_secs_f64() * 1000.0,
        check.irregular,
        check.intervals
    );
    if !(24_500.0..=25_500.0).contains(&rate) || check.intervals < 3900 || check.irregular != 0 {
        return Err(
            "roll continuity check failed; verify the 1 kHz compensation probe on CH4".into(),
        );
    }
    Ok(())
}

fn main() -> Result<()> {
    let mut cfg = profile()?;
    let mut args = std::env::args().skip(1);
    let usage = "usage: dual BUS:DEVICE [--roll] | --profile";
    let target = args.next().ok_or(usage)?;
    let streaming = match (args.next().as_deref(), args.next()) {
        (None, None) => false,
        (Some("--roll"), None) if target != "--profile" => true,
        _ => return Err(usage.into()),
    };
    if target == "--profile" {
        return export(&cfg);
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
    if streaming {
        cfg.timebase = TimeBase::from_index(20)?;
        for channel in &mut cfg.channels {
            channel.enabled = true;
        }
        scope.configure(&cfg)?;
        let result = roll(&mut scope);
        scope.stop()?;
        return result;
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
                let span = samples.iter().max().unwrap() - samples.iter().min().unwrap();
                let vpp = f64::from(span) * frame.volts_per_div[ch.index()] / COUNTS_PER_DIV;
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

use hantek6xx4_lib::{
    CaptureOptions, Channel, Config, Frame, Scope, Transport, UsbTransport, VoltsPerDiv,
};
use std::f64::consts::TAU;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::time::Duration;

type Result<T, E = Box<dyn std::error::Error>> = std::result::Result<T, E>;
const OFF: [u8; 4] = [0x30, 0, 1, 0];
const POINTS: usize = 4096;

// HTHardDll ddsSetFAOC: one 48-bit phase increment, Q22 midpoint, gain and burst count.
fn settings(trim: u16) -> Result<[u8; 28]> {
    if !(820..=1228).contains(&trim) {
        return Err("missing or out-of-range DDS trim".into());
    }
    let mut cmd = [0; 28];
    cmd[0] = 0x35;
    let increment = ((1000u128 << 48) * 2048 / 409_400_000_000) as u64;
    cmd[2..8].copy_from_slice(&increment.to_le_bytes()[..6]);
    cmd[8..12].copy_from_slice(&(1u32 << 22).to_le_bytes());
    let gain = (500 * 2048 * u32::from(trim) / (3500 * 1024)) as u16;
    cmd[12..14].copy_from_slice(&gain.to_le_bytes());
    cmd[14] = 63; // 64 cycles, even if the host stops responding
    cmd[16..20].copy_from_slice(&(1u32 << 21).to_le_bytes());
    cmd[20..22].copy_from_slice(&1023u16.to_le_bytes());
    cmd[26] = 1;
    Ok(cmd)
}

fn program(scope: &mut Scope<UsbTransport>) -> Result<()> {
    let bytes = scope.transport_mut().control_in(0xa2, 0x15e0, 4)?;
    let trim = u16::from_le_bytes(bytes.get(2..4).ok_or("short DDS trim read")?.try_into()?);
    let params = settings(trim)?;
    scope.send(&[0x34, 0, 5, 0])?; // DDS, single burst
    scope.send(&params)?;
    scope.send(&[0x33, 0, 0xff, 0x0f])?;
    let mut packet = [0; 502];
    packet[0] = 0x32;
    for start in (0..POINTS).step_by(250) {
        let count = (POINTS - start).min(250);
        packet[1] = count as u8;
        for i in 0..count {
            let phase = TAU * (start + i) as f64 / POINTS as f64;
            let code = (2048.0 - 2047.0 * phase.sin()) as i16 - 2048;
            packet[2 + i * 2..4 + i * 2].copy_from_slice(&code.to_le_bytes());
        }
        scope.send(&packet[..2 + count * 2])?;
    }
    Ok(())
}

fn burst(scope: &mut Scope<UsbTransport>) -> Result<Frame> {
    scope.send(&[0x30, 0, 0, 0])?;
    scope.send(&[0x34, 0, 0x45, 0])?;
    scope.send(&[0x34, 0, 5, 0])?;
    std::thread::sleep(Duration::from_millis(5));
    Ok(scope.capture(CaptureOptions::default())?)
}

fn report(label: &str, frame: &Frame, channel: Channel) -> Result<f64> {
    let samples = frame.channel(channel).ok_or("missing channel")?;
    let low = frame.code_to_volts(channel, *samples.iter().min().ok_or("empty frame")?);
    let high = frame.code_to_volts(channel, *samples.iter().max().ok_or("empty frame")?);
    println!(
        "{label} {channel:?}: {} samples, {} ns/sample, {low:.3} to {high:.3} V, {:.3} Vpp, frame trigger={}",
        samples.len(),
        frame.sample_interval_ns,
        high - low,
        frame.triggered
    );
    Ok(high - low)
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let (target, flag, path, sine, calibration) = match args.as_slice() {
        [target, flag, path] => (target, flag, path, Channel::Ch1, None),
        [target, flag, cal, path] if cal == "--ch2-cal" => {
            (target, flag, path, Channel::Ch1, Some(Channel::Ch2))
        }
        [target, flag, cal, path] if cal == "--ch4-cal" => {
            (target, flag, path, Channel::Ch3, Some(Channel::Ch4))
        }
        _ => {
            return Err(
                "usage: loopback BUS:DEVICE --enable-sine [--ch2-cal|--ch4-cal] OUTPUT.csv".into(),
            );
        }
    };
    if flag != "--enable-sine" || std::path::Path::new(path).try_exists()? {
        return Err("explicit --enable-sine and a new output file are required".into());
    }
    let (bus, addr) = target.split_once(':').ok_or("expected BUS:DEVICE")?;
    let pair = (bus.parse::<u8>()?, addr.parse::<u8>()?);
    let device = UsbTransport::devices()?
        .into_iter()
        .find(|d| (d.bus, d.address) == pair)
        .ok_or("scope not found")?;
    let mut scope = Scope::open_device(device)?;
    let info = scope.info();
    if info.fpga_version != 0xe005 || info.pcb_version != "V1.00" || info.name != "6000" {
        return Err(format!(
            "unsupported board: {} {} {:04x}",
            info.name, info.pcb_version, info.fpga_version
        )
        .into());
    }
    scope.send(&OFF)?;
    let mut cfg = Config::default();
    for ch in Channel::ALL {
        cfg.channels[ch.index()].enabled = ch == sine || Some(ch) == calibration;
    }
    cfg.channels[sine.index()].volts_per_div = VoltsPerDiv::from_index(6)?;
    if let Some(cal) = calibration {
        cfg.channels[cal.index()].volts_per_div = VoltsPerDiv::from_index(7)?;
        cfg.trigger.source = cal;
        cfg.trigger.level = 152; // About +0.5 V at 500 mV/div.
    }
    scope.configure(&cfg)?;
    let baseline = scope.capture(CaptureOptions::default())?;
    if let Some(cal) = calibration {
        report("Before", &baseline, cal)?;
    }
    let before = report("Before", &baseline, sine)?;
    if before > 0.15 {
        return Err("unexpected input signal; refusing to enable output".into());
    }
    program(&mut scope)?;
    let active = burst(&mut scope);
    scope
        .send(&OFF)
        .map_err(|e| format!("output shutdown failed: {e}; disconnect USB power"))?;
    std::thread::sleep(Duration::from_millis(80));
    let after = scope.capture(CaptureOptions::default())?;
    let frame = active?;
    let amplitude = report("Burst", &frame, sine)?;
    let residual = report("After", &after, sine)?;
    let samples = &frame.samples[sine.index()];
    if let Some(cal) = calibration {
        report("Burst", &frame, cal)?;
        report("After", &after, cal)?;
        if frame.samples[cal.index()].len() != samples.len() {
            return Err("unequal channel lengths".into());
        }
    }
    let mut file = BufWriter::new(File::create_new(path)?);
    if let Some(cal) = calibration {
        write!(file, "time_ns")?;
        for ch in [sine, cal] {
            let n = ch.index() + 1;
            write!(file, ",ch{n}_adc,ch{n}_volts")?;
        }
        writeln!(file)?;
    } else {
        writeln!(file, "time_ns,adc,volts")?;
    }
    for (i, &code) in samples.iter().enumerate() {
        write!(
            file,
            "{},{},{}",
            i as f64 * frame.sample_interval_ns,
            code,
            frame.code_to_volts(sine, code)
        )?;
        if let Some(cal) = calibration {
            let code = frame.samples[cal.index()][i];
            write!(file, ",{},{}", code, frame.code_to_volts(cal, code))?;
        }
        writeln!(file)?;
    }
    file.flush()?;
    if residual > 0.15 || amplitude < 0.2 {
        return Err("loopback did not show an isolated burst".into());
    }
    Ok(())
}

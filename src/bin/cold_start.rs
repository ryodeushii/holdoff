//! Record bare-input zero drift without depending on WebUSB permission.
use hantek6xx4_lib::{
    CaptureOptions, Channel, Config, DeviceEvent, DeviceInfo, DeviceMonitor, Scope, TimeBase,
    Transport, UsbTransport, VoltsPerDiv, protocol as p,
};
use sha2::{Digest, Sha256};
use std::{
    env,
    io::{self, Write},
    sync::mpsc::Receiver,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const DEPTH: u32 = 16_384; // Maximum accepted by the pinned driver's Config::validate.
const FRAMES: usize = 64;

fn only_scope() -> Result<DeviceInfo> {
    match UsbTransport::devices()?.as_slice() {
        [device] => Ok(*device),
        _ => Err("connect exactly one 04b5:6cde scope".into()),
    }
}

fn tables(usb: &mut UsbTransport) -> Result<[u8; 32]> {
    let info = usb.control_in(p::REQ_AREA, p::AREA_INFO, p::INFO_LEN)?;
    let (name, pcb, _) = p::parse_info(&info);
    if name != "6000" || pcb != "V1.00" {
        return Err("expected 6000 / V1.00".into());
    }
    let offset = usb.control_in(p::REQ_AREA, p::AREA_CALIBRATION, p::CAL_WORDS * 2)?;
    let gain = usb.control_in(p::REQ_AREA, p::AREA_AMPLITUDE, (p::AMP_WORDS + 1) * 2)?;
    p::Calibration::from_bytes(&offset)?;
    p::AmpCalibration::from_bytes(&gain).ok_or("invalid stored gain table")?;
    Ok(Sha256::new()
        .chain_update(offset)
        .chain_update(gain)
        .finalize()
        .into())
}

fn reconnect(
    events: &Receiver<DeviceEvent>,
    original: DeviceInfo,
    timeout: Duration,
) -> Result<DeviceInfo> {
    let deadline = Instant::now() + timeout;
    let mut present = false;
    let mut removed = false;
    loop {
        let event = events.recv_timeout(
            deadline
                .checked_duration_since(Instant::now())
                .ok_or("reconnect deadline expired")?,
        )?;
        match event {
            DeviceEvent::Connected(dev) if removed && dev.bus == original.bus => return Ok(dev),
            DeviceEvent::Connected(dev) if dev == original && !present => {
                present = true;
                eprintln!("Armed on {dev}. Disconnect and reconnect this scope on the same bus.");
            }
            DeviceEvent::Disconnected(dev) if dev == original && present => removed = true,
            _ => return Err("unexpected USB scope change; refusing to select a device".into()),
        }
    }
}

fn moments(data: &[u8]) -> (f64, f64) {
    let mut sum = 0;
    let mut squares = 0;
    for &byte in data {
        let x = i64::from(byte) - 128;
        sum += x;
        squares += x * x;
    }
    let n = data.len() as f64;
    let mean = sum as f64 / n;
    (mean, (squares as f64 / n - mean * mean).sqrt())
}

fn record(scope: &mut Scope<UsbTransport>, start: Instant, visits: &[u64]) -> Result<()> {
    let mut out = io::stdout().lock();
    writeln!(
        out,
        "visit_s,channel,mV_div,frame,arm_ms,end_ms,samples,triggered,mean_minus_128,sigma"
    )?;
    for &visit in visits {
        thread::sleep(Duration::from_secs(visit).saturating_sub(start.elapsed()));
        for ch in [Channel::Ch2, Channel::Ch4] {
            for (index, mv) in [(0, 2), (1, 5)] {
                let mut cfg = Config {
                    buffer_len: DEPTH,
                    timebase: TimeBase::from_index(6)?,
                    ..Config::default()
                };
                cfg.trigger.source = ch;
                for (i, input) in cfg.channels.iter_mut().enumerate() {
                    input.enabled = i == ch.index();
                }
                cfg.channels[ch.index()].volts_per_div = VoltsPerDiv::from_index(index)?;
                scope.configure(&cfg)?;
                let mut total = 0.0;
                for frame in 1..=FRAMES {
                    let arm = start.elapsed().as_millis();
                    let capture = scope.capture(CaptureOptions::default())?;
                    let end = start.elapsed().as_millis();
                    // The driver already removes 16 stale samples on untriggered reads.
                    let data = &capture.samples[ch.index()];
                    let expected = if capture.triggered { DEPTH } else { DEPTH - 16 };
                    if data.len() != expected as usize || capture.sample_interval_ns != 1.0 {
                        return Err("unexpected sample rate or length".into());
                    }
                    let (mean, sigma) = moments(data);
                    total += mean;
                    writeln!(
                        out,
                        "{visit},{},{mv},{frame},{arm},{end},{},{},{mean:.6},{sigma:.6}",
                        ch.index() + 1,
                        data.len(),
                        capture.triggered
                    )?;
                }
                out.flush()?;
                eprintln!(
                    "+{:.1}s {ch:?} {mv} mV/div: {:+.3} codes",
                    start.elapsed().as_secs_f64(),
                    total / FRAMES as f64
                );
            }
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    let [mode, address] = args.as_slice() else {
        return Err("usage: cold_start --now|--arm BUS:DEVICE".into());
    };
    let dev = only_scope()?;
    if *address != format!("{:03}:{:03}", dev.bus, dev.address) {
        return Err(format!(
            "expected current scope address {:03}:{:03}",
            dev.bus, dev.address
        )
        .into());
    }
    let (target, visits, expected): (_, &[u64], _) = match mode.as_str() {
        "--now" => (dev, &[0], None),
        "--arm" => {
            let digest = tables(&mut UsbTransport::open_device(dev)?)?;
            let (_monitor, events) = DeviceMonitor::channel()?;
            let next = reconnect(&events, dev, Duration::from_secs(3600))?;
            (next, &[0, 60, 300, 600, 1200], Some(digest))
        }
        _ => return Err("use --now or --arm".into()),
    };
    let start = Instant::now();
    eprintln!(
        "{mode} {target} origin_unix_ms={}",
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis()
    );
    if only_scope()? != target {
        return Err("scope changed".into());
    }
    let mut usb = UsbTransport::open_device(target)?;
    let digest = tables(&mut usb)?;
    if expected.is_some_and(|old| old != digest) {
        return Err("different stored tables after reconnect".into());
    }
    let mut scope = Scope::new(usb)?;
    if scope.info().fpga_version != 0xe005 {
        return Err("expected FPGA E005".into());
    }
    let result = record(&mut scope, start, visits);
    let stopped = scope.stop();
    result?;
    stopped?;
    if tables(scope.transport_mut())? != digest {
        return Err("stored tables changed during acquisition".into());
    }
    eprintln!("Complete. Stored tables match.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use DeviceEvent::{Connected, Disconnected};
    const OLD: DeviceInfo = DeviceInfo {
        bus: 1,
        address: 7,
        vendor_id: 0x04b5,
        product_id: 0x6cde,
    };
    const NEW: DeviceInfo = DeviceInfo { address: 8, ..OLD };

    fn replay(events: &[DeviceEvent]) -> Result<DeviceInfo> {
        let (tx, rx) = std::sync::mpsc::channel();
        for &event in events {
            tx.send(event)?;
        }
        drop(tx);
        reconnect(&rx, OLD, Duration::from_secs(1))
    }

    #[test]
    fn requires_removal_before_reopening_on_same_bus() {
        assert_eq!(
            replay(&[Connected(OLD), Disconnected(OLD), Connected(NEW)]).unwrap(),
            NEW
        );
        assert!(replay(&[Connected(OLD), Connected(NEW)]).is_err());
        assert!(
            replay(&[
                Connected(OLD),
                Disconnected(OLD),
                Connected(DeviceInfo { bus: 2, ..NEW })
            ])
            .is_err()
        );
        assert!(replay(&[Connected(OLD), Disconnected(OLD)]).is_err());
    }

    #[test]
    fn raw_signed_mean_and_population_noise() {
        assert_eq!(moments(&[0, 255]), (-0.5, 127.5));
        assert_eq!(moments(&[152; 16384]), (24.0, 0.0));
    }
}

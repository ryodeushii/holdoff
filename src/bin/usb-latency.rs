use hantek6xx4_lib::{Transport, UsbTransport};
use std::time::Instant;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (Some(target), None) = (args.next(), args.next()) else {
        return Err("usage: usb-latency BUS:DEVICE".into());
    };
    let (bus, addr) = target.split_once(':').ok_or("expected BUS:DEVICE")?;
    let address = (bus.parse::<u8>()?, addr.parse::<u8>()?);
    let device = UsbTransport::devices()?
        .into_iter()
        .find(|d| (d.bus, d.address) == address && (d.vendor_id, d.product_id) == (0x04b5, 0x6cde))
        .ok_or("running scope not found")?;
    let mut usb = UsbTransport::open_device(device)?;
    let info = usb.control_in(0xa2, 0x1580, 71)?;
    if info.len() != 71
        || !info[6..14].starts_with(b"6000")
        || !matches!(info[10], 0 | 255)
        || &info[14..19] != b"V1.00"
        || !matches!(info[19], 0 | 255)
    {
        return Err("unrecognized board".into());
    }
    let mut times = [0.0; 20];
    for t in &mut times {
        let start = Instant::now();
        let reply = usb.control_in(0xa2, 0x1580, 71)?;
        *t = start.elapsed().as_secs_f64() * 1000.0;
        if reply != info {
            return Err("board information changed during trial".into());
        }
    }
    times.sort_unstable_by(f64::total_cmp);
    println!(
        "6000 V1.00 · 20 identity reads · median {:.3} ms · p95 {:.3} ms",
        (times[9] + times[10]) / 2.0,
        times[18]
    );
    for (name, offset, size, marker) in [
        ("Offset", 0x1600, 1154, 0xfbcf),
        ("Gain", 0x1b00, 578, 0xfacf),
    ] {
        let data = usb.control_in(0xa2, offset, size)?;
        if data.len() != size {
            return Err(format!("short {name} table").into());
        }
        let valid = u16::from_le_bytes([data[size - 2], data[size - 1]]) == marker;
        println!(
            "{name} marker: {}",
            if valid { "present" } else { "missing" }
        );
    }
    Ok(())
}

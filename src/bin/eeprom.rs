use rusb::{DeviceHandle, GlobalContext};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::time::Duration;

type Result<T, E = Box<dyn std::error::Error>> = std::result::Result<T, E>;
const SIZE: usize = 8192;
const PACKET: usize = 64;
const TIMEOUT: Duration = Duration::from_secs(1);
const CPUCS: u16 = 0xe600;
const FIRMWARE: &str = "references/vend_ax.bin";
const IMAGE_LEN: usize = 3475;
const SHA256: &str = "d3d6e797fad6e931bd438165193ee76978180c55b4a13289a5970c71ba6dfe33";
const USAGE: &str = "eeprom check | compare FIRST SECOND | backup BUS:DEVICE --load-ram --confirmed-24lc64 OUTPUT | inspect DUMP | boot BUS:DEVICE --load-ram DUMP | repair BUS:DEVICE DUMP [--write-header ORIGINAL_SHA256]";

// Only accept the reviewed V1.00 image. Never use dump-supplied USB write addresses.
const BOOT_SHA256: &str = "09da6c45e95d5ef99c7408fc389143c302ce6501209aa86292ccd4a18b070d2a";

fn recover(data: &[u8; SIZE]) -> Result<[u8; 0x1392]> {
    let mut image = [0; 0x1392];
    let mut pos = 8;
    for (address, len) in [
        (0, 3),
        (0x33, 3),
        (0x43, 3),
        (0x4b, 3),
        (0x53, 3),
        (0x80, 1023),
        (0x47f, 1023),
        (0x87e, 1023),
        (0xc7d, 1023),
        (0x107c, 790),
    ] {
        if data[pos..pos + 2] != (len as u16).to_be_bytes()
            || data[pos + 2..pos + 4] != (address as u16).to_be_bytes()
        {
            return Err(format!("unexpected FX2 record at {pos:#06x}").into());
        }
        pos += 4;
        image[address..address + len].copy_from_slice(&data[pos..pos + len]);
        pos += len;
    }
    if data[pos..pos + 5] != [0x80, 1, 0xe6, 0, 0] {
        return Err("missing final CPU reset release".into());
    }
    if format!("{:x}", Sha256::digest(image)) != BOOT_SHA256 {
        return Err("unrecognized firmware; refusing to run".into());
    }
    Ok(image)
}

fn firmware() -> Result<Vec<u8>> {
    let mut image = Vec::new();
    File::open(FIRMWARE)?
        .take(IMAGE_LEN as u64 + 1)
        .read_to_end(&mut image)?;
    if image.len() != IMAGE_LEN || format!("{:x}", Sha256::digest(&image)) != SHA256 {
        return Err("unexpected Vend_Ax image; see docs/eeprom.md".into());
    }
    Ok(image)
}

// Only used on the generic FX2, never on a running Hantek interface.
fn ram_write(handle: &DeviceHandle<GlobalContext>, offset: u16, bytes: &[u8]) -> Result<()> {
    if handle.write_control(0x40, 0xa0, offset, 0, bytes, TIMEOUT)? != bytes.len() {
        return Err(format!("short RAM write at {offset:#06x}").into());
    }
    Ok(())
}

fn load(handle: &DeviceHandle<GlobalContext>, image: &[u8]) -> Result<()> {
    ram_write(handle, CPUCS, &[1])?;
    // Never start a partially uploaded image. Power cycling clears RAM on failure.
    let mut verify = [0; PACKET];
    for (i, chunk) in image.chunks(PACKET).enumerate() {
        let address = (i * PACKET) as u16;
        ram_write(handle, address, chunk)?;
        let buf = &mut verify[..chunk.len()];
        if handle.read_control(0xc0, 0xa0, address, 0, buf, TIMEOUT)? != chunk.len() || buf != chunk
        {
            return Err(format!("RAM verification failed at {address:#06x}").into());
        }
    }
    ram_write(handle, CPUCS, &[0])
}

fn check_addressing(handle: &DeviceHandle<GlobalContext>) -> Result<()> {
    std::thread::sleep(Duration::from_millis(250));
    // Vend_Ax A5 reports the address width sampled at startup, before A9 forces large mode.
    let mut mode = [0];
    if handle.read_control(0xc0, 0xa5, 0, 0, &mut mode, TIMEOUT)? != 1 || mode != [1] {
        return Err("large EEPROM addressing not detected; refusing to read".into());
    }
    Ok(())
}

fn read_pass(mut read: impl FnMut(u16, &mut [u8]) -> Result<usize>) -> Result<[u8; SIZE]> {
    let mut data = [0; SIZE];
    for (i, chunk) in data.chunks_mut(PACKET).enumerate() {
        let offset = (i * PACKET) as u16;
        if read(offset, chunk)? != PACKET {
            return Err(format!("short EEPROM read at {offset:#06x}").into());
        }
    }
    Ok(data)
}

fn compare(first: &[u8; SIZE], second: &[u8; SIZE]) -> Result<String> {
    if let Some(i) = first.iter().zip(second).position(|(a, b)| a != b) {
        return Err(format!("EEPROM reads differ at {i:#06x}").into());
    }
    // Vend_Ax fills the EP0 buffer with CD before attempting the I2C transaction.
    if first.chunks(PACKET).any(|p| p == [0xcd; PACKET]) {
        return Err("possible Vend_Ax I2C failure (CD-filled packet)".into());
    }
    if first.iter().all(|&b| b == first[0]) {
        return Err("uniform image; cannot distinguish blank memory from a failed read".into());
    }
    Ok(format!("{:x}", Sha256::digest(first)))
}

fn claim_fx2(target: &str) -> Result<DeviceHandle<GlobalContext>> {
    let (bus, address) = target.split_once(':').ok_or(USAGE)?;
    let (bus, address) = (bus.parse::<u8>()?, address.parse::<u8>()?);
    let device = rusb::devices()?
        .iter()
        .find(|d| d.bus_number() == bus && d.address() == address)
        .ok_or("USB address not present")?;
    let desc = device.device_descriptor()?;
    if (desc.vendor_id(), desc.product_id()) != (0x04b4, 0x8613)
        || desc.class_code() != 0xff
        || desc.num_configurations() != 1
        || desc.manufacturer_string_index().is_some()
        || desc.product_string_index().is_some()
        || desc.serial_number_string_index().is_some()
    {
        return Err("target does not match the observed generic FX2 descriptor".into());
    }
    let config = device.config_descriptor(0)?;
    if config.num_interfaces() != 1
        || !config.interfaces().next().is_some_and(|iface| {
            iface.number() == 0
                && iface
                    .descriptors()
                    .map(|s| (s.setting_number(), s.num_endpoints()))
                    .eq([(0, 0), (1, 6), (2, 6), (3, 6)])
        })
    {
        return Err("unexpected FX2 interface layout".into());
    }
    let handle = device.open()?;
    handle.set_auto_detach_kernel_driver(true)?;
    handle.claim_interface(0)?;
    Ok(handle)
}

fn backup(target: &str, output: &str) -> Result<()> {
    let path = std::path::Path::new(output);
    if path.try_exists()?
        || !path
            .parent()
            .is_some_and(|p| p.as_os_str().is_empty() || p.is_dir())
    {
        return Err("choose a new output file in an existing directory".into());
    }
    let image = firmware()?;
    let handle = claim_fx2(target)?;
    eprintln!(
        "Loading volatile helper on {target}. Power-cycle the device after success or failure."
    );
    load(&handle, &image)?;
    check_addressing(&handle)?;
    let pass =
        || read_pass(|offset, buf| Ok(handle.read_control(0xc0, 0xa9, offset, 0, buf, TIMEOUT)?));
    let first = pass()?;
    let second = pass()?;
    let digest = compare(&first, &second)?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(output)?;
    file.write_all(&first)?;
    file.sync_all()?;
    println!("{digest}  {output}");
    Ok(())
}

fn dump(path: &str) -> Result<[u8; SIZE]> {
    let mut file = File::open(path)?;
    let mut data = [0; SIZE];
    file.read_exact(&mut data)?;
    if file.read(&mut [0])? != 0 {
        return Err("expected an 8192-byte image".into());
    }
    Ok(data)
}

const DAMAGED: [u8; 8] = [0x20, 0x22, 0x06, 0x06, 0x6c, 0, 0, 0];
const RESTORED: [u8; 8] = [0xc2, 0xb5, 0x04, 0xde, 0x6c, 0, 0, 0];

fn repair(target: &str, path: &str, approval: Option<&str>) -> Result<()> {
    let mut expected = dump(path)?;
    recover(&expected)?;
    if expected[..8] != DAMAGED || &expected[0x158e..0x1593] != b"V1.00" {
        return Err("not the supported V1.00 header damage".into());
    }
    let digest = format!("{:x}", Sha256::digest(expected));
    if approval.is_some_and(|s| s != digest) {
        return Err("approval does not match the original backup".into());
    }
    let (bus, addr) = target.split_once(':').ok_or(USAGE)?;
    let (bus, addr) = (bus.parse::<u8>()?, addr.parse::<u8>()?);
    let device = rusb::devices()?
        .iter()
        .find(|d| d.bus_number() == bus && d.address() == addr)
        .ok_or("USB address not present")?;
    let desc = device.device_descriptor()?;
    if (desc.vendor_id(), desc.product_id()) != (0x04b5, 0x6cde) {
        return Err("repair requires the RAM-booted Hantek".into());
    }
    let handle = device.open()?;
    handle.claim_interface(0)?;
    let read =
        || read_pass(|offset, buf| Ok(handle.read_control(0xc0, 0xa2, offset, 0, buf, TIMEOUT)?));
    compare(&expected, &read()?)?;
    compare(&expected, &read()?)?;
    println!("Live EEPROM matches backup twice: {digest}");
    println!("Header: {DAMAGED:02x?} -> {RESTORED:02x?}");
    if approval.is_none() {
        println!("Preview only. No EEPROM writes.");
        return Ok(());
    }

    // Leave boot disabled until the ID bytes and all untouched data verify.
    for range in [1..4, 0..1] {
        let bytes = &RESTORED[range.clone()];
        if handle.write_control(0x40, 0xa2, range.start as u16, 0, bytes, TIMEOUT)? != bytes.len() {
            return Err("short EEPROM write; stop and inspect before power cycling".into());
        }
        expected[range].copy_from_slice(bytes);
        compare(&expected, &read()?)?;
    }
    println!(
        "Verified full repaired EEPROM twice: {}",
        compare(&expected, &read()?)?
    );
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [cmd] if cmd == "check" => {
            firmware()?;
            println!("Vend_Ax SHA-256 verified: {SHA256}");
        }
        [cmd, target, path] if cmd == "repair" => repair(target, path, None)?,
        [cmd, target, path, flag, digest] if cmd == "repair" && flag == "--write-header" => {
            repair(target, path, Some(digest))?
        }
        [cmd, path] if cmd == "inspect" => {
            recover(&dump(path)?)?;
            println!("Matched 6204BD V1.00 RAM image: {BOOT_SHA256}");
        }
        [cmd, target, flag, path] if cmd == "boot" && flag == "--load-ram" => {
            let image = recover(&dump(path)?)?;
            let handle = claim_fx2(target)?;
            load(&handle, &image)?;
            println!(
                "Verified {} RAM bytes and released CPU reset. Check USB enumeration.",
                image.len()
            );
        }
        [cmd, first, second] if cmd == "compare" => {
            println!("{}  {first}", compare(&dump(first)?, &dump(second)?)?);
        }
        [cmd, target, ram, chip, output]
            if cmd == "backup" && ram == "--load-ram" && chip == "--confirmed-24lc64" =>
        {
            backup(target, output)?
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_pass_uses_byte_offsets_and_stops_on_short_read() {
        let data = read_pass(|offset, buf| {
            buf.fill((offset / 64) as u8);
            Ok(buf.len())
        })
        .unwrap();
        assert_eq!((data[63], data[64], data[8191]), (0, 1, 127));
        let error = read_pass(|offset, _| Ok(if offset == 128 { 63 } else { 64 })).unwrap_err();
        assert!(error.to_string().contains("0x0080"));
    }

    #[test]
    fn rejects_repeated_failure_patterns_and_disagreement() {
        for byte in [0, 0xff, 0xcd] {
            assert!(compare(&[byte; SIZE], &[byte; SIZE]).is_err());
        }
        let mut data = [0xff; SIZE];
        data[0] = 0xc2;
        let mut second = data;
        second[8191] = 0;
        assert!(compare(&data, &second).is_err());
        data[64..128].fill(0xcd);
        assert!(compare(&data, &data).is_err());
    }
}

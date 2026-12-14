fn candidate(vendor: u16, product: u16) -> Option<&'static str> {
    match (vendor, product) {
        (0x04b4, 0x8613) => Some("Generic Cypress FX2; scope identity unknown"),
        (0x04b5, 0x6cde) => Some("Hantek 6000B driver match; exact model unknown"),
        _ => None,
    }
}

fn main() -> rusb::Result<()> {
    let mut found = false;
    for device in rusb::devices()?.iter() {
        let bus = device.bus_number();
        let address = device.address();
        let desc = match device.device_descriptor() {
            Ok(desc) => desc,
            Err(err) => {
                eprintln!("Cannot read USB descriptor at {bus:03}:{address:03}: {err}");
                continue;
            }
        };
        let vid = desc.vendor_id();
        let pid = desc.product_id();
        let Some(label) = candidate(vid, pid) else {
            continue;
        };
        found = true;
        println!("Bus {bus:03} Device {address:03} {vid:04x}:{pid:04x} {label}");
        for index in 0..desc.num_configurations() {
            let config = device.config_descriptor(index)?;
            for interface in config.interfaces() {
                for setting in interface.descriptors() {
                    println!(
                        "  Config {} interface {} alternate {}",
                        config.number(),
                        interface.number(),
                        setting.setting_number()
                    );
                    for ep in setting.endpoint_descriptors() {
                        println!(
                            "    {:#04x} {:?} {:?} max packet {}",
                            ep.address(),
                            ep.direction(),
                            ep.transfer_type(),
                            ep.max_packet_size()
                        );
                    }
                }
            }
        }
    }
    if !found {
        println!("No USB candidates found (04b4:8613 or 04b5:6cde).");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generic_fx2_is_not_identified_as_a_hantek() {
        let label = candidate(0x04b4, 0x8613).unwrap();
        assert!(label.contains("Generic Cypress"));
        assert!(!label.contains("Hantek"));
    }

    #[test]
    fn driver_match_requires_both_ids_and_does_not_claim_a_model() {
        let label = candidate(0x04b5, 0x6cde).unwrap();
        assert!(label.contains("Hantek"));
        assert!(!label.contains("6204BD"));
        assert_eq!(candidate(0x04b4, 0x6cde), None);
        assert_eq!(candidate(0x04b5, 0x8613), None);
    }
}

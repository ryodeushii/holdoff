# Reference index

[Hantek's 6004BD series page](https://www.hantek.com/m/productDetail/10164) lists the 6204BD as the four-channel, 200 MHz model. Hantek uses several family names in its download paths.

Paths below are relative to the local `references/` directory.

| Source | Local starting point | Purpose |
| --- | --- | --- |
| [Driver](https://www.hantek.com/uploadpic/hantek/files/20251125/Hantek6000B.zip) | `driver/Hantek6000B.inf` | USB IDs for the Windows driver |
| [Manual](https://www.hantek.com/Product/Hantek6000BX/HT6004BX_Manual.pdf) | `manual.pdf` | Scope controls, specifications and operating limits |
| [SDK](https://www.hantek.com/Product/Hantek6000BX/HT6004BX_SDK.zip) | `sdk/Manual/SDK_HTHardDLL-EN.pdf` | Vendor hardware API |
| [Windows package](https://www.hantek.com/uploadpic/hantek/files/20220517/Hantek-6000_Ver2.2.7_D20220325.rar) | `software/Hantek-6000_Ver2.2.7_D20220325/` | Bundled SDK and `Driver/Win10` and `Driver/Others` variants |
| [DKrepsky/hantek6xx4-lib](https://github.com/DKrepsky/hantek6xx4-lib/tree/bc11c4902b81b7f04facdbda8eeb0443237ee4c8) | `hantek6xx4-lib/docs/protocol.md` | MIT-licensed Rust implementation and measurements on a 6254BC |

## SDK map

Start with `sdk/HeadFiles_UTF8/HTHardDll.h` and `sdk/Code Demo/QTDSO/`. The matching hardware libraries are in `sdk/Dll/x64/` and `sdk/Dll/x86/`.

- Discovery: `dsoHTSearchDevice`, `dsoHTDeviceConnect`.
- Configuration: `dsoHTSetCHAndTrigger`, `dsoHTSetSampleRate`.
- Acquisition: `dsoHTStartCollectData`, `dsoHTGetState`, `dsoHTGetData`.

These are Windows function names, not USB commands. Compare them with the upstream protocol's vendor API map. The [OpenHantek discussion](https://github.com/OpenHantek/OpenHantek6022/issues/6) explains why the 6022 streaming design is a poor starting point.

The download script pins the files observed during setup, not vendor signatures. If a hash changes, review the new package before replacing the pin. Third-party files retain their own licenses and are not redistributed here.

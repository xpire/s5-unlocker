![S5 Unlocker v2.3](s5_unlocker_v23_hero.png)

**[Open in Chrome (v2.3)](https://rileydeacon.github.io/s5-unlocker/)** · **[Troubleshooting & FAQ](https://rileydeacon.github.io/s5-unlocker/troubleshooting.html)**

**S5 Unlocker** is a free, open-source WebUSB tool that unlocks hidden modes and features on the **original Panasonic Lumix DC-S5 (Firmware 2.9)**.

Key features include **6K Open Gate**, **3K 60p / 48p / 50p Open Gate**, **Full-Width CinemaScope**, **0% NR & Sharpening**, **400M ALL-I**, and **unlimited recording**.

> *S5 Unlocker is an unofficial community tool, not affiliated with, sponsored, or endorsed by Panasonic. It supports only the original Lumix DC-S5 on Firmware 2.9 and is provided as-is under the [MIT License](LICENSE) — use at your own risk.*

## How it Connects
S5 Unlocker connects to the camera via USB-C in Chrome or Edge on a Mac, Windows, Linux or Android device. **S5 Unlocker also works offline.** Download the provided HTML file and run it on any compatible device's Chrome or Edge browser without an internet connection.

## Install Modes
**Temporary Mode** works only in temporary RAM and will disappear upon battery removal, battery depletion or after long periods of time powered off.

**Always On Mode** installs a small helper in empty flash memory so your modes automatically re-apply after a cold boot. You can remove it using S5 Unlocker at any time.

## Feature List

| Feature | Details |
| --- | --- |
| **6K Open Gate**<br>*Full Sensor 3:2, 10-bit 4:2:0 HEVC* | Record in full 6K resolution or downsample in-camera before HEVC compression to 4.6K, 4.2K, 3.84K or 2.88K. Record at 23.98p, 24.00p or 25.00p with selectable HEVC bitrates of 200M, 150M, 100M or 72M. |
| **3K Open Gate @ 48p / 50p / 60p**<br>*Full Sensor 3:2, 10-bit 4:2:0 HEVC* | Say goodbye to the 60fps crop and record the full sensor via 2x2 pixel binning at 48.00p & 59.94p (NTSC, simultaneous) or 50.00p (PAL) with selectable bitrates (200M, 150M, 100M or 72M). |
| **Unlimited Recording Time in All Modes** | Removes Panasonic's fixed 30-minute recording timer across every mode (thermal protection still applies). |
| **0% Noise Reduction & Sharpening**<br>*V-Log + Global 3D NR* | Turn off hidden V-Log noise reduction & sharpening (at `0` = completely off; raise to `+0.5..+10` anytime for stock) and hardware 3D temporal NR globally for a more organic, film-like texture. |
| **6K CinemaScope**<br>*Full Width 2.4:1, 10-bit 4:2:0 HEVC* | Record in widescreen (6K, 4K, 3.8K or 2.88K) and downsample in-camera before HEVC compression at 23.98p, 24.00p or 25.00p with selectable bitrates and native 2.4:1 live-view letterboxing. |
| **4K CinemaScope High-FPS**<br>*Full Width 2.4:1, 10-bit 4:2:0 HEVC* | Record in high-FPS widescreen at 48.00p (NTSC, 4096×1664) or 50.00p (PAL, 3840×1664) with selectable bitrates and native 2.4:1 live-view letterboxing. |
| **10-bit 4:2:2 1080p S&Q Slow-Motion**<br>*NTSC Only* | Upgrades all 1080p 23.98p S&Q modes to 10-bit 4:2:2.<br>*Note: the menu badge will still show 8-bit 4:2:0.* |
| **ALL-I Recording**<br>*NTSC Only* | Record All-Intra C4K, 4K UHD, 4K 4:3 Anamorphic (400M) and 1080p (200M) at 24.00p, 23.98p, 29.97p and 59.94p. 400M options require V60/V90 cards for sustained recording. |
| **Additional Features** | • Force HDMI Output to 1080p<br>• True 24.00p 4K UHD (150M 10-bit 4:2:2)<br>• True 24.00p 4K Anamorphic 4:3 (150M 10-bit 4:2:2)<br>• Super35 4K UHD 48.00p (APS-C, 200M/150M/100M/72M 10-bit 4:2:0 HEVC) |

> *Note that in PAL, CinemaScope 50p uses the `4K 50p` slot and CinemaScope 25p uses the `5.9K 25p` slot in the Rec Quality menu.*

## Shooting Tips & Unlock Quirks
* Not all mode icons update to reflect the true recording format—this is a known and accepted quirk. Go to Menu > Rec Quality and read the text detail under each mode to confirm your recording mode.
* When recording in lower custom bit rates the remaining time counter still estimates 200M but will tick down proportionally slower as you film, relative to your chosen bit rate.
* Any modes above 200M will require V60 or V90 cards for sustained recording.
* Under 60 Hz indoor LED lighting, use **144° (`1/120s`)** or **288° (`1/60s`)** shutter when shooting `48.00p` to avoid flicker.

> **Note:** If you are using temporary install mode and leave the camera set to an unlocked mode (e.g., 6K Open Gate) when removing the battery, you may see an empty Rec Quality screen after the cold boot. If this happens, enter live view, press Q and select a new Rec Quality mode via the touch screen. If that does not work, use the Reset Rec Settings in the Setup menu.

### Rolling Shutter Speeds

| Mode                                   |          Readout |
| -------------------------------------- | ---------------: |
| **Open Gate 23.98p**                   |      **30.9 ms** |
| **Open Gate True 24.00p / PAL 25p**    |      **26.5 ms** |
| **3K Open Gate 48.00p**                |      **14.8 ms** |
| **3K Open Gate 50.00p (PAL)**          |      **12.8 ms** |
| **3K Open Gate 59.94p**                |      **12.4 ms** |
| **CinemaScope 23.98p / 24.00p / 25p**  | **14.9–15.0 ms** |
| **CinemaScope High-FPS** *(48p / 50p)* | **15.0–15.5 ms** |

### BMCC 6K Matching LUTs
John Druzbik ([johndruzbik.com](https://johndruzbik.com/blog/five-camera-color-matrix-remapping/)) created a free set of BMCC 6K matching LUTs for use when matching the S5 to the BMCC 6K. Visit his website to view the comparisons and read about the LUT creation process.

### Address Guardrail (for contributors)

Every address the installer writes lives in a reviewed map (`docs/ADDRESS-MAP.md`, generated from
`docs/index.html`), and `tools/patch-guard.mjs` fails CI if a build introduces a write site outside it
or inside a forbidden / tool-reserved / save-hazard range. If you add a mode, run
`node tools/patch-guard.mjs update && node tools/patch-guard.mjs md` and keep the regenerated files in
the commit — the manifest diff is the review. A ready-made GitHub Actions job for both commands ships
at `tools/ci/address-guard.yml` (move it into `.github/workflows/` to switch it on). Why an allow-list rather than a block-list, and how to
grow the save-hazard map with a ~15-minute read-only probe: [`docs/SAVE-HAZARD.md`](docs/SAVE-HAZARD.md).

## Credits & Links

An independent open-source project by [Riley Deacon](https://rileydeacon.com). Special thanks to **John Druzbik** ([johndruzbik.com](https://johndruzbik.com)) for contributing to 0% NR & Sharpening and **Shueib Dahir** for PAL testing.

[Open in Chrome (v2.3)](https://rileydeacon.github.io/s5-unlocker/) · [Troubleshooting & FAQ](https://rileydeacon.github.io/s5-unlocker/troubleshooting.html) · [Report an issue](https://github.com/rileydeacon/s5-unlocker/issues) · [Buy me a coffee](https://rileydeacon.com/tips/)

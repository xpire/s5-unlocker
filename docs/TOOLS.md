# tools/ — offline evidence: an anchor check, a firmware timing model, and a replay harness

Everything here is offline: node stdlib only, no camera, nothing was flashed, no on-body testing was done.
Three of the four tools need the FW 2.9 program-RAM dump; **when it is not available they report `SKIPPED`,
never `PASS`**, so a CI job without the dump cannot pretend it verified firmware truth.

| file | what it is | needs dump |
|---|---|---|
| `tools/fw-anchor-check.mjs` | parses `SIG_CHECKS` out of `docs/index.html` (nothing hand-copied) and applies the build's own rule to each anchor against the dump | yes |
| `tools/fw-timing.json` | the FW's sensor-timing structures: mode table `(recPtr, class, fps×100)`, records `(clk, divisor, rowPtr)`, rows `(fps +0x150, lines +0x170/+0x174, px/line +0x140)`, `class → row-fps ceiling`, identity statistics | derived; pinned to dump sha256 |
| `tools/rate-sites.json` | every site the firmware itself proves is a *rate word* (stock halfword is one of the FW's own rates); 61 of 84 also carry a readout **class** | derived |
| `tools/fw-regions.json` | every distinct write address in `docs/index.html` classified into families (menuUI / whitelist / descTile / codecBitrate / fpsRate / timingTG / labelString / icon / other), 525 addresses, sums exactly | cross-checked |
| `tools/change-sets.mjs` | extracts a change-set (write tuples + added label text) from any commit, tolerant of the three address spellings used across versions (hex uncached, hex cached, **decimal**) | no |
| `tools/demand.mjs` | five rules over a change-set (below) | no (uses the JSON above) |
| `tools/replay-history.sh` | scores `demand.mjs` against **this project's own history** — the point is to measure the gate, not to trust it | no |

## Run it

```bash
node tools/fw-anchor-check.mjs --html docs/index.html --dump /path/program_0x86280000.bin
node tools/demand.mjs --repo . v2.3 v2.2.1 93676ad
bash tools/replay-history.sh .
```

`fw-anchor-check` output on FW 2.9: **anchors: 51, pass: 51, fail: 0.** Without `--dump`:
`SKIPPED: 51 anchors — no firmware dump supplied (--dump). This is not a PASS.` (exit 0.)

## The anchor check, and a correction that belongs in the open

An earlier internal pass claimed two anchors (`enc_w` at `0x86A08AF8`, `vcl_w_hw0` at `0x877C20BE`) "had no
matching bytes anywhere in the FW 2.9 dump", implying *Check your firmware* misfires on its own target
firmware. **That claim was wrong and is retracted here**: it searched the value lists as *consecutive halfword
sequences*. The build's own semantics — `docs/index.html` → `async function verifySignatures()`:

```js
for (const [addr, allowed, name] of SIG_CHECKS) {
  const v = await readHalf(addr);
  if (!allowed.includes(v)) { throw … }
}
```

— treat each list as a **set of acceptable values for one halfword**. Applying that rule to all 51 anchors
gives **51/51 match** (`0x86A08AF8` = 0x1740 ∈ {0x1740,0x1200,0x1080,0x0F00,0x0C00,0x0B40}; `0x877C20BE` =
0xF241 ∈ {0xF241,0xF640}; `cap_ret` = 0x4628; `cap_pop` = 0xE8BD). So the anchors are sound for FW 2.9, and
the tool above is the reusable form of that verification: it turns "we believe the anchors" into a command.

## `demand.mjs` — the rules, and what they are actually worth

| rule | claim |
|---|---|
| D1 | a value written into a site the FW proves is a rate word must be a rate this firmware contains |
| D2 | a rate the change-set shows the **user** (inside an added string literal) must be backed by a rate write, an existing base value, or a timing-region write |
| D3 | a raster advertised in an added string literal must be backed by DESC/TILE or codec geometry writes |
| D4 | a change-set that touches menu/whitelist should also touch descriptor, codec, rate and label layers (the mode "sextuple") |
| D5 | a rate written into a mode-table rate field must not exceed that class's own **row ceiling** (from `fw-timing.json`) |

**Measured against upstream's own history** (`bash tools/replay-history.sh .`, ERROR counts as a finding):

| configuration | sensitivity (4 known-bad change-sets) | specificity (7 clean/fix commits) |
|---|---|---|
| tightened triggers (label literals only) | **0/4** | **6/7** |
| loose triggers (prose/comments too) | 1/4 — caught `93676ad`, the 120p S&Q attempt | 3/7 (4 false positives) |

Scored against the issue tracker's ~11 defect reports: **0–1 of them**. The tab is dominated by
*feature × feature interaction*, *hook control flow* and *missing persistence writes*, plus
*encoder bit-depth/branch decisions* — none of which a write-table rule can see. The loose variant reaches
one real catch only by crying wolf four times per release, which no reviewer would keep enabled, so the loose
mode is not shipped.

**What D5 does surface that has not been reported** (all [verified-in-dump], see `docs/FW-TIMING-MODEL.md`):
the FW's own mode table advertises rates that exceed the row ceiling of their own class —
`class 5` advertises 5994 **and 11988** against a 50p ceiling; `class 6` advertises 23977 against a 120p
ceiling; `class 10` advertises 5994 against 30p; `class 13` against 24p; the entry `0x06FC04F0`
(class 16 / 12500) carries a record programming `150 × 1430` while its row carries `150 × 1440`; and v2.3's
`0x86FC0360` write sets class 7 to 47.95p where that class's rows are timed at 60p — the True-48p behaviour
depends on divisor change, which is exactly the thing a reviewer may want to confirm. These are offered as
observations about the firmware's data, not as claims that any mode is currently broken on a camera.

## Not in this PR, deliberately

* **Patch-site watchpoints in an emulator** (apply a patch to a copy of the dump, then ask which patched words
  are read on the record path and which branch an installed hook takes per option combination) — the only
  realistic static-side proxy for the interaction/hook class.
* **On-body field reads** of `eep_qual` / `active_fmt` / REC_FLAGS across a power cycle — the only practical
  catch for missing-persistence bugs.
* **Clip assertions beyond `avg_frame_rate`** (decoded frame counts and PTS deltas), without which a
  frame-duplicated file can look like a 119.88 fps recording.

## Reproducibility

`fw-timing.json`, `rate-sites.json` and the anchor check are pinned to:
`program_0x86280000.bin`, 30,932,992 B, sha256 `7ae165083396d4c9213f7a1c019ac56823d0ed4196fa14b8eb25e553a45a21e4`
(FW 2.9 program RAM, cached base `0x06280000` ≡ uncached `0x86280000`). The scripts verify that identity
before evaluating anything and refuse to run on a mismatched file. No firmware bytes are redistributed here —
only addresses, stock values at those addresses, and derived statistics, the same category of data as the
`SIG_CHECKS` table in this repo.

## Corrections ledger (so nobody re-asserts our mistakes)

1. "the timing identity holds 50/50" and later "55/55 within 1 %" — both imprecise. Exact: of 55 entries with
   a row pointer, **18 exact in the base domain, 17 exact in the NTSC `×1001` domain, 19 within 0.02 %, 1
   outlier**; the 1 % band was hiding the systematic 1001/1000 factor.
2. The anchor-drift claim above — false, retracted.
3. "`0x06FB0000–0x06FBFFFF` is all timing rows/records" — too coarse; parts of that region are code.
4. Rule of thumb we now apply to ourselves and to tools: **characterise a data structure by the code that
   consumes it, never by the shape of its literal.**

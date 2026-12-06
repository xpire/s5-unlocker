> **Provenance:** drafted by a research sub-agent from the workspace artifacts `tools/fw-timing.json`, `highfps/07`, `highfps/08`, `highfps/10`; every number was spot-checked by the orchestrator against the named source files and against the dump (sha256 pinned below). Interpretation of the row fields `+0x170`/`+0x140` is still unresolved and is tagged as such in the text.

# FW timing model — mode table, records, rows

Factual reference page for the PR. Sources: `tools/fw-timing.json`, `highfps/07-mode-table-decoded-2k-at-120.md`,
`highfps/10-line-budget-capability.md`, `highfps/08-capstone-xrefs.md`. Dump:
`repos/Lumix_S5/dumps/program_0x86280000.bin`, size 30932992, sha256
`7ae165083396d4c9213f7a1c019ac56823d0ed4196fa14b8eb25e553a45a21e4` [verified-in-dump]
(`tools/fw-timing.json` `dump` block).

Every claim is tagged **[verified-in-dump]** (value read directly from the dump / `tools/fw-timing.json`),
**[from-corpus-doc]** (stated in one of the source documents, not re-derived here), or **[unresolved]**.

## 1. The structures

The timing data is three linked structures: a **mode table** of entries, each pointing at a **record**, each
record pointing at a **row**.

### Mode table

- Starts at `0x06FC0280`, stride 12 (documented as `0x06FC0280…0x06FC0594`, stride `0xC`) [verified-in-dump]
  (`tools/fw-timing.json` `modeTable.start`/`modeTable.stride`; `highfps/07-mode-table-decoded-2k-at-120.md` §1).
- **67 triples**, of which **55 have a non-null `rowPtr`** [verified-in-dump]
  (`highfps/07-mode-table-decoded-2k-at-120.md` §1; `tools/fw-timing.json` `identity.entriesWithRows`).
- All **67/67** triples point at records with a valid record signature (`clk` in the observed clock set
  {324000, 648000, 1296000}, divisor 150–800) [from-corpus-doc] (`highfps/08-capstone-xrefs.md` §4).
- Table structure totals: **67 triples, 66 records, 54 rows, 23 classes** [from-corpus-doc]
  (`highfps/08-capstone-xrefs.md` §6).
- Each entry carries `class` and `fps×100` (e.g. `fpsx100: 11988`); the observed `fpsx100` set is
  {0, 2398, 2400, 2500, 2997, 3200, 3467, 4795, 4800, 5000, 5994, 10000, 11909, 11988, 12500, 14985, 15000,
  17982, 23977, 47952} [verified-in-dump] (`tools/fw-timing.json` `fpsx100Set`).

### Record

`0x3C` bytes (example `0x06FB8AA8`) [from-corpus-doc] (`highfps/10-line-budget-capability.md` §"The model in
one paragraph"):

| offset | field | values / notes |
|---|---|---|
| `+0x04` | clock (kHz) | 324000 / 648000 / 1296000 |
| `+0x08` | divisor pair (low/high halfword) | e.g. 412/412; the line-rate knob |
| `+0x0C` | echo field | compared against `2 × row[+0x174]` (§2) |
| `+0x20` | row pointer | `0x0` means no row |

[verified-in-dump] for the field values (`tools/fw-timing.json` `records`); layout offsets
[from-corpus-doc] (`highfps/10-line-budget-capability.md`).

### Row

`0x290` bytes (example `0x06FB87DC`), header at the row start; observed header types `0x1001`, `0x1002`,
`0x1009` (JSON records them as decimal 4097, 4098, 4105) [from-corpus-doc / verified-in-dump]
(`highfps/10-line-budget-capability.md`; `tools/fw-timing.json` `rows.*.hdr`):

| offset | field | notes |
|---|---|---|
| `+0x140` | pixels-per-line | ≈ 4241/4257 for almost all rows; interpretation `[uv]` in `10` [from-corpus-doc] |
| `+0x150` | fps integer | e.g. 120; multiplies with `+0x174` to an exact line rate — interpretation *strongly supported* in `10` [from-corpus-doc] |
| `+0x170` | active/used line count | always ≤ `+0x174`; interpretation `[uv]` but consistent — deltas look like blanking [from-corpus-doc] |
| `+0x174` | total lines per frame | [from-corpus-doc] |

Note: `row[+0x170]` is **not** the active-line count in the naive sense (850 vs 2012 for class 8); the
vertical-window field is not decoded [from-corpus-doc] (`highfps/07-mode-table-decoded-2k-at-120.md` §4.2).

### The timing identity and its exact counts

Equation (`tools/fw-timing.json` `identity.equation`) [verified-in-dump]:

```
rowFps * totalLines * divisor * N == clk*1000   (base domain)
rowFps * totalLines * divisor * N == clk*1001   (NTSC 1000/1001 domain)
N ∈ {4, 8, 16, 32, 64}
```

Counts over the **55 entries with rows** (`tools/fw-timing.json` `identity`) [verified-in-dump]:

| count | value |
|---|--:|
| entriesWithRows | 55 |
| exactBaseDomain | 18 |
| exactNtsc1001Domain | 17 |
| nearWithin0p02pct | 19 |
| outliers | 1 |
| tolerance view: within 1 % | 55 |
| tolerance view: within 0.1 % | 54 |

The single outlier is entry `0x06FC04F0` (class 16, fps 12500, relPct 0.6993): the record programs
`150×1430` while its row carries `150×1440` (`rec[+0x0C]` echo 1430 ≠ `row[+0x174]` 1440)
[verified-in-dump] (`tools/fw-timing.json` `identity.exceptions`; also `highfps/07…` §1, `highfps/08…` §4).

The `identity.note` records that the "55/55" figure is a 1 %-tolerance view and that band is exactly the
systematic 1001/1000 domain, so exact arithmetic is the meaningful statement [verified-in-dump]
(`tools/fw-timing.json` `identity.note`).

Derived relations, as stated in the corpus [from-corpus-doc] (`highfps/10-line-budget-capability.md`):

```
line rate L (Hz) = rowFps × totalLines = clk × 1000 / (divisor × N)
frame period = totalLines / L   →   fps = L / totalLines
active lines ≤ totalLines − blanking   (observed blanking in stock pairs: ~90 to ~590 lines)
raw pixel flow at the sensor link ≈ L × pxPerLine(+0x140)
```

## 2. The two line-count domains

`rec[+0x0C] == 2 × row[+0x174]` does not hold uniformly — it splits by row header type
[verified-in-dump / from-corpus-doc] (`tools/fw-timing.json` `identity.echoFieldRule`/`echoFieldStats`;
`highfps/07…` §4.1; `highfps/10…` §"The two line domains"; `highfps/08…` §4):

- **Header `0x1001`** — the high-speed family (all the 119.88/125/150/180 rows): the doubling holds
  **16 of 16** [from-corpus-doc] (`highfps/07…` §4.1, `highfps/10…`, `highfps/08…` §4).
- **Headers `0x1002`/`0x1009`** — the normal 24–60p family: the doubling holds **0 of 36**
  [from-corpus-doc] (`highfps/07…` §4.1, `highfps/10…`, `highfps/08…` §4).

`tools/fw-timing.json` `identity.echoFieldStats` records, verbatim: `holds: 26`, `of: 54`, and
`byRowHeaderType`: `{ "4098": [12, 24], "4097": [16, 0], "4105": [0, 2] }` [verified-in-dump]. The
JSON `identity.note` states the echo=2× relation "depends on row header type, **unresolved**", and that a
sub-agent reported 27/28 over a narrower "checkable" set [verified-in-dump / unresolved].

Practical consequence stated in the corpus: there are **two line-count domains**, the record keeps a
*doubled* line count for the high-speed family; when authoring or retiming a high-speed row the two fields
must be written in different domains, and getting it wrong silently scales the frame rate by 2 — the same
*shape* of failure as #11's "it records at 23.976 fps". The self-check is free: `rec[+0x0C] == 2×row[+0x174]`
must hold for `0x1001` rows, and NTSC rates must land in the `×1001` domain (17 stock entries prove it)
[from-corpus-doc] (`highfps/10-line-budget-capability.md` §"The two line domains").

## 3. Capability ceilings

### The aggregate predictor: 497 Mpix/s

The encoder/pipeline on this body is proven at **497 Mpix/s** (4K60 APS-C, 200M 10-bit), with stock sensor
modes reaching **584** [from-corpus-doc] (`highfps/10-line-budget-capability.md` §"The wall the table
reveals"). The predictor is `max fps ≈ 497 Mpix/s ÷ output Mpix`, and it reproduces shipped reality
[verified-in-dump arithmetic vs shipped modes] (`highfps/10-line-budget-capability.md` §"The aggregate
ceiling is a validated predictor"):

| shipped mode | predicted Mpix/s | status per doc |
|---|--:|---|
| 4K APS-C 59.94 | 497 | the proven patched ceiling |
| 5.9K 29.97 | 584 | stock sensor max |
| 6K OG 23.98 | 566 | <584 |
| 3K OG 59.94 | 331 | 3K OG's 60 fps is *readout*-limited, not aggregate-limited (12.4 ms readout → ~80 fps ceiling) |

The same document's line-rate context: stock maximum line rate in this FW is **216 kHz**
(`class 16/18/20/21/22/23` rows all sit at 125–150 fps × 1430–1728 total lines; `125 × 1728 = 216 kHz` for
class 18/21/22, `120 × 1640 = 196.8 kHz` for class 17); stock pairs sit at **≤916 Mpix/s** as sensor-link
flow, and **no row ever combines a big window with a fast line rate** — max declared active among the
≥196 kHz rows is 1344 lines, while rows declaring ~2000 lines run at 64–82 kHz [from-corpus-doc]
(`highfps/07…` §1; `highfps/10…` §"The wall the table reveals" and the capability table).

Per-class row ceilings with `rowFps ≥ 119` [from-corpus-doc] (`highfps/07…` §1, citing
`tools/fw-timing.json`): classes **15/19 (180p)**, **16/20 (150p)**, **18/21/22 (125p)**, **6/8/17 (120p)**.

### Shape table at 119.88 fps, with headroom vs 497

Verbatim from `highfps/10-line-budget-capability.md` §"The aggregate ceiling is a validated predictor"
[from-corpus-doc; the Mpix/s figures are arithmetic against the 497 predictor]:

| shape @119.88 | Mpix/s | headroom vs 497 | window vs stock rows | verdict |
|---|--:|--:|---|---|
| 1920×1280 (2K OG 3:2) | 295 | **+69 %** | 1280 ≤ 1344 declared by class 17's 196.8 kHz row | **most credible**; clip-proven on S5 II at 119.88/162 Mbps |
| 2048×1080 (2K 17:9) | 265 | **+87 %** | 1080 ≤ 1136 declared by class 22, which already has a `11988` entry | clean; needs the 2×2 family (2048 > 3×3's 2020 limit) |
| 2560×1080 scope | 331 | +50 % | 1080 ≤ 1136 ✓ | easy |
| 2880×1152 scope 2.5:1 | 398 | +25 % | 1152 ≈ 1140 declared (c20/c21) | ok, but **class 20/21 have no 11988 entry** — the S5 II's CinemaScope-120 black-screen trap |
| 2560×1440 (2.5K) | 442 | +12 % | 1440 > 1140 declared → **invention** | hard |
| 3072×1280 3K scope | 471 | +5 % | 1280 ≤ 1344 ✓ | at the wall |
| 2880×1440 (2:1) | 497 | **0 %** | 1440 > declared | aggregate wall |
| 3072×1620 APS-C 3K | 597 | −17 % | — | over proven aggregate |
| 3072×1728 / 2880×1920 3K | 636 / 663 | −22 / −25 % | — | out (readout also binds ~80) |
| 3840×2160 4K APS-C | 994 | −50 % | — | out |

The document adds: APS-C is not a rate lever — it changes coverage, not `Mpix × fps`; the FW's APS-C 4K *is*
the 497 Mpix/s ceiling at 59.94, so APS-C 4K@120 would need 994 — twice the proven figure [from-corpus-doc].

### The 100p/125p alternatives

Two rates that are *natively timed* in the FW table and worth more than 119.88 for some shapes
[from-corpus-doc] (`highfps/10-line-budget-capability.md` §"Two alternative rates"):

- **125.00p** — classes 16/20/21/22 already carry `12500` entries. 2880×1152@125 = 415 Mpix/s ✓,
  2560×1440@125 = 461 ✓ — scope/2.5K can dodge the *missing 119.88 row* entirely by using a rate the FW
  already times (cost: not NTSC-friendly on 29.97/59.94 timelines).
- **100.00p** — class 22 has a `10000` entry. 3072×1280@100 = 393 ✓, 3840×1600@100 = 461 ✓, 3072×1620@100 =
  498 ≈ at the wall. "3K scope at 100" is arguably the most achievable >1080p HFR on this body.

## 4. HAZARD LIST — advertised rates above the class's own row ceiling

Observation only, stated as the corpus states it: the mode table also advertises rates **above** their
class's row ceiling — "a sensor-layer instance of 'listed ≠ capable', and a ready-made reject list for any
mode-unhide plan" [from-corpus-doc] (`highfps/07-mode-table-decoded-2k-at-120.md` §1). Entry addresses from
`tools/fw-timing.json` `modeTable.entries` [verified-in-dump]:

| entry address | class | advertised fps×100 | class row ceiling (per doc 07) | record | row (rowFps) |
|---|--:|--:|---|---|---|
| `0x06FC0328` | 5 | 5994 | 50p | `0x06FB84A0` | `0x06FB81D4` (50) |
| `0x06FC049C` | 5 | 11988 | 50p | `0x06FBE9A4` | `0x06FBE660` (24) |
| `0x06FC0334` | 6 | 23977 | 120p | `0x06FB8A6C` | `0x06FB854C` (60) |
| `0x06FC03C4` | 10 | 5994 | 30p | `0x06FBD47C` | `0x06FBD1EC` (30) |
| `0x06FC043C` | 13 | 5994 | 24p | `0x06FBF5A4` | `0x06FBF260` (24) |

(The record/row and rowFps columns are the `tools/fw-timing.json` `classIndex` values for those entries
[verified-in-dump]; the ceiling attributions "class 5 (ceiling 50p)", "class 6 (120p)", "class 10 (30p)",
"class 13 (24p)" are as written in `highfps/07…` §1 [from-corpus-doc].)

## 5. What this does NOT establish

- **Encoder acceptance.** Nothing here shows the encoder accepts any of these rates. The raster-pair scan
  (doc 03, as cited in doc 07 §4.4) found **no** 2048×1080, 2560×1440, 2880×1152… descriptor at 120 in FW;
  whatever class is ridden, the DESC/TILE/codec-entry sextuple has to be built or re-pointed
  [from-corpus-doc] (`highfps/07…` §4.4).
- **Sustainability and image quality.** Not addressed by any of the four sources; the capability tables are
  arithmetic envelopes, not measurements of sustained operation or output quality [unresolved].
- **Which quality-id maps to which class — unresolved.** Nothing yet shows a *recording* quality-id
  selecting class 16/17/22 timing; the 119.88 entries may belong to S&Q/burst/LV classes
  [unresolved] (`highfps/07…` §4.3). The candidate route is the consumer map: `poolscan` found **453 u32
  sites** outside `0x06FB0000–0x06FC1100` holding pointers into it, clustered in code areas, plus **16
  repeated pointer arrays** — mode→timing walker candidates — most notably the identical 6-slot set
  `{0x06FB3DB6, 0x06FB3DBA, 0x06FB3DBE, 0x06FB3DC2, 0x06FB3DCE, 0x06FB3DD2}` referenced from five sites
  (`0x8654A3B8`, `0x8654A7B0`, `0x8658D744`, `0x86608090`, `0x86609534`) [from-corpus-doc]
  (`highfps/08-capstone-xrefs.md` §3, §7).
- **No code in the dump materialises the mode-table address.** The sub-agent scan for any code that
  materialises the mode-table page was empty: **0 MOVW/MOVT pairs, 0 u32 on the 12-byte entry grid, 0
  `ADDW/SUBW` pc-rel**, and the 5 ADR "hits" are data misdecodes (`0x06FBAxxx` low halfwords with
  `& 0xF800 == 0xA000`). The reader either uses a register-held base + `class × stride` indexing (classes
  1–23, no gaps, fits a loop) or lives outside this RAM dump [from-corpus-doc — negative result]
  (`highfps/08-capstone-xrefs.md` §6).
- **The class↔S5 II `drv` match is inference, not a mapping table.** It rests on 11 matched classes; classes
  0–5/9/10–13/23 are not matched [unresolved] (`highfps/07…` §4.5).
- **Whether the sensor can physically do it.** The dump cannot answer whether a taller window at a faster
  line rate is achievable — e.g. 1440 active at 196.8 kHz is +7 % beyond the observed envelope, and 1650 at
  119.88 is +23 %; only a canary or the (encrypted, postboot) sensor init can
  [unresolved] (`highfps/10-line-budget-capability.md` §"The wall the table reveals").
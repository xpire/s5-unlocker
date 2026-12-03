# Static parity harness

Offline checks for the installer in `docs/index.html`. No camera, no USB, no browser:
the scripts slice the builder code out of the page, evaluate it in node, and compare
what it produces.

```bash
node tools/parity/contracts.mjs           # every feature checked against its declared contract
node tools/parity/inventory.mjs           # golden: all profiles' semantic outcome, frozen
node tools/parity/firmware.mjs --dump …   # ground truth from a firmware dump (no camera)
node tools/parity/geometry.mjs            # does every profile emit the right scaler geometry?
node tools/parity/parity.mjs              # working tree vs origin/main
node tools/parity/budget.mjs              # u32 / u16 / hook-window usage per profile
node tools/parity/anchors.mjs             # on-camera evidence for the patch sites
node tools/parity/design-b.mjs            # hook layout alternatives + sizes
```

Everything exits non-zero on failure, so it can run in CI as-is.

## Why

Issue [#12](https://github.com/rileydeacon/s5-unlocker/issues/12): with CinemaScope 24p
enabled, stock `5.9K 30p` records a broken frame. The installer rewrites the shared 5.9K
scaler immediates (`0x8656E0E4`, `0x8656E0EA`, `0x866DF896`, …) statically, so *every*
mode that shares that branch inherits CinemaScope geometry. These tools make that
class of mistake impossible to merge accidentally.

## `contracts.mjs` — the framework

Each feature declares what it is responsible for in `tools/parity/features/*.json`:

```json
{
  "id": "scope24",
  "activeWhen": { "option": "scope24", "eq": true },
  "owns": {
    "modeRows": [6, 7],
    "qids": [["0xF1", "CinemaScope 24p slot"]],
    "scaler": [2253840612, "…"]
  },
  "expect": {
    "modeRows": { "7": { "w": "scope24.w", "h": "scope24.h", "when": { "scope24Mode": "scope_2398" } } },
    "geometry": { "0xF1": { "w59": "scope24.w", "h59": "scope24.h" } }
  },
  "allowedGlobals": []
}
```

One sentence covers the whole framework: **everything a contract does not claim must
come out exactly as it was.** The runner then checks, for every profile:

| rule | meaning |
| --- | --- |
| `C1-unowned-row` | a Rec Quality row no active contract owns changed |
| `C2-row-value` | an owned row does not read what the contract says |
| `C1/C3-geometry` | a scaler site emits something other than the contract (or stock) geometry for a QID |
| `C4-global` | a write outside code / per-mode rows that no contract declared |

Adding a feature means adding a file; every guarantee for every other feature is
re-checked automatically. Contracts can reference `scope24.w`, `og.h`, `hevc.bits` etc.
so the expectations stay readable.

Current state: `C2` and `C4` pass for all 248 profiles — no unowned row moves and no
undeclared global write. `C1/C3-geometry` fails with 1,344 findings, which is exactly
issue #12; that is the acceptance test for the fix.

## `inventory.mjs` — the golden

`golden/mode-table.json` is the stock Rec Quality table decoded from a dump (with the
dump hash recorded). `golden/inventory.json` freezes, for all 6,480 profiles, the pair
*(Rec Quality row delta, scaler geometry per QID)* — one line per distinct outcome, so a
300 KB file still diffs like a table.

```bash
node tools/parity/inventory.mjs            # compare
node tools/parity/inventory.mjs --update   # regenerate after an intended change
```

A change that moves any profile's semantic outcome without a matching `--update` fails
CI; the diff of that file *is* the behaviour change under review.

## `geometry.mjs` — behavioural check

Builds the installed image for each profile (patched halfwords + hook blob), then asks
the model what each scaler site will load **for a given active QID** (the camera's
rec-quality id at `0x08CC553A`):

* a site that is a static `movw` returns its immediate;
* a site that is a `B.W` into the hook blob is *executed* on a small Thumb-2
  interpreter (`lib/thumb.mjs`) and the resulting `movw` value is returned.

Assertions:

| QID | 5.9K width / height | 4K height (48p sites) |
| --- | --- | --- |
| `0xF1` + CinemaScope 24p on | the configured scope size (e.g. `5952×2432`) | stock |
| anything else | **`5888×3312`** (stock 5.9K) | stock |
| `0x9B` + CinemaScope 48p on | stock | `1600/1600/1600/800` |
| anything else | stock | `2160/2160/2160/1080` |

On the current tree this reports **1344 failures** — that is issue #12 reproduced
without a camera: every stock QID gets scope geometry.

## `parity.mjs` — regression gate

Compares the working tree against a git revision (`--baseline`, default `origin/main`).

| rule | meaning |
| --- | --- |
| `R1` | a profile with both scopes off must be **byte-identical** (patch sets, hook blob, copy blob) |
| `R2` | a changed profile may only touch addresses in the `POLICY` allowlist at the top of the script |
| `R3` | 48p geometry must be identical to the baseline for **every** profile and QID |
| `R5` | no writes into global tables (anything that is not code and not a per-mode record) unless declared in `ACCEPTED_GLOBAL` |
| `R4` | 5.9K geometry must follow the QID (the fix) |

`--rules R1,R2,R3,R5` runs the CI subset that must pass today; `R4` is the acceptance
criterion for the fix itself.

R5 is the one that answers "what else does this feature touch?". Every run prints the
inventory:

```
global (non-per-mode) writes:
  accepted    ram-mirror 0x8aa58d4  - RAM mirror of the same preset (pre-existing)
  accepted    ram-mirror 0x8aa65a4  - PAL 25p clock struct field (pre-existing)
  accepted    sensor-preset-table 0x870c628c - sensor timing preset 7 -> 4, not QID-gated
  UNDECLARED  sensor-preset-table 0x870c6290
```

`lib/regions.mjs` classifies an address as `code`, `mode-table`, `readout-records`,
`t4-labels`, `sensor-preset-table`, `scratch`, `free-ram` or `ram-mirror`. Code and the
per-mode tables are what a mode patch is *supposed* to touch; anything else has to be
listed with a reason, which keeps someone from adding a global side effect unnoticed.
CinemaScope 24p touches only code and per-mode tables; CinemaScope 48p also writes the
sensor timing preset, which is exactly the kind of thing R5 exists to surface.

## `budget.mjs` — hard limits

The installer has three fixed-size tables; overflowing them throws at apply time.

| budget | limit |
| --- | --- |
| u32 patch entries | 113 |
| u16 patch entries | 131 |
| runtime hook blob | 288 B (`HOOKS_MAX_LEN = 0x120`) |

The copy blob (1072 B) is fixed by the RAM command buffer layout and is always fully
used, so new runtime code has to fit inside the 288-byte hook window.

## `firmware.mjs` — run against a real dump instead of a camera

```bash
node tools/parity/firmware.mjs --dump ~/dumps/program_postboot_after_official_v29.bin
```

Given the post-boot main-core dump (base `0x86280000`, the same `0x86…` view the
installer patches) this verifies, offline:

1. the exact stock halfword at every patch site the fix touches — the value preflight
   compares against on the camera;
2. the shared 5.9K readout record (`0x86FB300C/10`) and the stock 5.9K mode record
   (`0x86A08CC8`);
3. **liveness hazards**: it decodes the instructions that resume after a hook stub and
   reports any that consume the condition flags (`b<cond>`, `it`) or use a register the
   stub clobbers.

(3) is the interesting one. The two VCL sites are followed by `bhs`, which reads flags
set two instructions earlier — so a per-site `cmp`+`b` stub silently changes that
branch. That finding is what demoted the per-site design in favour of the
table-driven one; see `docs/plan-issue-12.md` §4b.

The dump is not committed (30 MB). Any of these work as a source:

* `git lfs` pull from the Lumix_S5 research repo,
* `s5_raw_probe` dumps of the same region,
* a decrypted `program.bin` loaded at `0x86280000`.

## `emulate/dispatch_probe.py` — does the patch change anything at all?

```bash
pip install unicorn
python3 tools/parity/emulate/dispatch_probe.py \
    --dump ~/dumps/program_postboot_after_official_v29.bin \
    --entry 0x868251EC --stop 0x868251F8 --reg r4 \
    --stub 0x866B26E6=01207047 --patch 0x868251F6=0x249B --compare
```

```
stock    r4=0x027d
patched  r4=0x029b
```

Mode selection in this firmware is a set of small branchy functions that **return
a mode constant**; many of the "unlock" patches just change that constant
(`movw r4, #0x27D` → `#0x29B`). Whether a patch does anything therefore depends on
*which branch* the mode you care about takes — which is exactly how the v2.0
10-bit 120p patch (#11) shipped broken: right address, right stock byte, install
succeeds, feature does nothing, because the edited `movw` sits on a branch the S&Q
path never reaches.

This probe maps the dump into unicorn, stubs the callees you do not care about,
runs the dispatcher, and prints the returned constant before and after a patch.
`--entry` is the branch of interest: at `0x868251E0` the patch has no effect
(`r4=0x27C` either way), at `0x868251EC` it does.

## `modes.mjs` — semantic Rec Quality inventory

```bash
node tools/parity/modes.mjs --dump ~/dumps/program_postboot_after_official_v29.bin
node tools/parity/modes.mjs --dump … --all     # every profile: which rows change
```

The tool never "adds a menu entry" at run time: Rec Quality is a fixed table of
17 records (`stride 0x74` at `0x86A08A84`, `w@+0 h@+4 id@+8 bitrate@+0x28 den@+0x2C`)
and each patch rewrites fields of specific records. This decodes the table from the
dump, applies a profile's patch set, and diffs *records* rather than halfwords:

```
ntsc-scope24:        [ 7] 5888x3312 id=9 192M/den1001 -> 5952x2432 id=9 192M/den1001
ntsc-scope48:        [15] 3840x2160 id=5 192M/den1001 -> 3840x1600 id=5 192M/den1001
ntsc-both:           [ 7] … and [15] …          <- disjoint rows, cannot collide
ntsc-og-6k:          (no mode-table change - stock already holds 5952x3968)
pal-og-42k:          [ 0] 5952x3968 id=8 -> 4224x2816 id=7
```

That last pair is the useful part: NTSC 6K Open Gate changes no bytes in the table
(the unlock only exposes an existing row), while PAL rewrites row 0 and changes its
stream id. A regression like "PAL started writing the NTSC row" is visible here and
nowhere else.

## `emulate/qid_scan.py` — where does the firmware look at the active mode id?

```bash
pip install unicorn
python3 tools/parity/emulate/qid_scan.py --dump ~/dumps/program_postboot_after_official_v29.bin --callers
```

Searching for `cmp rX, #qid` is hopeless — the id arrives through an accessor. In this
firmware there is exactly **one** literal-pool entry holding `0x08CC553A`, and two
`ldr` instructions use it, both inside `0x867E71DC..0x867E73CA`. That function has
**16 callers**, which are the real mode-dependent decision points:

```
0x86560306 0x8656076e 0x86628ef8 0x86632662 0x86632b8e 0x866b4e86 0x86858d04
0x8686a644 0x8686a6a2 0x86881042 0x868ab0e8 0x868ab6aa 0x868c2cb8 0x868c2d14
0x86c90760 0x8751ae4e
```

`--emit golden/qid-readers.json` pins that discovery (readers + callers, with the dump
hash); `--check` fails if a different firmware moves it. With `--qids` the script also
runs the accessor under unicorn for each id and reports whether the control flow
diverges — for this particular function it does not (the id is read as data), which is
the correct answer and tells us the comparisons live at the 16 call sites.

## `anchors.mjs` — do we have ground truth?

Every patch entry carries a `stock` value that the camera verifies before writing
(`Preflight mismatch at 0x…`). This tool reports which of the sites touched by the
CinemaScope 24p fix have on-camera evidence, from `SIG_CHECKS` in the page or from the
read-only `mac-cli/extract.sh` dumps in `logs/`.

Current status: **2 of 6** sites are confirmed from the logs. The remaining reads are
listed at the bottom of its output and must run before the fix is implemented
(see `docs/plan-issue-12.md` §5).

## Notes on the model

* `lib/thumb.mjs` implements only the instruction subset the hooks use. Anything else
  throws with the offending address — silent misinterpretation is not possible.
* Addresses are normalised by masking bit 31, because the installer writes the
  `0x86…` alias of code that the CPU executes at `0x06…`, and installs the hook blob at
  `0x070DD510` (cached) with a copy destination of `0x870DD200`.
* Entry registers are zeroed except where noted; `r0` is varied for `hook_lut` because
  the caller passes a LUT index there.

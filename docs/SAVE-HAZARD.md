# Save hazard: settings the camera persists, and why this guard works on addresses

## The failure mode, from the sibling body (S5 II / Lightbulb)

Every patch in this project is a raw write into live DRAM, and the honest starting position is that we
do not have a complete map of what that DRAM *means*. On the S5 II that gap produced a real incident:

* OS 1.3 shipped ~20 patches under the assumption that all of them were volatile. Three of them —
  `tdnr_bldof` (`0x1_0F88_1BD8`), `raw_elf` (`0x1_0F88_3E56`), `tdnr_wght` (`0x1_0F88_3E7E`) — were
  writing the **RAM copy of the camera's saveable fixed settings** (`eep_fix`, mirror base
  `0x1_0F87_0000`; the mirror family is `ow 0x1_0F81_0000`, `ow_b 0x1_0F83_0000`,
  `adj 0x1_0F85_0000`, `fix 0x1_0F87_0000`).
* The camera has code that persists those copies to flash. Lightbulb mapped five such paths:
  `0x1_1CF4_4630` (adj+fix), `0x1_1CF4_46E0` (fix only), `0x1_1CFA_BEB0`, `0x1_1D02_3C10` (inferred
  power-off path) and `bat_main` `0x1_1CE7_4E30`. So a "fully reversible" RAM patch could turn into a
  permanent setting change, with no restore path the tool controls.
* They removed the patches in OS 1.4, published a never-write range
  (`0x1_0F81_0000`–`0x1_0F91_63FF`) and made their tooling **test** that no patch address — and no
  allowed address — falls inside it. Related finding: on that body, *selecting* a quality in the menu
  writes `eep_ow+0xF0C6` / `+0xFB80`, and those survive a battery pull; the recovery there is the
  camera's own Reset, not a RAM restore.

Sources: `LoredCast/lightbulb` → `research/RESEARCH_LOG_B24.md`, `research/RESEARCH_LOG_B25.md`,
`docs/KEY_ADDRESSES.md`, `docs/S5II_MEMORY_MAP.md`, CHANGELOG 1.4.

## What we actually know on the original S5

Nothing equivalent is mapped here, and pretending otherwise would be the dangerous version of this
doc. What we do have:

* **Persisted settings exist on this body.** The tool's own guidance says the camera "may remember the
  last recording quality" across a battery swap, and the v2.3 README's cold-boot quirk (empty Rec
  Quality screen, `Reset Rec Settings` as the fix) is a symptom of the same persisted selection. A
  persisted value means a flash-backed store **and** a RAM mirror that the menu reads.
* **Nobody has looked.** The large DRAM dumps in this ecosystem were swept for crypto keys and for
  video/DMA regions, never for settings mirrors. The blind spot is procedural, not luck.

Therefore the guardrail is an **allow-list first, block-list when the map exists**. A block-list over an
unknown map protects nothing — you cannot forbid a range you have not found.

## The model `tools/patch-guard.mjs` enforces

| class | what it is | what it catches |
| --- | --- | --- |
| `forbidden` | physically known-off-limits: live video DMA `0x90000000–0xA0000000`, and at/above `0x8C000000` where the USB service handle leaks and the link wedges | any patch table aimed at hardware the patcher has no business touching |
| `reservedByTool` | the unlocker's own regions: loader/status cave `0x870DD000+0x20000`, staging + dirty-marker cave around `0x870F0000`, and the flash-slot RAM view at `0x876E7000+0x20000` | a patch that overwrites the loader's own code, its command-buffer staging, or the slot image it reads to classify the camera |
| `quarantine` | **save-hazard candidates**, filled in by the probe below. Empty today because nothing is proven on this body yet | a future feature landing on a settings mirror — the rule that Lightbulb wished existed before OS 1.4 |
| reviewed `pages` / `addrs` | every address the current build writes (528 sites in 29 × 64 KiB pages today), bucketed by page with a family tag | a *new* write site appearing without anyone reviewing it. `NEW-PAGE` / `NEW-ADDRESS` fail CI, so a new mode is either intentional-and-reviewed or it is a typo in a table |

The guard does not keep its own copy of the tables. It slices the `<script>` region out of
`docs/index.html` and runs the real `collectV21Patches` over the whole option space (NTSC/PAL × 5 Open
Gate rasters × 4 bitrates × CinemaScope × 3K OG × S35 48p × ALL-I subsets × true-24 × PAL25, plus ~200
seeded random combinations), so the address map it checks is exactly what the browser would send to a
camera, and it cannot drift from the app.

`node tools/patch-guard.mjs selftest` plants one bug per rule in the build (in memory, not on disk) and
requires each to be caught — today 6/6, including a simulated quarantine range to prove that the
save-hazard rule bites the moment the list is populated. That runs in CI, so the guard has to stay
detective, not decorative.

## How to fill the quarantine list: a read-only probe (~15 min, Temporary posture only)

Prerequisites: Temporary (RAM) install or no install at all, battery ≥ 50 %, sacrificial card, and the
read-only debug surface added by this PR (`index.html?debug` or `#debug` → `window.s5dbg`, reads only,
no write primitive).

Take three snapshots of the same window with `await s5dbg.snapshot(base, len)` (block reads via the
app's own open connection):

1. **A** — cold boot, stock settings.
2. **B** — after changing exactly **one** setting that is known to persist (start with the Rec Quality
   selection itself; a second useful one is a picture-style/sharpening value), same session, no power
   cycle.
3. **C** — after a cold boot (battery out ~5 s) with that setting still active.

Candidates are the addresses that moved with the setting **and** survived the power cycle:
`{ a : B[a] ≠ A[a] } ∩ { a : C[a] ≠ A'[a] }`. Read each window twice and require the values to agree —
the sibling body measured roughly one failed read per 700, so never trust a single-read diff.

Where to sweep first: the 29 pages already in `tools/address-manifest.json` (a settings mirror the
patcher already writes to is the highest-consequence case, and those pages are few), then the clusters
the patcher concentrates in (`0x874D0000`, `0x86A00000–0x86A1FFFF`, `0x86FB0000–0x86FCFFFF`), then a
wider sweep if you have the time — the corpus read 31 MiB in about two minutes with `0x5C` block reads.

Confirm a candidate before believing it: change a *different* setting and watch the mirror move again
(a real mirror tracks the setting, a drifting counter does not). Then add one entry:

```json
"quarantine": [
  { "lo": 0x86XXXXXX, "hi": 0x86XXXXXX, "why": "ow-style settings mirror; Rec Quality selection at +0x…",
    "source": "probe YYYY-MM-DD, see PR #NN" }
]
```

From that commit on, **no config may write there** — that is the whole point of the rule. If the
patcher genuinely needs an address inside a quarantined range, that is a design decision, not a
manifest edit: it needs its own PR with a recorded before/after, an explicit restore, and the camera's
own Reset documented as the fallback.

The cheaper offline complement: disassemble the settings-save path in a plaintext `program` RAM dump.
On the S5 II that was what turned "we think these regions are special" into five concrete call sites;
the same analysis on the S5 dump would let the quarantine list be derived instead of probed.

## What this does not prove

* The probe finds **mirrors of persisted settings**, not every save path, and not every saved setting.
* A clean sweep is not proof of absence — the allow-list is what keeps protecting you in that case.
* Nothing here touches the encoder-acceptance risk (#12/#15/#23 class): a build that passes the guard
  can still produce a clip the recorder does not accept. That stays a recording-session problem.

## Regenerating

```bash
node tools/patch-guard.mjs update     # rewrite tools/address-manifest.json from docs/index.html
node tools/patch-guard.mjs md         # rewrite docs/ADDRESS-MAP.md (the human-review view)
node tools/patch-guard.mjs check      # exit 1 = refused
node tools/patch-guard.mjs selftest   # prove the rules bite
```

When a PR legitimately adds a mode, run `update` + `md` and keep them in the commit — the manifest diff
*is* the review of the new write sites.

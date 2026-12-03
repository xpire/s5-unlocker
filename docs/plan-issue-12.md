# Plan: make CinemaScope 24p coexist with stock `5.9K 30p` (issue #12)

Status: draft for review. All byte counts below were measured by running the real
`buildRuntimeHooks()` / `collectV21Patches()` from `docs/index.html` in node
(via `node tools/parity/budget.mjs`).

## Answer up front

**Yes — but only for the default profile.** With CinemaScope 48p off (the shipped
default) the guard needs 6 QID stubs and lands at **243 / 288 bytes** of hook window,
with 45 bytes spare, and the u32/u16 tables stay well inside their limits. Turning on
**both** CinemaScope 24p and 48p in one install still overflows (368-412 B), so that
case is either Design B (§4) or a follow-up.

Workaround until this ships: **turn CinemaScope 24p Off in Step 4** and stock
`5.9K 30p` records correctly again (§7).

---

## 1. Root cause (confirmed)

`docs/index.html:1340-1352` installs CinemaScope 24p by rewriting **shared** ISP
geometry at apply time:

```js
[0x86FB300C,5888,6000],[0x86FB3010,3312,2436],          // 5.9K readout record
[0x8656E0E4,sw0,nw0],[0x8656E0E6,sw1,nw1],              // movw r0, 5888
[0x8656E0EA,sh0,nh0],[0x8656E0EC,sh1,nh1],              // movw r0, 3312
[0x866DF896,...],[0x866DF89C,...],                      // stage 4
[0x877C1E9E,...],[0x877C1EA2,...],                      // VCL
```

The firmware's mode table (`logs/extract_20261130_002305_record.txt`, `modes` dump)
has **four** records that use the 5.9K branch, and tile records map 1:1 at stride `0x180`:

| mode record | size | id | tile record | patched by scope24 |
|---|---|---|---|---|
| `0x86A08C54` | 5888x3312 | 6 | `0x86A111D4` | no |
| `0x86A08CC8` | 5888x3312 | 7 (**stock 30p**) | `0x86A11354` | **no** |
| `0x86A08D3C` | 5888x3312 | 8 | `0x86A114D4` = `TILE59K_2400_BASE` | yes |
| `0x86A08DB0` | 5888x3312 | 9 | `0x86A11654` = `TILE59K_2398_BASE` | yes |

Only the chosen fps variant gets its descriptor + tile record updated, but the
`5888/3312` immediates in the shared scaler code are overwritten unconditionally.
The stock 30p entry therefore feeds a scope-shaped ISP output into a 16:9 encoder
canvas → half the frame is never written → green band, corrupt MOV, playback hang.

Pixel evidence from the issue screenshot: decoded picture region is 3456x1414
(2.444 ≈ 5952x2432) and the green region starts at 49.45 % of the frame width —
`2944 / 5952 = 49.46 %`, i.e. exactly one stock tile column.

**Why 48p works:** CinemaScope 48p changes only the *height* and guards every
shared code site with a QID test (`emitCondMovw('hook_s3_h', 7, 2160, 1600, 0x0656E02A)`).
CinemaScope 24p has no guard.

---

## 2. Hard budgets (measured)

| budget | limit | issue #12 config | max config (24p+48p+lv+hdmi+fhd120) |
|---|---|---|---|
| u32 patch entries | 113 | 29 | 59 |
| u16 patch entries | 131 | 56 | 80 |
| hook blob | **288 B** (`HOOKS_MAX_LEN = 0x0120`) | 87 B | 260 B |
| copy blob | 1072 B (fixed: `RAM_CMD_TOTAL_LEN 3248 − RAM_CMD_COPY_OFF 2176`) | fully used | fully used |

Re-verify at any time with `node tools/parity/budget.mjs` (no camera or network needed):

```
profile                  u32/113  u16/131  hooks/288
issue-12                 29       56       87
max-24p-48p              59       80      260
pal-open-gate            51       35        0
og-42k + scope24         81       69       87
```

The u16 table is **net-neutral** for Design A: each of the six sites currently writes
2 halfwords (`[site, sw0, nw0], [site+2, sw1, nw1]`), and the redirect writes the same
2 halfwords (`[site, stk0, bw0], [site+2, stk1, bw1]`), so 12 entries out, 12 entries in.

Base usage before any 24p guard:

```
24p only            76 B
24p + letterbox     87 B
24p + 48p + lv     260 B      (28 B headroom)
```

Measured cost of adding QID-guarded stubs for the six 5.9K code sites
(`emitCondMovw` as it exists today, vs. the same stub with the
`push r0,r1 / pop r0,r1` + `0xF3EF 0x8100` / `0xF381 0x8800` frame removed):

| design | stubs | B/stub | total hook | fits 288 B? |
|---|---|---|---|---|
| baseline, 48p off | 0 | – | **87** | ✓ |
| 4 full stubs (s3+ s4 only) | 4 | 38 | **239** | ✓ (49 spare) |
| 6 full stubs | 6 | 38 | **304** | ✗ |
| 4 compact stubs | 4 | 26 | **191** | ✓ (97 spare) |
| **6 compact stubs** | 6 | 26 | **243** | ✓ (45 spare) |
| 6 compact + 48p full stubs | 10 | 26/31 | **412** | ✗ |
| 6 compact + 48p compact stubs | 10 | 26/31 | **368** | ✗ |
| Design B (one self-patching hook, §4) | 1 | ~90 | **~180** | ✓ (both scopes) |

**Conclusion:** yes, it fits — for the default profile (CinemaScope 48p off, which is
the shipped default) all six guarded stubs fit at 243/288 bytes using compact stubs.
Enabling **both** CinemaScope 24p and 48p in the same install exceeds the window, so
that combination requires Design B or moving stubs into the PB2 loader.

---

## 3. Design A — QID-guarded stubs for the 5.9K branch (ship first)

Add a `scope24En` counterpart to the existing 48p machinery.

```js
// in buildRuntimeHooks(scope24En, scope24Aspect, scope48En, scope48Aspect)
if (scope24En) {
  emitCondMovw('h_s3_w24',  0, 5888, fw, 0x0656E0E8);
  emitCondMovw('h_s3_h24',  0, 3312, fh, 0x0656E0F0);
  emitCondMovw('h_s4_w24',  0, 5888, fw, 0x066DF89A);
  emitCondMovw('h_s4_h24',  0, 3312, fh, 0x066DF8A0);
  emitCondMovw('h_vcl_w24',14, 5888, fw, 0x077C1EA0);
  emitCondMovw('h_vcl_h24',11, 3312, fh, 0x077C1EA6);
}
```

and in `collectV21Patches`, replace the six unconditional `all16.push` immediates with
the hook-site `B.W` redirections (same pattern as the 48p block at line 1409-1417):

```js
for (const [site, stk0, stk1, lbl] of [
  [0x8656E0E4, 0xF241, 0x7000, 'h_s3_w24'],   // movw r0, 5888
  [0x8656E0EA, 0xF240, 0x40F0, 'h_s3_h24'],   // movw r0, 3312
  [0x866DF896, 0xF241, 0x7000, 'h_s4_w24'],
  [0x866DF89C, 0xF240, 0x40F0, 'h_s4_h24'],
  [0x877C1E9E, 0xF241, 0x7E00, 'h_vcl_w24'],  // rd differs per site - confirm in §5
  [0x877C1EA2, 0xF240, 0x4B00, 'h_vcl_h24'],
]) { /* site -> B.W hook, resume = site + 4 */ }
```

> The `stk0/stk1` halfwords above are derived from the existing patch table plus the
> `pipeline` dumps in `logs/` (`0x8656E0EA = F240 40F0`). They have **not** been read
> back from the camera with the new sites disassembled — §5 step 2 does that before
> any code is written. `preflight` will reject the install anyway if `stk0/stk1` are
> wrong (`Preflight mismatch at <addr>`), so a wrong table cannot brick a camera by
> itself, but it would silently abort the install.

To get from 38 B to the measured 26 B compact stub, drop the `0xB403 / 0xF3EF 0x8100`
and `0xF381 0x8800 / 0xBC03` save-restore frame. **That is only safe if the registers
the stub clobbers are dead at that site** — verify with the §5 probe (single-step a
record in stock 5.9K 30p with the compact stub installed and confirm no corruption).
If it is not safe, use 4 stubs (stage 3 + stage 4 only, 239 B) and leave the VCL sites
patched unconditionally, which is acceptable only if §5 shows the VCL sites are on the
monitor/proxy path rather than the encode path.

If the window is still too tight:

1. **Stage-local decision flag** — the first stub in a stage writes a 1-word flag to
   scratch; the following stubs become `ldr rX,[pc,#flag]; cmp; beq; movw imm; b; movw imm; b.w`
   (~20 B).
2. **Move `h_vcl_*` stubs into the PB2 loader** (`PB2_RAM_BASE = 0x876E7000`; the loader
   image uses only `0x28..0x1EF` of a 4 KiB blob inside a `PB2_SIZE = 0x20000` region).
   Only Temporary installs are capped at 288 B; "Always On" installs are not.

Guard the fps/pointer entries too if probing shows they are shared:

```js
[0x86FC03F0, 5000, 2398]                 // fps numerator for the whole 5.9K family?
[0x86FBDDAC, 0x06FBD830, 0x06FBD5A0]     // code pointer redirect
```

Also fix `hook_lv`: the letterbox aspect is applied on `den == 1001` with no QID test,
which is why the viewfinder shows a scope letterbox in stock 30p.

---

## 4. Design B — one geometry hook, table-driven, self-patching

Instead of ten per-site stubs that each test the QID at execution time, Design B runs
**once per mode change** and rewrites the `movw` immediates in place.

### 4.1 Trigger: reuse the existing `hook_lut`

`hook_lut` (installed at `0x8649F870` -> `0x070DD510+…`) is entered when the rec-quality
LUT is consulted, i.e. exactly when a mode is armed, and it **already has the active QID
in `r2`**:

```js
e16(encLdrPc(cur(), lbl('c_qid'), 2));
e16(0x8812);      // ldrh r2,[r2]     <- QID, already there
e16(0x0452);      // lsls r2,r2,#16
e16(0x0C52);      // lsrs r2,r2,#16
```

So Design B adds **zero new patch entries**: no `B.W` redirects at the six sites, no
extra `u16` table rows (Design A costs 12 of the 131 `u16` slots; B costs 0).

### 4.2 Stub

```
hook_lut:                          ; r2 = active QID (already computed)
  ...
  ldr  r3,=last_qid  ; ldrh r1,[r3]
  cmp  r1,r2         ; beq  ret          ; nothing changed, ~2 cycles
  strh r2,[r3]                             ; remember
  ldr  r1,=scope_qid ; ldrh r1,[r1]
  cmp  r1,r2         ; bne  stk
  ldr  r0,=t_scope   ; b    loop
stk:
  ldr  r0,=t_stock
loop:
  ldr  r1,=t_sites   ; movs r2,#N
l2:
  ldr  r3,[r1]       ; add r1,#4
  ldrh r4,[r0]       ; add r0,#2
  strh r4,[r3]
  subs r2,#1         ; bne  l2
  ldr  r0,=&icache_inval ; blx r0
ret:
  bx   lr
```

Three parallel tables, all inside the hook blob:

```
t_sites   : N x u32   physical/uncached alias of each movw, masked to 0x0… when branching
t_stock   : N x u16   stock immediate halfword
t_scope   : N x u16   scope immediate halfword
```

Because the tables are **data**, adding a site costs 8 bytes of table and 0 bytes of
code — the loop count `N` is the only code-side change.

### 4.3 What the tables contain

`encodeMovw` shows both 5.9K pairs keep the **same first halfword**, so only the second
halfword has to be stored:

| site | stock | scope |
|---|---|---|
| `0x8656E0E4` `movw r0,5888` | `F241 7000` | `F241 7040` |
| `0x8656E0EA` `movw r0,3312` | `F640 40F0` | `F640 1080` |
| `0x866DF896` / `0x866DF89C` | same pair | same pair |
| `0x877C1E9E` `movw r14,5888` | `F241 7E00` | `F241 7E40` |
| `0x877C1EA2` `movw r11,3312` | `F640 4BF0` | `F640 1B80` |

CinemaScope 48p's `movw r7,2160 -> 1600` changes **both** halfwords
(`F640 0770 -> F240 6740`), so the 48p sites enter the table as two halfword rows each.

### 4.4 Measured size

Prototype built with the real encoders (`tools/parity/design-b.mjs`, tables included):

| design | 24p only | 24p + 48p | fits 288 B |
|---|---|---|---|
| A, 6 compact stubs | 243 | 368 | 24p only |
| B2, per-site `it eq` selector (24 B/site) | 211 | 291 | 24p only |
| **B1, table-driven self-patch** | **219** | **251** | **both** |

B1 is the only variant that fits the 24p+48p combination, and its cost is **constant**
with respect to the number of sites.

### 4.5 Cache / aliasing

* Read-only code is visible at two aliases: `0x0656E0E4` (executable/cached) and
  `0x8656E0E4` (the alias the installer already writes to). The existing 48p hook uses
  `encodeBw((site & 0x7FFFFFFF) >>> 0, …)`, confirming the `+0x80000000` aliasing.
* Writing through the `0x86…` alias means no D-cache clean of a dirty code line.
* An **I-cache invalidate is still required**, once per mode change. `SIG_CHECKS` already
  anchors `icache_inval` at `0x86410026` (executable alias `0x06410026`) and
  `dcache_clean` at `0x8640FF76`.
* **Unknown:** the calling convention of those two helpers. `RAM_STUB_HWS` in
  `docs/index.html:889` calls them at install time; decode that stub (§5 step 4) to copy
  the exact register setup before using it on the hook path.

### 4.6 Risks specific to B

1. Self-modifying ISP code — a wrong `strh` corrupts a live scaler instruction. Mitigated
   by the preflight read-back of `stk` values and by keeping the stock row in the table,
   which restores stock geometry for any non-scope QID (including on uninstall).
2. Timing: the patch must land before the affected scaler runs. `hook_lut` fires on mode
   arm, which precedes recording; live-view start is a separate hook if needed.
3. `N` must be a compile-time constant because the loop uses `movs r2,#N` (imm8 ≤ 255) —
   fine for the 14 halfword rows a full 24p+48p install needs.
4. I-cache flush on every mode change adds latency to the mode-switch path; acceptable
   (once per selection, not per frame).

## 4b. New finding: flag liveness (and why it matters for the design choice)

Running `tools/parity/firmware.mjs` against a post-boot program dump
(`program_postboot_after_official_v29.bin`, base `0x86280000`) turns the "we think
this is safe" assumptions into facts:

```
patch sites (CinemaScope 24p)
  0x8656E0E4  s3.w   F241 7000  OK
      resume: 0x8656e0e8 str r0,[r5]  0x8656e0ea movw r0  0x8656e0ee b
  0x8656E0EA  s3.h   F640 40F0  OK
      resume: 0x8656e0ee b  0x8656e0f0 movw r0  0x8656e0f4 str r0,[r5]
  0x866DF896  s4.w   F241 7000  OK
  0x866DF89C  s4.h   F640 40F0  OK
  0x877C1E9E  vcl.w  F241 7E00  OK
      FLAG HAZARD: 0x877c1ea6 b<cond 0x2> reads the flags a hook stub would clobber
  0x877C1EA2  vcl.h  F640 4BF0  OK
      FLAG HAZARD: 0x877c1ea6 b<cond 0x2> reads the flags a hook stub would clobber
```

All six stock halfwords are confirmed byte-exact, so the preflight values are right.
But **the two VCL sites are followed by a conditional branch** (`bhs`):

```
0x877C1E9C  lsrs r6, r5, #0x1c     ; sets flags
0x877C1E9E  movw lr, #0x1700       ; <- site 1
0x877C1EA2  movw fp, #0x0cf0       ; <- site 2
0x877C1EA6  bhs  ...               ; consumes the flags set at 0x877C1E9C
```

A per-site stub (Design A) ends with `cmp` + `b`, so it destroys the very flags that
`bhs` reads. That is a silent correctness bug in exactly the design that looked
safest, and it is invisible without either a dump or a camera.

The already-shipped CinemaScope 48p stubs have the same pattern at `0x866DF866`
(`mov.w r0, #0xB80` then `b<cond 0x2>`), so this appears to be a pre-existing latent
issue rather than something new — worth a separate look.

**Consequence for the design choice:** Design B (§4) applies its writes from
`hook_lut`, on a completely different path, and never executes inside the scaler, so
it leaves APSR, `r0`, `r1` and `lr` untouched. Given the VCL hazard, **Design B is now
the recommended implementation**, not just the one that fits the hook window.

## 5. Must confirm on hardware before coding

**Most of this is now answered offline** — see §4b and `tools/parity/firmware.mjs`.
What still needs the camera:

```bash
./s5_raw_probe ping
./s5_raw_probe raw                                  # ACTIVE_QID while scope mode selected
./s5_raw_probe modes 0x86A08A84 0x86A09200          # confirm the 4x 5888x3312 records
./s5_raw_probe hex  0x8656E0E0 0x40                # exact movw sites for the 5888 branch
./s5_raw_probe hex  0x866DF890 0x40
./s5_raw_probe hex  0x877C1E90 0x40
./s5_raw_probe hex  0x86FB2E00 0x300               # is there one 5.9K readout record or several?
```

Answers needed:
1. Which QID is the scope slot (`ACTIVE_QID` with scope selected)?
2. Are `0x86FB300C/0x86FB3010` per-mode or shared across ids 6/7/8/9?
3. Are the VCL sites (`0x877C1E9E`) on the recording path or the monitor path only?
   If monitor-only, Design A needs only 4 stubs and fits immediately.

---

## 6. Acceptance tests

**Offline (unit):**
* `node tools/parity/budget.mjs` → every profile reports `hooks <= 288`, `u32 <= 113`,
  `u16 <= 131`; add the new `scope24` profiles to that script first.
* `collectV21Patches()` does not throw `Conflicting patch` / `u16 table overflow` /
  `Runtime hooks too large` for any profile the UI can produce.
* Digest + `tag` unchanged for existing profiles: byte-diff the generated image against
  v2.1 for every profile that does **not** enable scope24 → must be identical.

**On camera:**
1. Install with CinemaScope 24p **on**, CS6K, 24.00p, 200M (the issue #12 config).
2. Record 10 s in **stock `5.9K 30p 420/10-L`**.
   Expect `ffprobe` → `5888x3312`, no green band, in-camera playback OK.
3. Record 10 s in the **scope** slot. Expect `5952x2432`, full frame valid.
4. Alternate 30p → scope → 30p within one power cycle; repeat after battery re-insert.
5. Regression: PAL profile (scope24 forced off) and 48p-only profile — verify
   `4K 60p 200M 10-bit` stock and `4K 60p 150M 8-bit` both still record clean.
6. Uninstall (reverse command buffer) → confirm the six halfwords read back as
   `F241 7000 / F240 40F0 / …` and the hook window is `0xFF`.

---

## 7. Docs / comms changes

* README row for CinemaScope 24p: change "Unlocked `5.9K 29.97p` is untouched" to
  "5.9K 30p/25p keep their stock readout" once the guard is in place.
* Add a troubleshooting line: if the MOV Rec Quality menu shows a scope detail line in
  a stock 5.9K mode, the guard did not apply — reinstall or uninstall.
* Close #12 with a note describing the shared-branch cause and the workaround
  (turn CinemaScope 24p off) for anyone still on v2.0/v2.1.

#!/usr/bin/env node
// tools/demand.mjs — the "demand model": necessary conditions a change-set must satisfy, derived from
// (a) the firmware's own structures (mode/record/row timing table in the FW 2.9 dump) and (b) the corpus
// sextuple doctrine (kb/05: a recording mode = menu/WL + DESC/TILE + codec entry + fps-admit/TG + label + icon).
//
// It is deliberately NOT tuned to any known bug. It measures:
//   D1 rate-in-FW      every value written into a known rate word must exist as a real fps in FW
//   D2 claim-has-timing  a release that ADVERTISES a frame rate (commit message / UI-label text) must also
//                        write a rate word or a timing-row/record site consistent with that rate
//   D3 claim-has-raster  a release that advertises a raster must write DESC/TILE geometry
//   D4 sextuple          a change-set that adds a qid to menu/whitelist must touch the other layers
//
// Inputs it prefers (produced by the sub-agents, cross-checked by the orchestrator):
//   tools/fw-timing.json   (fpsx100 set + timing row/record ranges from the dump)
//   tools/fw-regions.json  (address → family taxonomy derived from the shipping build)
// Falls back to the orchestrator's interim tables (marked "INTERIM" in output).
//
// Usage: node tools/demand.mjs <rev|tag> [...]      e.g. v2.0 v2.1 v2.2 v2.3
import { changeSet, setOf, setRepo, repoDir } from './change-sets.mjs';
import fs from 'node:fs';
const J = (p) => { try { return JSON.parse(fs.readFileSync(new URL(p, import.meta.url), 'utf8')); } catch { return null; } };
const TIM = J('./fw-timing.json'), REG = J('./fw-regions.json'), RATE = J('./rate-sites.json');

// ---- timing facts -------------------------------------------------------
const INTERIM_FPS = [2398, 2400, 2500, 2997, 3467, 4795, 4800, 5000, 5994, 10000, 11909, 11988,
  12500, 14985, 15000, 17982, 23977, 47952];                      // read out of the dump by the orchestrator
const fpsx100 = new Set(TIM?.fpsx100Set?.length ? TIM.fpsx100Set : INTERIM_FPS);
const inRange = (a, rs) => rs.some(r => a >= r[0] && a <= r[1]);
// rows/records/TG blocks in the dump: cached 0x06FB0000-0x06FBFFFF -> uncached 0x86FB0000-0x86FBFFFF
// (mode-table triples themselves at 0x86FC0280-0x86FC0594 are NOT rows: they select rates, they don't time them)
const INTERIM_ROWS = [[0x86fb0000, 0x86fbffff]];
const rows = TIM?.timingRegionUncached?.filter(r => /row|record/i.test(r.what))
  .map(r => [parseInt(r.lo, 16), parseInt(r.hi, 16)]) || INTERIM_ROWS;
// ---- address families ---------------------------------------------------
const INTERIM_FAM = {
  rateWord: [[0x86fc0350, 0x86fc0410], [0x86fc02a0, 0x86fc02b0], [0x86fb0a50, 0x86fb0aa0],
             [0x86fc0480, 0x86fc04a0], [0x866b7890, 0x866b78b0], [0x878945e0, 0x87894600]],
  scaler:   [[0x87451000, 0x87452c00], [0x86825000, 0x86825b00]],   // scaler + S&Q gate words
  descTile: [[0x86a08000, 0x86a09800]],
  codec:    [[0x867e7000, 0x867e7200], [0x86e3d6c0, 0x86e3d700], [0x877c20a0, 0x877c20e0],
             [0x8656e0c0, 0x8656e110], [0x866df860, 0x866df8b0]],
  menuWL:   [[0x86462c00, 0x86462e80], [0x8649da00, 0x8649dc00], [0x86aa4400, 0x86aa4800]],
  label:    [[0x874db000, 0x874dd000]],
};
const FAMMAP = { menuUI: 'menuWL', whitelist: 'menuWL', codecBitrate: 'codec', fpsRate: 'rateWord',
  timingTG: 'timing', labelString: 'label', descTile: 'descTile', icon: 'icon', other: 'other' };
const AGENTFAM = Object.fromEntries(Object.entries(REG?.familyOf || {}).map(([k, v]) =>
  [k.toLowerCase(), FAMMAP[v] || v]));
const famOf = (a) => {
  const k = (typeof a === 'string' ? a : '0x' + a.toString(16)).toLowerCase();
  if (AGENTFAM[k]) return { f: AGENTFAM[k], src: 'agent fw-regions.json' };
  for (const [f, rs] of Object.entries(INTERIM_FAM)) if (inRange(a, rs)) return { f, src: 'interim' };
  return { f: 'other', src: 'interim' };
};
// ---- derived rate-word sites (from the firmware itself) ----------------
// A site is a rate word iff the firmware's own stock halfword there is one of the rates the FW's mode
// table contains. This is what stops D1 from firing on fps-admit MASKS (0x866B7898 = 0xB138 = 45368) and
// clock divisors (0x86FC02A4 = 26396) — the interim family list could not tell those apart.
const rateSites = new Map((RATE?.sites || []).map(s => [s.addr, s]));
let classRowFps = null;
if (TIM && TIM.classIndex) {
  classRowFps = {};
  for (const [c, v] of Object.entries(TIM.classIndex)) {
    const seen = new Set();
    for (const e of (v.entries || [])) if (e.rowFps) seen.add(e.rowFps);
    classRowFps[c] = [...seen];
  }
}

// ---- the advertised-claim record ---------------------------------------
const RATE_WORDS_TXT = { '120': [11988, 12000, 11909], '119.88': [11988], '100': [10000],
  '60': [5994], '59.94': [5994], '50': [5000], '48': [4795, 4800], '30': [2997], '25': [2500],
  '24': [2398, 2400], '150': [14985, 15000], '179.82': [17982], '239.77': [23977], '2398': [2398],
  '4795': [4795], '5994': [5994], '11988': [11988], '11909': [11909] };
import { execFileSync } from 'node:child_process';
let REPO = repoDir();
const msg = (rev) => execFileSync('git', ['-C', REPO, 'show', '-s', '--format=%s%n%b', rev], { encoding: 'utf8' });
const QUOTED = /(['"])((?:(?!\1)[^\n]){1,160})\1/g;
function claimRecord(rev, cs) {
  // A claim is what the patch SHOWS THE USER: rates/rasters inside string literals it adds
  // (menu labels, option names) — not prose in commit messages, which caused the 4 false positives.
  const quoted = cs.addedText.flatMap(l => [...l.matchAll(QUOTED)].map(m => m[2]));
  const texts = [...quoted];
  const rates = new Set(), rasters = new Set();
  for (const t of texts) {
    for (const m of String(t).matchAll(/\b(\d{2,3}(?:\.\d{1,2})?)\s*p\b|\b(\d{2,3}(?:\.\d{1,2})?)fps\b/gi)) {
      const v = (m[1] || m[2]).toLowerCase();
      (RATE_WORDS_TXT[v] || []).forEach(f => rates.add(f));
    }
    for (const m of String(t).matchAll(/\b(\d{3,4})\s*[x×]\s*(\d{3,4})\b/g)) {
      const w = +m[1], h = +m[2]; if (w >= 1000 && h >= 500) rasters.add(`${w}x${h}`);
    }
  }
  return { rates: [...rates], rasters: [...rasters] };
}
// ---- the gate ----------------------------------------------------------
function audit(rev) {
  const cs = changeSet(rev);
  const cl = claimRecord(rev, cs);
  const addsHasMenu = () => fam('menuWL').length > 0;
  const adds = cs.adds.map(a => ({ ...a, f: famOf(parseInt(a.addr, 16)).f }));
  const fam = (f) => adds.filter(a => a.f === f);
  const timing = adds.filter(a => inRange(parseInt(a.addr, 16), rows));
  const proseOnly = (() => { const t = [msg(rev), ...cs.addedText, ...cs.rateMentions].join(' ');
    const r = new Set(); for (const m of t.matchAll(/\b(\d{2,3}(?:\.\d{1,2})?)\s*p\b/gi)) (RATE_WORDS_TXT[m[1].toLowerCase()] || []).forEach(v => r.add(v)); return [...r]; })();
  const find = [];
  // D1 — only sites the FIRMWARE itself proves are rate words (stock halfword ∈ FW's own rate set)
  for (const a of adds) {
    const s = rateSites.get(a.addr); if (!s) continue;
    const v = a.patch; if (v == null || v < 2000 || v > 60000) continue;
    if (!fpsx100.has(v)) find.push({ rule: 'D1-rate-in-FW', sev: 'ERROR', site: a.addr,
      note: `writes ${v} (=${(v / 100).toFixed(2)}p) into a rate field (stock ${s.stockHalf}); no such rate exists anywhere in this firmware` });
    else if (v !== s.stockHalf && s.class != null && classRowFps && classRowFps[s.class]) {
      const ceil = Math.max(...classRowFps[s.class]) * 100;
      const exact = classRowFps[s.class].some(f => Math.abs(f * 100 - v) <= 100);
      if (v > ceil + 100) find.push({ rule: 'D5-rate-class-row', sev: 'ERROR', site: a.addr,
        note: `sets class ${s.class} to ${(v / 100).toFixed(2)}p, but that class's timing rows top out at ${ceil / 100}p (no row can time it)` });
      else if (!exact) find.push({ rule: 'D5-rate-class-row', sev: 'WARN', site: a.addr,
        note: `sets class ${s.class} to ${(v / 100).toFixed(2)}p: inside the row ceiling (${ceil / 100}p) but no row is timed at it — needs a divisor change or an authored row` });
    }
  }
  if (!TIM) find.push({ rule: 'D5-rate-class-row', sev: 'NOTE', site: '(gate)',
    note: 'D5 not evaluated: needs tools/fw-timing.json (class -> row fps coverage)' });
  if (proseOnly.filter(r => !cl.rates.includes(r)).length)
    find.push({ rule: 'prose-mention', sev: 'NOTE', site: '(change-set)',
      note: `rates mentioned only in prose/comments (no user-visible claim): ${proseOnly.filter(r => !cl.rates.includes(r)).join(', ')} — not a finding` });
  // D2 — an advertised rate must have timing evidence
  const base = setOf(cs.parent);
  for (const r of cl.rates) {
    const written = adds.some(a => a.patch === r);                    // set writes this rate somewhere
    const inBase  = [...base.values()].some(v => v.patch === r || v.stock === r); // base already has it
    const touched = timing.length > 0;
    if (!written && !inBase && !touched) find.push({ rule: 'D2-claim-has-timing', sev: addsHasMenu() ? 'ERROR' : 'WARN',
      site: '(change-set)', note: `advertises ${(r / 100).toFixed(2)}p but writes no rate word and no timing row/record site (0 writes in ${rows.map(r => r.map(x => '0x' + x.toString(16)).join('-')).join(',')})` });
  }
  // D3 — an advertised raster must have descriptor geometry
  if (cl.rasters.length && !fam('descTile').length && !fam('codec').length)
    find.push({ rule: 'D3-claim-has-raster', sev: 'ERROR', site: '(change-set)',
      note: `advertises ${cl.rasters.join(', ')} but writes no DESC/TILE or codec geometry` });
  // D4 — sextuple completeness when a qid enters menu/whitelist
  if (fam('menuWL').length) {
    const need = ['descTile', 'codec', 'rateWord', 'label'];
    const missing = need.filter(f => !fam(f).length);
    if (missing.length) find.push({ rule: 'D4-sextuple', sev: 'WARN', site: '(change-set)',
      note: `touches menu/whitelist without touching: ${missing.join(', ')}` });
  }
  return { rev: cs.rev, subject: cs.subject.trim(), adds: adds.length, dels: cs.dels.length,
    claims: cl, famCounts: Object.fromEntries([...new Set(adds.map(a => a.f))].map(f => [f, fam(f).length])),
    timingWrites: timing.length, find };
}
let argv = process.argv.slice(2);
if (argv[0] === '--repo') { setRepo(argv[1]); REPO = repoDir(); argv = argv.slice(2); }
const revs = argv;
if (!revs.length) { console.error('usage: node tools/demand.mjs <rev|tag> [...]'); process.exit(2); }
console.log(`tables: timing=${TIM ? 'agent fw-timing.json' : 'INTERIM'} regions=${REG ? 'agent fw-regions.json' : 'INTERIM'} fps=${fpsx100.size}`);
for (const r of revs) {
  const a = audit(r);
  const err = a.find.filter(f => f.sev === 'ERROR').length, warn = a.find.filter(f => f.sev === 'WARN').length;
  console.log(`\n${a.rev} ${a.subject.slice(0, 62)}\n  adds=${a.adds} dels=${a.dels} timingWrites=${a.timingWrites} rates={${a.claims.rates.join(',')}} rasters={${a.claims.rasters.slice(0, 6).join(',')}}`);
  console.log(`  families: ${JSON.stringify(a.famCounts)}`);
  console.log(`  VERDICT: ${err ? 'ERROR' : warn ? 'WARN' : 'PASS'}  (E=${err} W=${warn})`);
  a.find.forEach(f => console.log(`    ${f.sev} ${f.rule} @${f.site}: ${f.note}`));
}

#!/usr/bin/env node
/*
patch-guard.mjs — the address-map guardrail ("save-hazard" model) for docs/index.html.

Why: every patch this tool applies is a raw write into live camera RAM, and we do not have a complete
map of what that RAM *means*. Lightbulb (S5 II) learned that the hard way: three of their processing
patches were writing RAM copies of the camera's saveable settings (`eep_fix`), so a "volatile" patch
could get persisted to flash by the camera's own save path — they removed the patches, published a
never-write range, and added tests that fail if any patch address touches it
(lightbulb research/RESEARCH_LOG_B24.md, CHANGELOG 1.4). The equivalent settings store on the
original S5 is **not mapped**, and the corpus has only positive evidence that it exists: the v1.5
README tells users the camera "may remember the last recording quality" across a battery swap, so at
least one persisted setting has a RAM mirror somewhere in the range we write into.

So the guardrail is an allow-list, not a block-list, because a block-list of an unknown map protects
nothing:

  1. forbidden      — physically known-off-limits ranges (live video DMA, the >0x8C000000 USB black
                      hole). Hard error, independent of the manifest.
  2. reservedByTool — the unlocker's own staging/loader cave and the PB2 slot RAM view. Hard error:
                      a patch must never land on the loader's own code or its copy buffer.
  3. quarantine     — save-hazard candidates, filled in by the read-only probe documented in
                      docs/SAVE-HAZARD.md. Empty today because nothing is proven on this body yet;
                      the guard is built so that filling it costs one JSON entry, and the moment an
                      address is in it no config may write there again.
  4. pages/addrs    — the reviewed set: every address the current build writes, bucketed by 64 KiB
                      page. A new address outside it fails the check; you either fix the table or run
                      --update and review the diff in the PR.

It reads the shipped app rather than a copy of its tables: it slices the <script> region out of
docs/index.html and runs the real collectV21Patches / buildPostboot2V21Image, so the guard can never
drift from what the browser would actually send. Node >= 18, no dependencies, no camera.

  node tools/patch-guard.mjs check     [docs/index.html]      exit 1 = refused
  node tools/patch-guard.mjs update    [docs/index.html]      regenerate tools/address-manifest.json
  node tools/patch-guard.mjs md        [docs/index.html]      regenerate docs/ADDRESS-MAP.md
  node tools/patch-guard.mjs selftest  [docs/index.html]      plant one bug per rule, require capture
*/

import { readFileSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';

const MANIFEST = new URL('./address-manifest.json', import.meta.url);
const HEX8 = v => '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
const H4 = v => '0x' + (v & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
const die = m => { console.error('patch-guard: ' + m); process.exit(2); };

// ---------- the app, loaded from its own source ----------

const NEED = ['PB2', 'L', 'TB', 'DS', 'SIG_CHECKS', 'collectV21Patches', 'buildPostboot2V21Image',
  'computeV21Digest', 'sha256Hex', 'decodeB64', 'LOADER_ADDR', 'SRC_RAM', 'RB_RAM', 'PB2_RAM_BASE', 'PB2_SIZE'];

function loadApp(text, label) {
  const s = text.indexOf('<script>');
  let cut = text.indexOf('const $ = id =>');
  if (s < 0 || cut < 0) die(label + ': cannot find the app script region');
  let body = text.slice(s + 8, cut);
  const open = body.indexOf('(() => {');
  if (open < 0) die(label + ': no IIFE found');
  const ret = NEED.map(n => `${n}: typeof ${n} !== 'undefined' ? ${n} : undefined`).join(', ');
  let M;
  try { M = new Function('"use strict";' + body.slice(open + 8) + '\nreturn {' + ret + '};')(); }
  catch (e) { die(label + ': script region failed to evaluate: ' + e.message); }
  for (const n of NEED) if (M[n] === undefined) die(label + ': missing ' + n + ' — the builder region moved');
  // hook-site table literals: [0x8656E026, 0xF640, 0x0770, 'hook_s3_h']
  M.hookSites = new Map();
  for (const m of text.matchAll(/\[\s*(0x[0-9A-Fa-f]{8})\s*,\s*(0x[0-9A-Fa-f]{2,4})\s*,\s*(0x[0-9A-Fa-f]{2,4})\s*,\s*'(\w+)'\s*\]/g))
    M.hookSites.set(parseInt(m[1], 16) >>> 0, m[4]);
  M.anchorName = new Map(M.SIG_CHECKS.map(e => [e[0] >>> 0, e[2]]));
  const dr = Object.keys(M.DS).map(k => [M.DS[k] >>> 0, k]).filter(x => x[0] >= 0x80000000).sort((a, b) => a[0] - b[0]);
  M.descBases = dr.map(([base, name], i) => [base, name, (dr.slice(i + 1).find(x => x[0] > base) || [0, '', base + 0x400])[2]]);
  return M;
}

// ---------- the config space the guard walks ----------

const BR = ['200m', '150m', '100m', '72m'];
const OPTS = {
  mode: ['standard', 'pal_standard', 'cinema', 'pal_cinema', 'true_cinema'],
  res_key: ['6k', '46k', '42k', '384k', '288k'], bitrate: BR,
  cinema: [false, true], hdmi1080: [false, true], fhd120: [false, true],
  open_gate_true24: [false, true], true24_4k: [false, true], ana4k_lg: [false, true],
  scope24: [false, true], scope24_mode: ['scope_2398', 'scope_2400'],
  scope24_res: ['6k_scope', '4k_scope', 'uhd_scope', '288k_scope'], scope24_bitrate: BR,
  scope48: [false, true], scope48_exact: [false, true], scope48_rate: ['4795p', '4800p', '5994p', '5000p'], scope48_bitrate: BR,
  s35_uhd48: [false, true], s35_uhd48_bitrate: BR,
  og48: [false, true], og60: [false, true], og48_fps: ['48.00p', '50.00p', '59.94p'], og48_bitrate: BR,
  lv_letterbox: [true, false], t4_labels: [true, false],
};
const ALLI = ['c4k_2997', 'c4k_2398', 'c4k_2400', '4k_2997', '4k_2398', '4k_2400', '4ka_2997', '4ka_2398',
  '4ka_2400', 'fhd_5994', 'fhd_2997', 'fhd_2398', 'fhd_2400'];

const baseCfg = () => ({ mode: 'standard', res_key: '6k', bitrate: '200m', cinema: false, hdmi1080: false,
  fhd120: false, open_gate_true24: false, true24_4k: false, ana4k_lg: false, all_i: false, alli_keys: [],
  s35_uhd48: false, og48: false, og60: false, scope24: false, scope48: false, lv_letterbox: true, t4_labels: true });

function configs(M, n = 200, seed = 1234) {
  const out = [['minimal', baseCfg()],
    ['wizard-default', { ...baseCfg(), open_gate_true24: true, fhd120: true, true24_4k: true, scope24: true }],
    ['pal', { ...baseCfg(), mode: 'pal_standard', fhd120: false }],
    ['everything-on', { ...baseCfg(), res_key: '288k', bitrate: '72m', scope24: true, scope24_res: '288k_scope',
      scope48: true, scope48_exact: true, scope48_rate: '4800p', og48: true, og60: true, s35_uhd48: true,
      true24_4k: true, ana4k_lg: true, all_i: true, hdmi1080: true, fhd120: true, cinema: true,
      alli_keys: (M.UI && M.UI.V23_ALLI_CATALOG || ALLI).map(e => e[0]) }]];
  for (const k of Object.keys(OPTS)) {
    for (const v of OPTS[k]) {
      if (typeof v === 'boolean' && !v) continue;
      const cfg = { ...baseCfg(), [k]: v };
      if (k === 'scope48') { cfg.scope48_exact = true; cfg.scope48_rate = '4800p'; }
      if (k === 'all_i') cfg.alli_keys = ALLI;
      out.push(['on:' + k + '=' + v, cfg]);
    }
  }
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) >>> 8) / 16777216;
  for (let i = 0; i < n; i++) {
    const c = {};
    for (const k of Object.keys(OPTS)) c[k] = rnd() < 0.5 ? OPTS[k][0] : OPTS[k][Math.floor(rnd() * OPTS[k].length)];
    if (!c.scope48) c.scope48_exact = false;
    c.alli_keys = ALLI.filter(() => rnd() < 0.3); c.all_i = c.alli_keys.length > 0;
    out.push(['rand-' + i, c]);
  }
  return out;
}

// walk every config; keep every distinct write address, tagged with family + page
function scan(M, cfgs) {
  const sites = new Map(), throws = [];
  for (const [name, cfg] of cfgs) {
    let r;
    try { r = M.collectV21Patches(cfg); } catch (e) { throws.push([name, e.message]); continue; }
    const push = (a, len, stock, patch) => {
      a = a >>> 0;
      if (!sites.has(a)) sites.set(a, { addr: a, len: 0, stock, patch, cfgs: new Set(), family: familyOf(M, a) });
      const w = sites.get(a); w.cfgs.add(name);
      if (stock !== patch && w.stock !== undefined && w.stock !== stock && w.stock !== null) w.stockConflict = true;
    };
    for (const [a, s, p] of r.all32) push(a, 4, s >>> 0, p >>> 0);
    for (const [a, s, p] of r.all16) push(a, 2, s >>> 0, p >>> 0);
  }
  return { sites, throws };
}

function familyOf(M, addr) {
  if (M.hookSites.has(addr)) return 'hook:' + M.hookSites.get(addr);
  if (M.anchorName.has(addr)) return 'anchor:' + M.anchorName.get(addr);
  for (const [base, name, end] of M.descBases) if (addr >= base && addr < end) return name.replace(/_BASE$/, '');
  return 'code';
}
const PAGE = 0x10000;
const pageOf = a => (a >>> 16) << 16;

// ---------- the rules ----------

function check(M, manifest, sites, throws) {
  const out = [];
  const inRange = (a, r) => a >= (r.lo >>> 0) && a < (r.hi >>> 0);
  const knownThrows = [/Exact 48p requires/, /PAL Open Gate uses 25p/, /PAL high-FPS CinemaScope/,
    /Unsupported NTSC high-FPS rate/, /Invalid hooksBlob length/];
  for (const w of sites.values()) {
    const a = w.addr;
    for (const r of manifest.forbidden)
      if (inRange(a, r)) out.push(['ERROR', 'FORBIDDEN', `${HEX8(a)} (${w.family}, ${w.cfgs.size} configs) is in a forbidden range: ${r.why}`]);
    for (const r of manifest.reservedByTool)
      if (inRange(a, r)) out.push(['ERROR', 'RESERVED', `${HEX8(a)} (${w.family}) is inside the unlocker's own region: ${r.why}`]);
    for (const r of manifest.quarantine)
      if (inRange(a, r)) out.push(['ERROR', 'QUARANTINE', `${HEX8(a)} (${w.family}, ${w.cfgs.size} configs) is a save-hazard candidate (${r.why}, found by ${r.source}) — refusing it is the point of this rule`]);
    const page = HEX8(pageOf(a));
    if (!manifest.pages[page]) out.push(['ERROR', 'NEW-PAGE', `${HEX8(a)} (${w.family}) is in page ${page}, which is not in the reviewed address map — new region, review it before shipping`]);
    else if (!manifest.pages[page].addrs.includes(a)) out.push(['ERROR', 'NEW-ADDRESS', `${HEX8(a)} (${w.family}, ${w.cfgs.size} configs) is a new write site in reviewed page ${page} — if this is intended, run tools/patch-guard.mjs update and review the manifest diff`]);
    if (w.stockConflict) out.push(['WARN', 'STOCK-DRIFT', `${HEX8(a)} expects different stock words in different configs — one table entry is wrong, and guarded writes will mismatch on body`]);
  }
  for (const [name, msg] of throws)
    if (!knownThrows.some(g => g.test(msg))) out.push(['ERROR', 'BUILD', `config '${name}' fails to build: ${msg}`]);
  return out;
}

// ---------- manifest + docs generation ----------

const pageKey = a => HEX8(pageOf(a));
const famTag = f => f.split(':')[0];

function buildManifest(M, text, sites) {
  const pages = {};
  for (const w of sites.values()) {
    const key = pageKey(w.addr);
    if (!pages[key]) pages[key] = { family: [], addrs: [] };
    if (!pages[key].family.includes(famTag(w.family))) pages[key].family.push(famTag(w.family));
    pages[key].addrs.push(w.addr);
  }
  for (const p of Object.values(pages)) {
    p.addrs.sort((a, b) => a - b);
    p.sites = p.addrs.length;
  }
  return {
    schema: 1,
    generatedFrom: {
      htmlSha256: createHash('sha256').update(text).digest('hex'),
      anchors: M.SIG_CHECKS.length, imgSize: M.L.IMG_SIZE, schema: M.L.SCHEMA_V21,
      sites: sites.size, pages: Object.keys(pages).length,
      note: 'generated by tools/patch-guard.mjs update; review the diff in the PR, never hand-edit',
    },
    forbidden: [
      { lo: 0x90000000, hi: 0xA0000000, why: 'live video DMA window — writes here corrupt the viewfinder/recorder path' },
      { lo: 0x8C000000, hi: 0xFFFFFFFF, why: 'at/above 0x8C000000 the USB service handle leaks and the link wedges' },
    ],
    reservedByTool: [
      { lo: M.LOADER_ADDR >>> 0, hi: (M.LOADER_ADDR >>> 0) + 0x20000, why: 'loader/status cave: the patch table region and staging buffers live here' },
      { lo: M.SRC_RAM >>> 0, hi: (M.RB_RAM >>> 0) + 0x4000, why: 'staging + dirty-marker cave used to build and commit the command buffer' },
      { lo: M.PB2_RAM_BASE >>> 0, hi: (M.PB2_RAM_BASE >>> 0) + M.PB2_SIZE, why: 'the flash-slot RAM view (read to classify the slot; never a patch target)' },
    ],
    quarantine: [],
    pages,
  };
}

function markdown(M, manifest, sites) {
  const L = ['// generated by `node tools/patch-guard.mjs md`; reviewed by the PR that regenerated it',
    '', `Reviewed write map for the current build: **${sites.size} distinct addresses in ${Object.keys(manifest.pages).length} pages**`,
    `(html sha256 \`${manifest.generatedFrom.htmlSha256.slice(0, 16)}…\`, ${manifest.generatedFrom.anchors} anchors).`, '',
    '| page | sites | families | why it is written |', '| --- | --: | --- | --- |'];
  const WHY = f => f === 'anchor' ? 'fingerprint + guarded code words (MOVW/branch sites the patch rewrites)'
    : f === 'hook' ? 'hook (BL) install sites — runtime QID gates, not static values'
    : f.startsWith('DESC') ? 'recording-format descriptor block (geometry, macroblocks, bitrates)'
    : f.startsWith('TILE') ? 'tile/core partition table that must agree with its descriptor'
    : 'fps-admit / sensor-clock words, TG timing rows, T4 label strings or menu/whitelist pointer tables (per-address detail lives in tools/address-manifest.json)';
  const pages = Object.entries(manifest.pages).sort((a, b) => b[1].sites - a[1].sites);
  for (const [page, p] of pages)
    L.push(`| \`${page}\` | ${p.sites} | ${p.family.join(', ')} | ${[...new Set(p.family.map(WHY))].join('; ')} |`);
  L.push('', '## Ranges that may never be written (enforced by the guard)', '');
  for (const r of manifest.forbidden) L.push(`- \`${HEX8(r.lo)}–${HEX8(r.hi)}\` — ${r.why}`);
  for (const r of manifest.reservedByTool) L.push(`- \`${HEX8(r.lo)}–${HEX8(r.hi)}\` — the tool's own: ${r.why}`);
  L.push('', '## Quarantine (save-hazard candidates)', '');
  if (!manifest.quarantine.length) L.push('None yet on the original S5 — nothing has proven which RAM range mirrors the',
    'camera\'s saved settings. See `docs/SAVE-HAZARD.md` for the read-only probe that finds it; each',
    'result becomes one JSON entry in `tools/address-manifest.json` and is refused from then on.');
  else for (const r of manifest.quarantine) L.push(`- \`${HEX8(r.lo)}–${HEX8(r.hi)}\` — ${r.why} (source: ${r.source})`);
  return L.join('\n') + '\n';
}

// ---------- selftest: does the guard actually bite? ----------

const MUTATIONS = [
  ['patch aimed at the live video DMA window', 'FORBIDDEN', '[2252745780,116481584,2265830464]', '[2415919104,116481584,2265830464]'],
  ['patch aimed above 0x8C000000 (USB-handle leak)', 'FORBIDDEN', '[2252745792,116481690,2265830592]', '[2348810240,116481690,2265830592]'],
  ['patch moved into an unreviewed 64 KiB page', 'NEW-PAGE', '[[2256691638,17960,8192]', '[[2256757208,17960,8192]'],
  ['patch table beyond the loader\'s u16 capacity', 'BUILD', '"MAX_U16_ENTRIES":280', '"MAX_U16_ENTRIES":8'],
  ['patch into the tool\'s own staging cave', 'RESERVED', '[2255040952,145132396,2265829888]', '[2265833000,145132396,2265829888]'],
];

function selftest(html, manifest) {
  let fails = 0;
  for (const [label, want, old, rep] of MUTATIONS) {
    if (!html.includes(old)) { console.log(`FAIL  ${label}: mutation target not in this build`); fails++; continue; }
    const mutated = html.replace(old, rep);
    const M = loadApp(mutated, label);
    const { sites, throws } = scan(M, configs(M, 40));
    const hits = check(M, manifest, sites, throws).filter(f => f[1] === want);
    if (hits.length) console.log(`ok    ${label} → ${want}: ${hits[0][2].slice(0, 110)}`);
    else { console.log(`FAIL  ${label} NOT caught by ${want}`); fails++; }
  }
  // the quarantine rule must bite once the probe fills it: aim it at a page the build really writes
  const probe = { ...manifest, quarantine: [{ lo: 0x86FB0000, hi: 0x86FD0000, why: 'simulated settings mirror', source: 'selftest' }] };
  const M = loadApp(html, 'quarantine');
  const { sites, throws } = scan(M, configs(M, 40));
  const q = check(M, probe, sites, throws).filter(f => f[1] === 'QUARANTINE');
  if (q.length) console.log(`ok    save-hazard quarantine (simulated) → QUARANTINE: ${q[0][2].slice(0, 110)}`);
  else { console.log('FAIL  quarantine rule never fired — it would not protect the save region'); fails++; }
  return fails;
}

// ---------- cli ----------

const argv = process.argv.slice(2);
const cmd = argv[0] || 'check';
const htmlPath = argv.find(a => !a.startsWith('-') && a !== cmd) || 'docs/index.html';
const html = readFileSync(htmlPath, 'utf8');
const M = loadApp(html, htmlPath);
const readManifest = () => { try { return JSON.parse(readFileSync(MANIFEST, 'utf8')); }
  catch { die('cannot read ' + MANIFEST.pathname + ' — run `node tools/patch-guard.mjs update` first'); } };
const cfgCount = (argv.find(a => a.startsWith('--configs=')) || '--configs=200').split('=')[1];
const { sites, throws } = scan(M, configs(M, +cfgCount));

if (cmd === 'update') {
  const m = buildManifest(M, html, sites);
  writeFileSync(MANIFEST, JSON.stringify(m, null, 1) + '\n');
  console.log(`wrote ${MANIFEST.pathname}: ${m.generatedFrom.sites} sites in ${m.generatedFrom.pages} pages`);
  process.exit(0);
}
if (cmd === 'md') {
  writeFileSync(new URL('../docs/ADDRESS-MAP.md', import.meta.url), markdown(M, readManifest(), sites));
  console.log('wrote docs/ADDRESS-MAP.md');
  process.exit(0);
}
const manifest = readManifest();
if (cmd === 'selftest') process.exit(selftest(html, manifest) ? 1 : 0);

const findings = check(M, manifest, sites, throws);
console.log(`patch-guard: ${sites.size} write sites, ${cfgCount}+${configs(M, 0).length} configs, map has ${manifest.generatedFrom.sites} sites / ${manifest.generatedFrom.pages} pages (html ${manifest.generatedFrom.htmlSha256 === createHash('sha256').update(html).digest('hex') ? 'matches manifest' : 'DIFFERS from manifest — regenerated? review the diff'})`);
for (const [sev, id, msg] of findings.sort((a, b) => a[0] < b[0] ? -1 : 1)) console.log(`${sev.padEnd(5)} ${id.padEnd(13)} ${msg}`);
const errs = findings.filter(f => f[0] === 'ERROR').length;
console.log(`\n${findings.length} findings, ${errs} errors → ${errs ? 'REFUSED (do not take this build to a camera)' : 'address map clean'}`);
process.exit(errs ? 1 : 0);

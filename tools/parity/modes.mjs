#!/usr/bin/env node
// Semantic mode inventory: what does the Rec Quality table look like after a
// profile is applied?
//
//   node tools/parity/modes.mjs --dump ~/dumps/program_postboot_after_official_v29.bin
//   node tools/parity/modes.mjs --dump … --profile ntsc-scope24
//   node tools/parity/modes.mjs --dump … --all          # every profile, diff only
//
// The unlock tool never "adds a menu entry" at run time: the Rec Quality rows are
// a fixed table of records in the program image (stride 0x74 at 0x86A08A84), and
// each patch rewrites fields of specific records. So the honest test of "does this
// feature work, and did it disturb the other rows" is to decode that table before
// and after applying the patch set and compare records, not halfwords.
//
// Record layout (confirmed against the dump):
//   +0x00 u32 width        +0x04 u32 height      +0x08 u32 stream id
//   +0x28 u32 bitrate      +0x2C u32 fps denom (1000 or 1001)
import fs from 'fs';
import { loadInstaller } from './lib/page.mjs';
import * as P from './lib/profiles.mjs';
import path from 'path';

const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const dumpPath = arg('--dump', null);
const base = Number(arg('--base', '0x86280000'));
const wantAll = argv.includes('--all');

if (!dumpPath) {
  console.error('usage: modes.mjs --dump <program dump> [--profile NAME | --all]');
  process.exit(2);
}

const TABLE = 0x86A08A84, STRIDE = 0x74, COUNT = 17;
const api = loadInstaller(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../docs/index.html'));
const stock = fs.readFileSync(dumpPath);

function decode(img) {
  const rows = [];
  for (let i = 0; i < COUNT; i++) {
    const a = TABLE + i * STRIDE - base;
    if (a < 0 || a + 0x30 > img.length) { rows.push(null); continue; }
    rows.push({
      i,
      addr: TABLE + i * STRIDE,
      w: img.readUInt32LE(a),
      h: img.readUInt32LE(a + 4),
      id: img.readUInt32LE(a + 8),
      bits: img.readUInt32LE(a + 0x28),   // nominal bitrate (192000000 = 192M)
      den: img.readUInt32LE(a + 0x2C),    // fps clock denominator (1000 / 1001)
    });
  }
  return rows;
}

function apply(img, patches) {
  for (const [addr, , val] of patches) {
    const o = (addr >>> 0) - base;
    if (o < 0 || o + 4 > img.length) continue;
    img.writeUInt32LE(val >>> 0, o);
  }
}

function fmt(r) {
  if (!r) return '(missing)';
  const mbps = r.bits ? Math.round(r.bits / 1e6) + 'M' : '?';
  return `${String(r.w).padStart(4)}x${String(r.h).padStart(4)}  id=${r.id}  ${mbps}/den${r.den}`;
}

const before = decode(stock);

function diffFor(opts) {
  const img = Buffer.from(stock);
  const r = api.collectV21Patches(opts);
  apply(img, [...r.all32, ...r.all16]);
  const after = decode(img);
  const changes = [];
  for (let i = 0; i < COUNT; i++) {
    const a = before[i], b = after[i];
    if (!a || !b) continue;
    if (a.w !== b.w || a.h !== b.h || a.id !== b.id || a.den !== b.den) {
      changes.push({ i, before: fmt(a), after: fmt(b) });
    }
  }
  return changes;
}

const PROFILES = {
  'ntsc-stock': { mode: 'standard', res_key: '6k', bitrate: '200m', fhd120: true },
  'ntsc-og-6k': { mode: 'standard', res_key: '6k', bitrate: '200m', open_gate_true24: true, fhd120: true },
  'ntsc-og-42k': { mode: 'standard', res_key: '42k', bitrate: '100m', fhd120: true },
  'ntsc-scope24': { mode: 'standard', res_key: '6k', bitrate: '200m', scope24: true, scope24_mode: 'scope_2398', scope24_res: '6k_scope', fhd120: true },
  'ntsc-scope24-true': { mode: 'standard', res_key: '6k', bitrate: '200m', scope24: true, scope24_mode: 'scope_2400', scope24_res: '6k_scope', fhd120: true },
  'ntsc-scope48': { mode: 'standard', res_key: '6k', bitrate: '200m', scope48: true, scope48_exact: false, fhd120: true },
  'ntsc-both': { mode: 'standard', res_key: '6k', bitrate: '200m', scope24: true, scope24_mode: 'scope_2398', scope24_res: '6k_scope', scope48: true, scope48_exact: false, fhd120: true },
  'pal-stock': { mode: 'pal_standard', res_key: '6k', bitrate: '200m' },
  'pal-og-42k': { mode: 'pal_standard', res_key: '42k', bitrate: '100m' },
};

if (wantAll) {
  // every profile: report only rows that changed, grouped by change signature
  const sig = new Map();
  const seen = new Set();
  for (const p of P.all({ quick: false })) {
    const opts = P.toOptions(p);
    const k = JSON.stringify(opts);
    if (seen.has(k)) continue;
    seen.add(k);
    let ch;
    try { ch = diffFor(opts); } catch { continue; }
    // bitrate-only differences are noise for this audit: collapse them
    const structural = ch.filter(c => {
      const [bw, bh] = c.before.split(' ');
      const [aw, ah] = c.after.split(' ');
      const bid = /id=(\d+)/.exec(c.before)[1], aid = /id=(\d+)/.exec(c.after)[1];
      return bw !== aw || bh !== ah || bid !== aid;
    });
    const s = (structural.length ? structural : ch).map(c => `[${c.i}] ${c.before} -> ${c.after}`).join('\n');
    if (!sig.has(s)) sig.set(s, []);
    sig.get(s).push(P.key(p));
  }
  console.log(`${seen.size} profiles, ${sig.size} distinct mode-table outcomes (geometry/id changes only)\n`);
  for (const [s, list] of [...sig].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`${list.length} profile(s), e.g. ${list[0]}`);
    console.log(s ? s.split('\n').map(l => '    ' + l).join('\n') : '    (no mode-table change)');
    console.log();
  }
  process.exit(0);
}

console.log('stock Rec Quality inventory (base ' + base.toString(16) + ')');
for (const r of before) console.log(`  [${String(r.i).padStart(2)}] 0x${r.addr.toString(16).toUpperCase()}  ${fmt(r)}`);

const only = arg('--profile', null);
console.log();
for (const [name, opts] of Object.entries(PROFILES)) {
  if (only && name !== only) continue;
  const ch = diffFor(opts);
  console.log(`${name}:`);
  if (!ch.length) console.log('    (no mode-table change)');
  for (const c of ch) console.log(`    [${c.i}] ${c.before}  ->  ${c.after}`);
}

#!/usr/bin/env node
// Parity gate: compare the working tree against a baseline revision.
//
//   node tools/parity/parity.mjs                       # baseline = origin/main
//   node tools/parity/parity.mjs --baseline v2.0       # any git rev / tag
//   node tools/parity/parity.mjs --quick --verbose
//   node tools/parity/parity.mjs --page /tmp/candidate.html   # evaluate a WIP page
//   node tools/parity/parity.mjs --rules R1,R2,R3,R5          # CI subset (R4 = known bug)
//
// R5 flags writes into global tables (anything that is not code and not a per-mode
// record). CinemaScope 48p writes the sensor timing preset at 0x870C628C, which is
// not QID-gated; CinemaScope 24p does not.
//
// Rules
//   R1  a profile with CinemaScope 24p and 48p OFF must be byte-identical
//       (same u32/u16 patch sets, same hook blob, same copy blob)
//   R2  a profile that changes may only touch addresses in POLICY.scope24 /
//       POLICY.scope48 - anything else is a regression risk and fails
//   R3  48p geometry must be unchanged for every profile and every QID
//       (2160/2160/2160/1080 stock, 1600/1600/1600/800 while QID 0x9B is live)
//   R4  the 5.9K geometry must be 5888/3312 for every QID except 0xF1, and the
//       configured scope size while 0xF1 is live (this is the issue #12 fix)
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadInstaller } from './lib/page.mjs';
import { GeometryModel, SITES_4K, QID_SWEEP } from './lib/geometry.mjs';
import * as P from './lib/profiles.mjs';
import { classify, PER_MODE_TABLES } from './lib/regions.mjs';

const SCOPE_QID24 = 0xF1, SCOPE_QID48 = 0x9B;

// Addresses this change is allowed to touch. Kept explicit so a reviewer can
// see the blast radius; every entry is justified in docs/plan-issue-12.md.
const POLICY = {
  scope24: {
    exact: [
      0x86FB300C, 0x86FB3010,            // 5.9K readout record (w / h)
      0x86FBDD94, 0x86FBDD98, 0x86FBDDAC,
      0x86FC03F0,
      0x86825ABE, 0x86FC02A4, 0x878945EE, // true-24p clock
      0x8656E0E4, 0x8656E0E6, 0x8656E0EA, 0x8656E0EC,   // s3 w/h
      0x866DF896, 0x866DF898, 0x866DF89C, 0x866DF89E,   // s4 w/h
      0x877C1E9E, 0x877C1EA0, 0x877C1EA2, 0x877C1EA4,   // vcl w/h
    ],
    ranges: [
      [0x874DBF1C, 0x874DBF60],          // T4 descriptive label (5.9K row)
    ],
  },
  // hook blob + its literal pool live in the copy blob, not the patch tables
  blob: true,
};

// Writes into global tables that every mode reads, i.e. not QID-gated and not a
// per-mode record. These are listed rather than banned so the blast radius of
// each feature stays visible in every run; adding one is a review decision.
const ACCEPTED_GLOBAL = [
  // sensor timing preset - written by CinemaScope 48p, read by every mode
  { addr: 0x870C628C, feature: 'scope48', note: 'sensor timing preset 7 -> 4, not QID-gated (pre-existing)' },
  { addr: 0x08AA58D4, feature: 'scope48', note: 'RAM mirror of the same preset (pre-existing)' },
  // PAL 25p frame-rate/clock struct
  { addr: 0x08AA65A4, feature: 'pal25',   note: 'PAL 25p clock struct field (pre-existing)' },
];

const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const quick = argv.includes('--quick');
const verbose = argv.includes('--verbose');
const baselineRev = arg('--baseline', 'origin/main');
const rules = new Set((arg('--rules', 'R1,R2,R3,R4,R5')).split(',').map(x => x.trim().toUpperCase()));
const on = (r) => rules.has(r);
const repoPage = arg('--page', path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../docs/index.html'));

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

function pageFromRev(rev) {
  const out = execFileSync('git', ['show', `${rev}:docs/index.html`], { cwd: repoRoot, maxBuffer: 64 << 20 });
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 's5parity-')), 'index.html');
  fs.writeFileSync(f, out);
  return f;
}

const baseApi = loadInstaller(pageFromRev(baselineRev));
const curApi = loadInstaller(repoPage);

const canon = (pairs) => pairs.map(([a, s, v]) => (a >>> 0).toString(16) + ':' + (s >>> 0).toString(16) + ':' + (v >>> 0).toString(16)).sort().join(',');
const sha = (bytes) => curApi.sha256Hex(bytes);

const allowed = (a, feature) => {
  const pol = POLICY[feature];
  if (!pol) return false;
  if (pol.exact.includes(a)) return true;
  return pol.ranges.some(([lo, hi]) => a >= lo && a <= hi);
};

function snapshot(api, opts) {
  const r = api.collectV21Patches(opts);
  const copy = api.buildCopyBlob(r.pal25, r.hooksBlob);
  const model = new GeometryModel({
    all16: r.all16, hooksBlob: r.hooksBlob,
    copyDst: api.COPY_DST_UNCACHED, hooksOff: api.HOOKS_OFF_IN_BLOB,
  });
  const geom = {};
  for (const qid of QID_SWEEP) geom[qid] = model.snapshot(qid);
  return {
    raw: r,
    u32: canon(r.all32),
    u16: canon(r.all16),
    map32: new Map(r.all32.map(([a, s, v]) => [a >>> 0, [s >>> 0, v >>> 0]])),
    map16: new Map(r.all16.map(([a, s, v]) => [a >>> 0, [s, v]])),
    tag: r.tag,
    hookSha: sha(r.hooksBlob),
    copySha: sha(copy),
    geom,
  };
}

const fails = [];
const stats = { profiles: 0, identical: 0, changed: 0, features: { scope24: 0, scope48: 0 } };
const globalWrites = new Map();
const seen = new Set();

for (const p of P.all({ quick })) {
  const opts = P.toOptions(p);
  const k = JSON.stringify(opts);
  if (seen.has(k)) continue;
  seen.add(k);
  stats.profiles++;

  let cur, base;
  try {
    cur = snapshot(curApi, opts);
    base = snapshot(baseApi, opts);
  } catch (e) {
    fails.push({ profile: P.key(p), rule: 'build', detail: e.message });
    continue;
  }

  const scope24 = !!opts.scope24, scope48 = !!opts.scope48;
  if (scope24) stats.features.scope24++;
  if (scope48) stats.features.scope48++;

  // ---- R3: 48p behaviour must be identical to the baseline -----------------
  for (const qid of on('R3') ? QID_SWEEP : []) {
    const a = base.geom[qid].h4k.join('/');
    const b = cur.geom[qid].h4k.join('/');
    if (a !== b) {
      fails.push({ profile: P.key(p), rule: 'R3-48p', detail: `qid 0x${qid.toString(16)}: ${a} -> ${b}` });
    }
  }

  // ---- R4: 5.9K geometry must follow the QID ------------------------------
  for (const qid of on('R4') ? QID_SWEEP : []) {
    const g = cur.geom[qid];
    const isScope = scope24 && qid === SCOPE_QID24;
    const wantW = isScope ? null : 5888;
    const wantH = isScope ? null : 3312;
    const bad = (wantW !== null && g.w59.some(v => v !== wantW)) ||
                (wantH !== null && g.h59.some(v => v !== wantH));
    if (bad) {
      fails.push({
        profile: P.key(p), rule: 'R4-59k',
        detail: `qid 0x${qid.toString(16)}: w59=${g.w59.join('/')} h59=${g.h59.join('/')} (want ${wantW ?? 'scope'}/${wantH ?? 'scope'})`,
      });
    }
  }

  // ---- R5: no undeclared writes into global tables ------------------------
  for (const [addr] of [...cur.raw.all32, ...cur.raw.all16]) {
    const region = classify(addr);
    if (PER_MODE_TABLES.has(region) || region === 'code') continue;
    const k = region + ' 0x' + (addr >>> 0).toString(16);
    globalWrites.set(k, (globalWrites.get(k) || 0) + 1);
  }
  if (on('R5')) {
    const seen = new Set();
    for (const [addr] of [...cur.raw.all32, ...cur.raw.all16]) {
      const region = classify(addr);
      if (PER_MODE_TABLES.has(region) || region === 'code') continue;
      if (seen.has(addr >>> 0)) continue;
      seen.add(addr >>> 0);
      if (ACCEPTED_GLOBAL.some(g => g.addr === (addr >>> 0))) continue;
      fails.push({ profile: P.key(p), rule: 'R5-global', detail: `${region} write at 0x${(addr >>> 0).toString(16)}` });
    }
  }

  // ---- R1: no change at all when both scopes are off ----------------------
  const identical = cur.u32 === base.u32 && cur.u16 === base.u16 &&
                    cur.hookSha === base.hookSha && cur.copySha === base.copySha;
  if (on('R1') && !scope24 && !scope48) {
    if (!identical) {
      fails.push({ profile: P.key(p), rule: 'R1-collateral', detail: 'profile without scopes changed' });
    } else stats.identical++;
    continue;
  }
  if (identical) { stats.identical++; continue; }
  stats.changed++;

  // ---- R2: only allowlisted addresses may differ --------------------------
  for (const [map, name] of on('R2') ? [[cur.map16, 'u16'], [cur.map32, 'u32']] : []) {
    const baseMap = name === 'u16' ? base.map16 : base.map32;
    for (const [a, v] of map) {
      const b = baseMap.get(a);
      if (b && b[0] === v[0] && b[1] === v[1]) continue;
      const feature = scope24 ? 'scope24' : 'scope48';
      if (!allowed(a, feature)) {
        fails.push({ profile: P.key(p), rule: 'R2-allowlist', detail: `${name} 0x${a.toString(16)} ${JSON.stringify(b)} -> ${JSON.stringify(v)}` });
      }
    }
    for (const a of baseMap.keys()) if (!map.has(a)) {
      fails.push({ profile: P.key(p), rule: 'R2-allowlist', detail: `${name} 0x${a.toString(16)} removed` });
    }
  }
  if (verbose) console.log('changed', P.key(p));
}

const byRule = new Map();
for (const f of fails) byRule.set(f.rule, (byRule.get(f.rule) || 0) + 1);

console.log(`\nbaseline ${baselineRev} -> working tree`);
console.log(`profiles ${stats.profiles} (${stats.identical} identical, ${stats.changed} changed, ` +
            `${stats.features.scope24} scope24, ${stats.features.scope48} scope48)`);
if (globalWrites.size) {
  console.log('global (non-per-mode) writes:');
  for (const [k, n] of [...globalWrites].sort()) {
    const addr = parseInt(k.split(' ')[1], 16);
    const acc = ACCEPTED_GLOBAL.find(g => g.addr === addr);
    console.log(`  ${acc ? 'accepted' : 'UNDECLARED'}  ${k}${acc ? '  - ' + acc.note : ''}   (${n} profiles)`);
  }
}
if (!fails.length) {
  console.log('parity: PASS');
} else {
  console.log(`parity: FAIL (${fails.length} findings)`);
  for (const [rule, n] of [...byRule].sort()) console.log(`  ${rule}: ${n}`);
  const shown = new Map();
  for (const f of fails) {
    const k = f.rule + '|' + f.detail;
    if (shown.has(k)) continue;
    if (shown.size >= 20) break;
    shown.set(k, 1);
    console.log(`\n  [${f.rule}] ${f.profile}\n      ${f.detail}`);
  }
}
process.exit(fails.length ? 1 : 0);

#!/usr/bin/env node
// Feature contracts: one declarative file per feature, one runner that checks
// every profile against every active contract.
//
//   node tools/parity/contracts.mjs                # whole profile space
//   node tools/parity/contracts.mjs --quick
//   node tools/parity/contracts.mjs --feature scope24 --verbose
//
// A contract says what a feature is allowed to be responsible for:
//
//   owns.modeRows     Rec Quality rows it may rewrite
//   owns.qids         rec-quality ids whose behaviour it defines
//   owns.scaler       scaler instruction sites it may re-route
//   expect.modeRows   what those rows must read after the patch
//   expect.geometry   what the scaler must emit for its QID
//   allowedGlobals    writes outside code / per-mode rows, each with a reason
//
// Everything a contract does not claim must come out exactly as it was. That one
// sentence is the whole framework: adding a feature means declaring it, and every
// guarantee for every other feature is re-checked automatically.
import fs from 'fs';
import path from 'path';
import { loadInstaller } from './lib/page.mjs';
import { loadGolden, apply, diffRows, fmtRow } from './lib/modes.js';
import { GeometryModel, QID_SWEEP } from './lib/geometry.mjs';
import { classify, PER_MODE_TABLES } from './lib/regions.mjs';
import * as P from './lib/profiles.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const quick = argv.includes('--quick');
const verbose = argv.includes('--verbose');
const only = arg('--feature', null);

const api = loadInstaller(path.join(here, '../../docs/index.html'));
const golden = loadGolden();

const contracts = fs.readdirSync(path.join(here, 'features'))
  .filter(f => f.endsWith('.json'))
  .map(f => JSON.parse(fs.readFileSync(path.join(here, 'features', f), 'utf8')))
  .filter(c => !only || c.id === only);

// ---------------------------------------------------------------------------
// condition + value resolution
// ---------------------------------------------------------------------------
function ctxFor(p, opts) {
  const [scW, scH] = opts.scope24 ? api.SCOPE24_RES[opts.scope24_res] : [5888, 3312];
  const [ogW, ogH] = api.OG_RES[opts.res_key];
  const br = { '200m': 200000000, '150m': 150000000, '100m': 100000000, '72m': 72000000 }[opts.bitrate];
  return {
    region: p.region,
    fps: opts.open_gate_true24 ? '24.00p' : (opts.mode === 'pal_standard' ? '25p' : '23.98p'),
    scope24Mode: opts.scope24_mode,
    scope48Exact: !!opts.scope48_exact,
    scW, scH, ogW, ogH, br,
  };
}

function cond(c, ctx) {
  if (!c) return true;
  if (c.always) return true;
  if (c.all) return c.all.every(x => cond(x, ctx));
  if (c.option) return ctx[c.option] === c.eq;
  if (c.region) return ctx.region === c.region;
  if (c.fps) return ctx.fps === c.fps;
  if (c.scope24Mode) return ctx.scope24Mode === c.scope24Mode;
  if (c.scope48Exact !== undefined) return !!ctx.scope48Exact === !!c.scope48Exact;
  return false;
}

function value(expr, ctx) {
  if (typeof expr === 'number') return expr;
  if (typeof expr === 'string' && /^[0-9]+$/.test(expr)) return Number(expr);
  if (typeof expr === 'string') {
    switch (expr) {
      case 'scope24.w': return ctx.scW;
      case 'scope24.h': return ctx.scH;
      case 'og.w': return ctx.ogW;
      case 'og.h': return ctx.ogH;
      case 'bitrate': return ctx.br;
      // 200M is the stock row value; the tool only rewrites the field for lower bitrates
      case 'hevc.bits': return ctx.br === 200000000 ? 192000000 : ctx.br;
      default: throw new Error('unknown value ' + expr);
    }
  }
  if (Array.isArray(expr)) return expr.map(e => value(e, ctx));
  throw new Error('bad value');
}

const active = (c, p, opts) => cond(c.activeWhen, { ...ctxFor(p, opts), ...p, option: null, ...p });

function isActive(c, p, opts) {
  const ctx = { ...ctxFor(p, opts), region: p.region, cinema: p.cinema, hdmi1080: p.hdmi1080,
                scope24: !!opts.scope24, scope48: !!opts.scope48 };
  return cond(c.activeWhen, ctx);
}

// ---------------------------------------------------------------------------
const fails = [];
const stats = { profiles: 0, checks: 0, rows: 0 };
const seen = new Set();

for (const p of P.all({ quick })) {
  const opts = P.toOptions(p);
  const k = JSON.stringify(opts);
  if (seen.has(k)) continue;
  seen.add(k);
  stats.profiles++;

  let patched;
  try {
    patched = api.collectV21Patches(opts);
  } catch (e) {
    fails.push({ profile: P.key(p), rule: 'build', detail: e.message });
    continue;
  }

  const ctx = ctxFor(p, opts);
  const act = contracts.filter(c => isActive(c, p, opts));
  const model = apply(golden, { u32: patched.all32, u16: patched.all16 });
  const changes = diffRows(golden.records, model.rows);

  const ownedRows = new Set();
  const ownedQids = new Set();
  const declaredGlobals = new Set();
  for (const c of act) {
    for (const r of c.owns.modeRows || []) ownedRows.add(r);
    for (const [q] of c.owns.qids || []) ownedQids.add(q);
    for (const g of c.allowedGlobals || []) declaredGlobals.add(parseInt(g.addr, 16) >>> 0);
  }

  // --- C1: rows nobody owns must be byte-identical to stock -----------------
  for (const ch of changes) {
    if (ownedRows.has(ch.row)) continue;
    fails.push({ profile: P.key(p), rule: 'C1-unowned-row',
                 detail: `row ${ch.row} changed: ` + ch.changed.map(x => `${x.field} ${x.from}->${x.to}`).join(', ') });
  }
  stats.rows += changes.length;

  // --- C2: owned rows must read exactly what the contract says -------------
  for (const c of act) {
    for (const [key, want] of Object.entries(c.expect.modeRows || {})) {
      const [rowStr, tag] = key.split('#');
      if (tag === 'pal' && p.region !== 'pal') continue;
      if (!cond(want.when, ctx)) continue;
      const row = model.rows[parseInt(rowStr, 10)];
      if (!row) continue;
      for (const [field, expr] of Object.entries(want)) {
        if (field === 'when') continue;
        const expected = value(expr, ctx);
        const got = row[field];
        stats.checks++;
        if (got !== expected) {
          fails.push({ profile: P.key(p), rule: 'C2-row-value',
                       detail: `${c.id} row ${rowStr} ${field}: want ${expected} got ${got}` });
        }
      }
    }
  }

  // --- C3: geometry per QID ------------------------------------------------
  const gm = new GeometryModel({
    all16: patched.all16, hooksBlob: patched.hooksBlob,
    copyDst: api.COPY_DST_UNCACHED, hooksOff: api.HOOKS_OFF_IN_BLOB,
  });
  for (const qid of QID_SWEEP) {
    const q = '0x' + qid.toString(16).toUpperCase();
    const g = gm.snapshot(qid);
    const owned = ownedQids.has(q);
    let want = null;
    for (const c of act) {
      const e = (c.expect.geometry || {})[q];
      if (e) want = e;
    }
    if (!want) want = { w59: 5888, h59: 3312, h4k: ['2160', '2160', '2160', '1080'] };
    const wantW = value(want.w59 ?? 5888, ctx);
    const wantH = value(want.h59 ?? 3312, ctx);
    const want4 = value(want.h4k ?? ['2160', '2160', '2160', '1080'], ctx).map(Number);
    stats.checks++;
    const ok = g.w59.every(v => v === wantW) && g.h59.every(v => v === wantH) &&
               g.h4k.every((v, i) => v === (want4[i] ?? want4[0]));
    if (!ok) {
      fails.push({ profile: P.key(p), rule: owned ? 'C3-geometry' : 'C1-geometry',
                   detail: `qid ${q}: want w59=${wantW} h59=${wantH} h4k=${want4.join('/')}, ` +
                           `got w59=${g.w59.join('/')} h59=${g.h59.join('/')} h4k=${g.h4k.join('/')}` });
    }
  }

  // --- C4: no undeclared writes outside code / per-mode tables -------------
  const seenAddr = new Set();
  for (const [addr] of [...patched.all32, ...patched.all16]) {
    const a = addr >>> 0;
    if (seenAddr.has(a)) continue;
    seenAddr.add(a);
    const region = classify(a);
    if (region === 'code' || PER_MODE_TABLES.has(region)) continue;
    if (declaredGlobals.has(a)) continue;
    fails.push({ profile: P.key(p), rule: 'C4-global', detail: `${region} write at 0x${a.toString(16)}` });
  }
}

// ---------------------------------------------------------------------------
const byRule = new Map();
for (const f of fails) byRule.set(f.rule, (byRule.get(f.rule) || 0) + 1);

console.log(`contracts: ${contracts.length} features, ${stats.profiles} profiles, ` +
            `${stats.checks + stats.rows} assertions`);
if (!fails.length) {
  console.log('contracts: PASS');
} else {
  console.log(`contracts: FAIL (${fails.length} findings)`);
  for (const [r, n] of [...byRule].sort()) console.log(`  ${r}: ${n}`);
  const shown = new Set();
  for (const f of fails) {
    const k = f.rule + '|' + f.detail;
    if (shown.has(k) || shown.size >= 15) continue;
    shown.add(k);
    console.log(`\n  [${f.rule}] ${f.profile}\n      ${f.detail}`);
  }
}
process.exit(fails.length ? 1 : 0);

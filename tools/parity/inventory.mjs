#!/usr/bin/env node
// Golden inventory: freeze every profile's semantic outcome, and fail when it moves.
//
//   node tools/parity/inventory.mjs            # compare against the golden file
//   node tools/parity/inventory.mjs --update   # regenerate after an intended change
//
// The golden records two things per profile, both decoded rather than byte-diffed:
//   delta     which Rec Quality rows change and to what (from golden/mode-table.json)
//   geometry  what each scaler site emits for each QID of interest
//
// Reviewing a change means reading a small diff of this file: either an outcome
// changed, or the set of profiles changed. Anything that moves without an
// accompanying `--update` in the same commit fails CI.
import fs from 'fs';
import path from 'path';
import { loadInstaller } from './lib/page.mjs';
import { loadGolden, apply, diffRows } from './lib/modes.js';
import { GeometryModel, QID_SWEEP } from './lib/geometry.mjs';
import * as P from './lib/profiles.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const argv = process.argv.slice(2);
const update = argv.includes('--update');
const quick = argv.includes('--quick');
const file = path.join(here, 'golden/inventory.json');

const api = loadInstaller(path.join(here, '../../docs/index.html'));
const stock = loadGolden();

function outcome(opts) {
  const patched = api.collectV21Patches(opts);
  const model = apply(stock, { u32: patched.all32, u16: patched.all16 });
  const delta = diffRows(stock.records, model.rows)
    .map(c => `[${c.row}] ` + c.changed.map(x => `${x.field}=${x.to}`).join(','))
    .sort();
  const gm = new GeometryModel({
    all16: patched.all16, hooksBlob: patched.hooksBlob,
    copyDst: api.COPY_DST_UNCACHED, hooksOff: api.HOOKS_OFF_IN_BLOB,
  });
  const geometry = {};
  for (const qid of QID_SWEEP) {
    const g = gm.snapshot(qid);
    geometry['0x' + qid.toString(16).toUpperCase()] =
      `${g.w59[0]}x${g.h59[0]}|${g.h4k.join('/')}`;
  }
  return { delta, geometry };
}

const outcomes = [];
const index = new Map();          // signature -> outcome index
const seenProfile = new Set();

function onlyOnce(p) {
  // profiles that collapse to identical options (PAL scope axes) share a key
  const k = P.key(p);
  if (seenProfile.has(k)) return false;
  seenProfile.add(k);
  return true;
}

let n = 0;
for (const p of P.all({ quick })) {
  const i = n++;
  const opts = P.toOptions(p);
  const sig = JSON.stringify(outcome(opts));
  if (!index.has(sig)) {
    index.set(sig, outcomes.length);
    outcomes.push({ ...JSON.parse(sig), example: P.key(p), rows: [] });
  }
  outcomes[index.get(sig)].rows.push(i);
}

// profile membership is stored as indices into the deterministic enumeration order
// (see lib/profiles.mjs); if that order changes, the golden is regenerated anyway.
const doc = {
  schema: 1,
  note: 'Semantic outcome per profile: Rec Quality row deltas + scaler geometry per QID. ' +
        'Regenerate with --update and review the diff; do not hand-edit.',
  stock: stock.source,
  outcomes,
};

if (update) {
  // one outcome per line: a 300 KB golden has to stay diffable
  const head = JSON.stringify({ schema: doc.schema, note: doc.note, stock: doc.stock });
  const body = doc.outcomes.map(o => JSON.stringify(o)).join(',\n');
  fs.writeFileSync(file, head.slice(0, -1) + ',"outcomes":[\n' + body + '\n]}\n');
  console.log(`inventory: wrote ${outcomes.length} distinct outcomes covering ` +
              `${outcomes.reduce((k, o) => k + o.rows.length, 0)} profiles`);
  process.exit(0);
}

if (!fs.existsSync(file)) {
  console.log('inventory: no golden file; run with --update once and commit it');
  process.exit(1);
}

const goldenDoc = JSON.parse(fs.readFileSync(file, 'utf8'));
const a = JSON.stringify(goldenDoc.outcomes);
const b = JSON.stringify(doc.outcomes);
if (a === b) {
  console.log(`inventory: PASS (${outcomes.length} distinct outcomes, stable)`);
  process.exit(0);
}

// explain the drift
const sig = o => JSON.stringify({ delta: o.delta, geometry: o.geometry, rows: o.rows });
const goldenBySig = new Map(goldenDoc.outcomes.map(o => [sig(o), o]));
const curBySig = new Map(doc.outcomes.map(o => [sig(o), o]));
const added = [...curBySig.keys()].filter(k => !goldenBySig.has(k));
const removed = [...goldenBySig.keys()].filter(k => !curBySig.has(k));

console.log(`inventory: FAIL (${added.length} new outcome(s), ${removed.length} gone)`);
for (const k of removed.slice(0, 5)) {
  const o = goldenBySig.get(k);
  console.log(`\n  was: ${o.rows.length} profile(s), e.g. ${o.example}`);
  console.log(`      delta   ${o.delta.join('; ') || '(none)'}`);
  console.log(`      geom    ${Object.entries(o.geometry).map(([q, v]) => q + '=' + v).join(' ')}`);
}
for (const k of added.slice(0, 5)) {
  const o = curBySig.get(k);
  console.log(`\n  now: ${o.rows.length} profile(s), e.g. ${o.example}`);
  console.log(`      delta   ${o.delta.join('; ') || '(none)'}`);
  console.log(`      geom    ${Object.entries(o.geometry).map(([q, v]) => q + '=' + v).join(' ')}`);
}
process.exit(1);

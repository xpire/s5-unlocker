#!/usr/bin/env node
// tools/change-sets.mjs — mechanically extract a patch change-set from an upstream git commit.
// The unit under test for the demand gate is a CHANGE-SET (what a PR/review would show), not a whole
// build: that is also how the historical bugs are replayable without loading old builder APIs.
// node stdlib only; read-only (spawns `git show`).  Usage:
//   node tools/change-sets.mjs <rev> [rev2 ...]            # print JSON to stdout
//   node tools/change-sets.mjs --out sets.json <rev> ...   # write JSON
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
// The repo under test defaults to the repository this script lives in (so the tool works from a clone of
// this project, not only from an external research workspace). Override with --repo <path>.
let REPO = path.resolve(import.meta.dirname, '..');
export const repoDir = () => REPO;
export function setRepo(p) { REPO = path.resolve(p); }
const PATH_ = 'docs/index.html';
const git = (a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });

// Syntax-agnostic extraction: locate an address literal (0x8xxxxxxx / 0x06xxxxxx) and take the numeric
// literals that follow it on the same line (hex OR decimal, 2..5 elements, hooks keep patch=null).
// Versions differ (v2.3 uses decimal triples, v1.6 used hex arrays/objects); a tolerant positional reader
// beats a per-version grammar, and `raw` is kept so every finding can be audited by hand.
const NUM = /(?:0x[0-9A-Fa-f]{2,8}|\d{1,10})/g;
// Addresses appear in three syntaxes across versions: hex uncached (0x86FBDDAC), hex cached
// (0x06FBD830), and DECIMAL uncached (2264653228 — v2.3's PB2 tables). Accept all three.
const ADDR = /\b(?:0x(8[0-9A-Fa-f]{7})|0x(06[0-9A-Fa-f]{6})|(2[1-3]\d{8}))\b/g;
function tuples(line) {
  const out = [];
  for (const m of line.matchAll(ADDR)) {
    const hex = m[1] || (m[2] ? (parseInt(m[2], 16) + 0x80000000).toString(16) : (+m[3]).toString(16));
    const rest = line.slice(m.index + m[0].length, m.index + m[0].length + 90);
    const nums = [...rest.matchAll(NUM)].map(x => (x[0][1] === 'x' || x[0][1] === 'X') ? parseInt(x[0], 16) : +x[0])
      .filter(v => v !== 0 || true).slice(0, 3);
    if (!nums.length) continue;
    // heuristics: 1 num = blob/addr-only hook; 2 = [stock, patch] or [off, patch]; 3 = [off?, stock, patch]
    let stock = null, patch = null;
    if (nums.length === 1) patch = nums[0];
    else if (nums.length === 2) { stock = nums[0]; patch = nums[1]; }
    else if (nums.length >= 3) {
      const [a2, a3, a4] = nums;
      if (a2 < 0x1000 && a3 >= 0x100 && a4 >= 0x100) { stock = a3; patch = a4; }   // [addr, off, stock, patch]
      else { stock = a3 === undefined ? a2 : a2; patch = a3; }                      // [addr, stock, patch]
    }
    out.push({ addr: '0x' + hex.toLowerCase(), stock, patch, form: 'positional', raw: line.trim().slice(0, 110) });
  }
  return out;
}
const QID = /0x[0-9A-Fa-f]{4}/g;
const RASTER = /\b(\d{3,4})\s*[x\u00d7]\s*(\d{3,4})\b/g;
const RATE = /\b(1[0-9]{2}(?:\.\d{1,2})?p|2[0-9]{2}(?:\.\d{1,2})?p|[2-9]\d(?:\.\d{1,2})?p|11988|10000|12500|14985|17982|23977|47952|0x2E[DdEe][0-9A-Fa-f]{2}|4795|5000|5994|2398|2400|2500|2997)\b/g;

function setOf(rev) { // multiset of tuples present in the file at rev (for diff-agnostic counting)
  const s = git(['show', `${rev}:${PATH_}`]);
  const c = new Map();
  s.split('\n').forEach((l, i) => tuples(l).forEach(t => {
    const k = `${t.addr}:${t.stock}:${t.patch}`;
    if (!c.has(k)) c.set(k, { ...t, n: 0, lines: [] });
    const e = c.get(k); e.n++; if (e.lines.length < 3) e.lines.push(i + 1);
  }));
  return c;
}
function changeSet(rev) {
  const parent = git(['rev-parse', `${rev}^`]).trim();
  const before = setOf(parent), after = setOf(rev);
  const adds = [], dels = [];
  for (const [k, v] of after) { const b = before.get(k); if (!b || v.n > b.n) adds.push({ ...v, n: v.n - (b ? b.n : 0) }); }
  for (const [k, v] of before) { const a = after.get(k); if (!a || v.n > a.n) dels.push({ ...v, n: v.n - (a ? a.n : 0) }); }
  const d = git(['show', `${rev}`, '--', PATH_]).split('\n');
  const addedText = [];
  const codeOnly = [], rate = [], raster = [], qids = new Set();
  for (const l of d) {
    if (/^[+-][+-][+-]/.test(l) || (!l.startsWith('+') && !l.startsWith('-'))) continue;
    const body = l.slice(1).trim();
    if (!body) continue;
    if (l.startsWith('+') && body) addedText.push(body);
    if (tuples(body).length) continue;                        // already counted as add/del
    if (RASTER.test(body)) { RASTER.lastIndex = 0; raster.push(body.slice(0, 120)); }
    if (RATE.test(body)) { RATE.lastIndex = 0; rate.push(body.slice(0, 120)); }
    for (const m of body.matchAll(QID)) qids.add(m[0].toLowerCase());
    if (/[A-Za-z_$][\w$]*\s*[=([]|\.filter\(|\bopts?\.|options\./.test(body)) codeOnly.push(body.slice(0, 160));
  }
  return {
    rev, parent, subject: git(['show', '-s', '--format=%s', rev]),
    adds, dels, codeOnly: codeOnly.slice(0, 40), rateMentions: rate.slice(0, 20), rasterMentions: raster.slice(0, 10),
    qidLiterals: [...qids].sort(), addedText,
  };
}
export { changeSet, setOf };
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^\.?\//, ''))) {
  let args = process.argv.slice(2), out = null;
  if (args[0] === '--out') { out = args[1]; args = args.slice(2); }
  const sets = args.map(changeSet);
  const j = JSON.stringify({ sets }, null, 1);
  if (out) fs.writeFileSync(out, j); else console.log(j);
}

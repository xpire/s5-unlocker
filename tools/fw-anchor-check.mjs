#!/usr/bin/env node
// tools/fw-anchor-check.mjs — verify the build's SIG_CHECKS anchors against a firmware RAM dump.
//
// Semantics are taken from the build itself (docs/index.html, `async function verifySignatures()`):
//     const v = await readHalf(addr); if (!allowed.includes(v)) { throw ... }
// i.e. each anchor reads ONE halfword at `addr` and `allowed` is a SET of acceptable values — it is NOT a
// positional sequence. (A previous pass searched these lists as consecutive halfwords and drew the wrong
// conclusion; see docs/TOOLS.md, "corrections".)
//
// Usage: node tools/fw-anchor-check.mjs [--html docs/index.html] --dump <program_0x86280000.bin>
//        [--sha 7ae16508...21e4] [--size 30932992] [--base 0x86280000]
// Exit: 0 = every anchor present-and-matching, or every anchor SKIPPED because no dump was given;
//       1 = at least one anchor mismatch; 2 = usage/parse error.
// Without --dump it reports SKIPPED and returns 0, so CI can run it but never claims a firmware PASS.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const html = arg('--html', path.resolve(import.meta.dirname, '../docs/index.html'));
const dump = arg('--dump', null);
const SHA = arg('--sha', '7ae165083396d4c9213f7a1c019ac56823d0ed4196fa14b8eb25e553a45a21e4');
const SIZE = +arg('--size', '30932992');
const BASE = BigInt(arg('--base', '0x86280000'));

const src = fs.readFileSync(html, 'utf8');
const start = src.indexOf('const SIG_CHECKS');
if (start < 0) { console.error('FAIL: no SIG_CHECKS table in ' + html); process.exit(2); }
const sec = src.slice(start, src.indexOf('\n  ];', start));
const anchors = [...sec.matchAll(/\[\s*(0x[0-9A-Fa-f]{8})\s*,\s*\[([^\]]*)\]\s*,\s*'([^']+)'\s*\]/g)]
  .map(m => ({ addr: parseInt(m[1], 16), allowed: m[2].split(',').map(s => parseInt(s.trim(), 0)).filter(v => !Number.isNaN(v)), name: m[3] }));
if (!anchors.length) { console.error('FAIL: SIG_CHECKS parsed to 0 anchors'); process.exit(2); }

if (!dump) {
  console.log(`SKIPPED: ${anchors.length} anchors — no firmware dump supplied (--dump). This is not a PASS.`);
  console.log('To run: fetch the FW 2.9 program-RAM dump (sha256 ' + SHA.slice(0, 16) + '…, ' + SIZE + ' B) and pass it.');
  process.exit(0);
}
const buf = fs.readFileSync(dump);
const sha = crypto.createHash('sha256').update(buf).digest('hex');
if (buf.length !== SIZE || sha !== SHA) {
  console.error(`FAIL: dump identity mismatch\n  size ${buf.length} (want ${SIZE})\n  sha  ${sha}\n  want ${SHA}`);
  process.exit(2);
}
console.log(`dump ok: ${buf.length} B sha256 ${sha.slice(0, 24)}…   anchors parsed from ${path.basename(html)}: ${anchors.length}`);
let pass = 0, fail = 0;
for (const a of anchors) {
  const off = BigInt(a.addr) - BASE;
  if (off < 0 || off + 2n > BigInt(buf.length)) { console.log(`  OOR    ${a.name.padEnd(14)} ${'0x' + a.addr.toString(16)} (outside dump)`); fail++; continue; }
  const v = buf.readUInt16LE(Number(off));
  const ok = a.allowed.includes(v);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${a.name.padEnd(14)} ${'0x' + a.addr.toString(16).toUpperCase()} = 0x${v.toString(16).toUpperCase().padStart(4, '0')}  ∈ {${a.allowed.map(x => '0x' + x.toString(16).toUpperCase()).join(', ')}}`);
}
console.log(`\nanchors: ${anchors.length}   pass: ${pass}   fail: ${fail}`);
process.exit(fail ? 1 : 0);

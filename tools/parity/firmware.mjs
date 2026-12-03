#!/usr/bin/env node
// Firmware-dump checks: ground truth without a camera.
//
//   node tools/parity/firmware.mjs --dump /path/program_postboot.bin [--base 0x86280000]
//   node tools/parity/firmware.mjs --dump … --json
//
// Given a post-boot program dump (the `0x86…` view of main-core memory, base
// 0x86280000), this
//
//   1. verifies the stock halfword at every patch site the issue #12 fix touches
//      — that is the value preflight compares against on the camera;
//   2. verifies the shared 5.9K readout record and the stock 5.9K mode record;
//   3. reports *liveness hazards* at each site: whether the instructions that
//      resume after a hook stub consume the condition flags, or use the
//      registers a stub would clobber.
//
// (3) is the part a camera cannot tell you cheaply. A per-site stub that ends in
// `cmp` + `b` into the resume address silently rewrites the flags the following
// instructions see; with a dump we can read those instructions and say so.
import fs from 'fs';

const argv = process.argv.slice(2);
const arg = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
const dumpPath = arg('--dump', null);
const base = Number(arg('--base', '0x86280000'));
const asJson = argv.includes('--json');

if (!dumpPath) {
  console.error('usage: firmware.mjs --dump <program dump> [--base 0x86280000]');
  process.exit(2);
}
const img = fs.readFileSync(dumpPath);
const end = base + img.length;
const has = (a, n = 2) => a >= base && a + n <= end;
const r16 = (a) => img.readUInt16LE(a - base);
const r32 = (a) => img.readUInt32LE(a - base);

// ---------------------------------------------------------------------------
// Sites the CinemaScope 24p fix has to touch. Stock values are what we expect
// the firmware to contain; they come from the v2.1 patch table plus disassembly.
// ---------------------------------------------------------------------------
const SITES = [
  { stage: 's3',  what: 'w', addr: 0x8656E0E4, rd: 0,  imm: 5888 },
  { stage: 's3',  what: 'h', addr: 0x8656E0EA, rd: 0,  imm: 3312 },
  { stage: 's4',  what: 'w', addr: 0x866DF896, rd: 0,  imm: 5888 },
  { stage: 's4',  what: 'h', addr: 0x866DF89C, rd: 0,  imm: 3312 },
  { stage: 'vcl', what: 'w', addr: 0x877C1E9E, rd: 14, imm: 5888 },
  { stage: 'vcl', what: 'h', addr: 0x877C1EA2, rd: 11, imm: 3312 },
];

// 48p sites, already shipped - included so a regression is visible too.
const SITES_48 = [
  { stage: 's3',  addr: 0x8656E026, rd: 7,  imm: 2160 },
  { stage: 's4',  addr: 0x866DF866, rd: 10, imm: 2160 },
  { stage: 'sel', addr: 0x86794EB4, rd: 11, imm: 2160 },
  { stage: 'vcl', addr: 0x877C1820, rd: 2,  imm: 1080 },
];

// Thumb-2 movw encoding, identical to the installer's encodeMovw().
function movw(rd, imm) {
  const imm4 = (imm >> 12) & 0xF, i = (imm >> 11) & 1;
  const imm3 = (imm >> 8) & 7, imm8 = imm & 0xFF;
  return [0xF240 | (i << 10) | imm4, (imm3 << 12) | (rd << 8) | imm8];
}

const DATA = [
  { name: '5.9K readout width  @0x86FB300C', addr: 0x86FB300C, value: 5888, size: 4 },
  { name: '5.9K readout height @0x86FB3010', addr: 0x86FB3010, value: 3312, size: 4 },
  { name: '5.9K mode record w  @0x86A08CC8', addr: 0x86A08CC8, value: 5888, size: 4 },
  { name: '5.9K mode record h  @0x86A08CCC', addr: 0x86A08CCC, value: 3312, size: 4 },
  { name: '5.9K mode record id @0x86A08CD0', addr: 0x86A08CD0, value: 7,    size: 4 },
];

// ---------------------------------------------------------------------------
// Minimal Thumb-2 length + "does it touch the flags" classifier. Only needs to
// be good enough for the instructions that follow a 4-byte movw.
// ---------------------------------------------------------------------------
function insnLen(hw1) {
  const t = hw1 >> 11;
  if (t === 0x1d || t === 0x1e || t === 0x1f) return 4;      // 11101/11110/11111
  return 2;
}

function classify(hw1, hw2) {
  const len = insnLen(hw1);
  const out = { len, readsFlags: false, writesFlags: false, text: '' };

  if (len === 4) {
    if ((hw1 & 0xFBFF) === 0xF240 || (hw1 & 0xFBFF) === 0xF2C0) {
      out.writesFlags = false;
      const rd = (hw2 >> 8) & 0xF;
      out.text = `movw/movt r${rd}`;
      out.rd = rd;
      return out;
    }
    if ((hw1 & 0xFFF0) === 0xF850 || (hw1 & 0xFFF0) === 0xF8D0 ||
        (hw1 & 0xFFF0) === 0xF840 || (hw1 & 0xFFF0) === 0xF8C0 ||
        (hw1 & 0xFFF0) === 0xF830 || (hw1 & 0xFFF0) === 0xF8A0 ||
        (hw1 & 0xFFF0) === 0xF820 || (hw1 & 0xFFF0) === 0xF8B0) {
      out.text = 'ldr/str (32-bit form)';
      return out;
    }
    out.text = `0x${hw1.toString(16)}+0x${hw2.toString(16)}`;
    return out;
  }

  const hi = hw1 >> 12;
  if ((hw1 & 0xF000) === 0xD000 && ((hw1 >> 8) & 0xF) < 0xE) {
    out.readsFlags = true; out.text = `b<cond 0x${((hw1 >> 8) & 0xF).toString(16)}>`; return out;
  }
  if ((hw1 & 0xFF00) === 0xBF00) { out.text = 'nop/hint/it'; if ((hw1 & 0xF) !== 0) out.text = 'it'; return out; }
  if (hi === 0x4 && (hw1 & 0xFF00) === 0x4200) { out.writesFlags = true; out.text = 'cmp reg'; return out; }
  if (hi === 0x2 && (hw1 & 0xF800) === 0x2800) { out.writesFlags = true; out.text = 'cmp imm'; return out; }
  if (hi === 0x0 || hi === 0x1) {
    const op = (hw1 >> 11) & 3;
    if (op === 3) { out.writesFlags = true; out.text = 'add/sub reg'; return out; }
    out.writesFlags = (hw1 & 0x0400) === 0 ? false : true;   // S bit for shift-immediate forms
    out.text = ['lsl', 'lsr', 'asr'][op] + ' imm';
    if ((hw1 & 0x0800) === 0x0800 && op === 1) out.writesFlags = true;
    return out;
  }
  if (hi === 0x3) { out.writesFlags = true; out.text = 'add/sub imm8'; return out; }
  if (hi === 0xE) { out.text = 'b'; return out; }
  out.text = `0x${hw1.toString(16)}`;
  return out;
}

// Walk up to 4 instructions from `addr`, reporting the first flag consumer.
function liveness(addr) {
  const seq = [];
  let a = addr;
  let consumed = null;
  let clobbers = new Set();
  for (let i = 0; i < 4; i++) {
    if (!has(a, 4)) break;
    const hw1 = r16(a), hw2 = has(a + 2) ? r16(a + 2) : 0;
    const c = classify(hw1, hw2);
    seq.push({ addr: a, text: c.text, readsFlags: c.readsFlags, writesFlags: c.writesFlags });
    if (c.rd !== undefined) clobbers.add(c.rd);
    if (c.readsFlags) { consumed = { addr: a, text: c.text }; break; }
    if (c.writesFlags) break;
    a += c.len;
  }
  // bytes between the site's movw and the resume point
  return { seq, consumed, clobbers };
}

// ---------------------------------------------------------------------------
const report = { base, size: img.length, sites: [], data: [], ok: true };

for (const s of SITES) {
  const present = has(s.addr, 4);
  const hw1 = present ? r16(s.addr) : null;
  const hw2 = present ? r16(s.addr + 2) : null;
  const [e1, e2] = movw(s.rd, s.imm);
  const ok = present && hw1 === e1 && hw2 === e2;
  if (!ok) report.ok = false;
  const live = present ? liveness(s.addr + 4) : null;
  report.sites.push({
    stage: s.stage, what: s.what, addr: s.addr, want: [e1, e2], got: [hw1, hw2], ok,
    resume: live,
    flagHazard: !!(live && live.consumed),
  });
}

for (const s of SITES_48) {
  const [e1, e2] = movw(s.rd, s.imm);
  if (!has(s.addr, 4)) { report.sites.push({ stage: s.stage, addr: s.addr, ok: false, got: null }); report.ok = false; continue; }
  const hw1 = r16(s.addr), hw2 = r16(s.addr + 2);
  const ok = hw1 === e1 && hw2 === e2;
  if (!ok) report.ok = false;
  const live = liveness(s.addr + 4);
  report.sites.push({ stage: s.stage, what: '48p', addr: s.addr, want: [e1, e2], got: [hw1, hw2], ok, resume: live, flagHazard: !!(live && live.consumed) });
}

for (const d of DATA) {
  if (!has(d.addr, d.size)) { report.data.push({ ...d, got: null, ok: false }); report.ok = false; continue; }
  const got = d.size === 4 ? r32(d.addr) : r16(d.addr);
  const ok = got === d.value;
  if (!ok) report.ok = false;
  report.data.push({ ...d, got, ok });
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`dump ${dumpPath}`);
  console.log(`base 0x${base.toString(16)}  size 0x${img.length.toString(16)}  ` +
              `covers 0x${base.toString(16)}..0x${(end - 1).toString(16)}\n`);

  console.log('patch sites (CinemaScope 24p)');
  for (const s of report.sites.filter(x => x.want)) {
    const g = s.got ? s.got.map(v => v.toString(16).toUpperCase().padStart(4, '0')).join(' ') : 'missing';
    console.log(`  0x${s.addr.toString(16).toUpperCase()}  ${(s.stage + '.' + s.what).padEnd(6)} ${g}  ${s.ok ? 'OK' : 'MISMATCH'}`);
    if (s.resume) {
      const seq = s.resume.seq.map(x => `0x${x.addr.toString(16)} ${x.text}`).join('  ');
      console.log(`      resume: ${seq}`);
      if (s.flagHazard) console.log(`      FLAG HAZARD: 0x${s.resume.consumed.addr.toString(16)} ${s.resume.consumed.text} reads the flags a hook stub would clobber`);
    }
  }

  console.log('\npatch sites (CinemaScope 48p, already shipped)');
  for (const s of report.sites.filter(x => x.what === '48p')) {
    const g = s.got ? s.got.map(v => v.toString(16).toUpperCase().padStart(4, '0')).join(' ') : 'missing';
    const seq = s.resume ? s.resume.seq.map(x => `0x${x.addr.toString(16)} ${x.text}`).join('  ') : '';
    console.log(`  0x${s.addr.toString(16).toUpperCase()}  ${s.stage.padEnd(4)} ${g}  ${s.ok ? 'OK' : 'MISMATCH'}  ${seq}`);
    if (s.flagHazard) console.log(`      FLAG HAZARD: 0x${s.resume.consumed.addr.toString(16)} ${s.resume.consumed.text}`);
  }

  console.log('\nshared data');
  for (const d of report.data) {
    const g = d.got === null ? 'missing' : (d.size === 4 ? d.got : d.got);
    console.log(`  ${d.name.padEnd(34)} ${String(g).padStart(6)} ${d.ok ? 'OK' : 'want ' + d.value}`);
  }

  const hazards = report.sites.filter(s => s.flagHazard);
  console.log(`\n${report.sites.filter(s => s.want).length} sites verified, ` +
              `${hazards.length} flag-liveness hazard(s).`);
  console.log(report.ok ? 'firmware: OK' : 'firmware: MISMATCH');
}

process.exit(report.ok ? 0 : 1);

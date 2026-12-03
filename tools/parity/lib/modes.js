// Dump-free model of the Rec Quality table.
//
// The stock rows come from tools/parity/golden/mode-table.json (decoded from a
// read-only RAM dump, with the dump hash recorded). Patch entries are applied to
// that model instead of to a 30 MB image, so the semantic checks run in CI with
// no dump present.
//
// Row layout (verified against the dump):
//   +0x00 u32 width   +0x04 u32 height   +0x08 u32 stream id
//   +0x28 u32 bitrate +0x2C u32 fps denom
// Patch bases are 0x20 before the row, e.g. DESC59K_2398_BASE + 0x20 == row 7,
// so `+0x18` / `+0x1C` in the bitrate table land in the *previous* row's tail -
// worth modelling, because that is a real cross-row write.
import fs from 'fs';
import path from 'path';

const here = path.dirname(new URL(import.meta.url).pathname);

export const FIELDS = [
  { off: 0x00, name: 'w' },
  { off: 0x04, name: 'h' },
  { off: 0x08, name: 'id' },
  { off: 0x28, name: 'bits' },
  { off: 0x2C, name: 'den' },
];

export function loadGolden() {
  const g = JSON.parse(fs.readFileSync(path.join(here, '../golden/mode-table.json'), 'utf8'));
  return g;
}

export function locate(g, addr) {
  const rel = (addr >>> 0) - g.table;
  const row = Math.floor(rel / g.stride);
  const off = rel - row * g.stride;
  return { row, off };
}

/** Apply patch entries to a copy of the golden rows.
 *  `patches` is {u32, u16}: u32 entries are applied as full 32-bit writes,
 *  u16 entries as single halfwords. */
export function apply(g, patches) {
  const rows = g.records.map(r => ({ ...r }));
  const touched = new Map();     // row -> Set(off)
  const unmodelled = [];         // {addr, row, off}
  const stream = [
    ...(patches.u32 || []).map(p => ({ p, width: 32 })),
    ...(patches.u16 || []).map(p => ({ p, width: 16 })),
  ];
  for (const { p, width } of stream) {
    const [addr, , val] = p;
    const { row, off } = locate(g, addr);
    if (row < 0 || row >= rows.length) continue;      // not in the table at all
    const field = FIELDS.find(f => off >= f.off && off < f.off + 4);
    if (!touched.has(row)) touched.set(row, new Set());
    touched.get(row).add(field ? field.off : off);
    if (!field) { unmodelled.push({ addr: addr >>> 0, row, off }); continue; }
    // a patch rewrites either the whole 32-bit field or one 16-bit halfword of it
    const shift = (off - field.off) * 8;
    if (width === 32 && off === field.off) { rows[row][field.name] = val >>> 0; continue; }
    const halfMask = (0xFFFF << shift) >>> 0;
    rows[row][field.name] = (((rows[row][field.name] & ~halfMask) | ((val & 0xFFFF) << shift)) >>> 0);
  }
  return { rows, touched, unmodelled };
}

export function diffRows(a, b) {
  const out = [];
  for (let i = 0; i < a.length; i++) {
    const changed = [];
    for (const f of FIELDS) if (a[i][f.name] !== b[i][f.name]) {
      changed.push({ field: f.name, from: a[i][f.name], to: b[i][f.name] });
    }
    if (changed.length) out.push({ row: i, changed });
  }
  return out;
}

export function fmtRow(r) {
  const mbps = r.bits ? Math.round(r.bits / 1e6) + 'M' : '?';
  return `${String(r.w).padStart(4)}x${String(r.h).padStart(4)}  id=${r.id}  ${mbps}/den${r.den}`;
}

export function describe(changes) {
  return changes.map(c => `[${c.row}] ` + c.changed.map(x => `${x.field} ${x.from} -> ${x.to}`).join(', '));
}

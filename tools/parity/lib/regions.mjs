// Classifies a patch address so the parity gate can tell "code we intentionally
// re-route" from "global table we silently overwrite".
//
// Everything in the main-core program window that is not one of the known tables
// is treated as code. That is deliberate: the interesting failures are the ones
// where a patch lands in a global table (sensor timing presets, frame-rate
// records) that every mode reads, with no QID gate in front of it.
export const WINDOW = [0x86000000, 0x88000000];

export const TABLES = [
  { name: 'mode-table',          lo: 0x86A08000, hi: 0x86A13000 },  // rec-quality mode + tile records
  { name: 'readout-records',     lo: 0x86FB2000, hi: 0x86FC1000 },  // per-mode sensor readout + fps records
  { name: 't4-labels',           lo: 0x874D0000, hi: 0x874E0000 },  // UI descriptive strings
  { name: 'sensor-preset-table', lo: 0x870C6280, hi: 0x870C62A0 },  // small u32 preset indices
  { name: 'scratch',             lo: 0x870DD000, hi: 0x870DD700 },  // copy blob / loader scratch
  { name: 'free-ram',            lo: 0x870E0000, hi: 0x87100000 },  // uninitialised RAM probes found free
  { name: 'ram-mirror',          lo: 0x08A00000, hi: 0x08D00000 },  // runtime structs: QID, menus, copies of the tables above
];

export function classify(addr) {
  const a = addr >>> 0;
  for (const t of TABLES) if (a >= t.lo && a < t.hi) return t.name;
  if (a >= WINDOW[0] && a < WINDOW[1]) return 'code';
  return 'outside-window';
}

// Tables a mode patch is allowed to write, because they are per-mode records that
// the mode itself selects. Anything else has to be declared explicitly.
export const PER_MODE_TABLES = new Set(['mode-table', 'readout-records', 't4-labels', 'scratch']);

export function summarise(patches) {
  const out = new Map();
  for (const [addr] of patches) {
    const c = classify(addr);
    if (!out.has(c)) out.set(c, []);
    out.get(c).push(addr >>> 0);
  }
  return out;
}

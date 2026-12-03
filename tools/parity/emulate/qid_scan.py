#!/usr/bin/env python3
"""Find the code that reads the active Rec Quality id, and show how it branches per id.

    python3 tools/parity/emulate/qid_scan.py --dump ~/dumps/program_postboot_after_official_v29.bin
    python3 tools/parity/emulate/qid_scan.py --dump … --qids 0xF1,0x9B,0xED,0x0026

Why: ``cmp rX, #qid`` is a terrible way to find mode logic - the id arrives through an
accessor. In this firmware there is exactly **one** literal pool entry holding the
address of the active-QID word (``0x08CC553A``); every mode-dependent function goes
through the couple of ``ldr`` instructions that use it. Finding those two sites gives
the entry point of the QID-driven logic instead of guessing from disassembly.

For each enclosing function this runs it under unicorn with every callee stubbed to
return 0, once per QID, and records the sequence of basic blocks executed. Two ids that
take the same path are indistinguishable to the firmware at that level; two ids that
diverge give you the exact branch to look at.

Requires: pip install unicorn, and a program dump.
"""
import argparse
import struct
import sys

try:
    from unicorn import (Uc, UcError, UC_ARCH_ARM, UC_MODE_THUMB, UC_HOOK_CODE,
                         UC_HOOK_MEM_READ_UNMAPPED, UC_HOOK_MEM_WRITE_UNMAPPED,
                         UC_HOOK_MEM_FETCH_UNMAPPED, UC_PROT_ALL)
    from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_SP
except ImportError:
    sys.exit('this tool needs unicorn:  pip install unicorn')

QID_WORD = 0x08CC553A


def find_literals(img, base, value):
    pat = struct.pack('<I', value)
    out, i = [], img.find(pat)
    while i != -1:
        out.append(base + i)
        i = img.find(pat, i + 1)
    return out


def ldr_literal_sites(img, base, targets):
    """16-bit `ldr rX,[pc,#imm8*4]` whose literal is one of `targets`."""
    sites = []
    for off in range(0, len(img) - 2, 2):
        hw = struct.unpack_from('<H', img, off)[0]
        if (hw & 0xF800) != 0x4800:
            continue
        rt, imm8 = (hw >> 8) & 7, hw & 0xFF
        tgt = ((base + off + 4) & ~3) + imm8 * 4
        if tgt in targets:
            sites.append((base + off, tgt, rt))
    return sites


def function_bounds(img, base, addr):
    """Walk back to a push-with-lr prologue, forward to the first pop/bx."""
    start = None
    for off in range(addr - base, max(addr - base - 0x800, 0), -2):
        hw = struct.unpack_from('<H', img, off)[0]
        if hw == 0xE92D:
            w2 = struct.unpack_from('<H', img, off + 2)[0]
            if w2 & 0x4000:
                start = base + off
                break
        if (hw & 0xFF00) == 0xB500 and (hw & 0x0100):
            start = base + off
            break
    if start is None:
        return None, None
    end = start + 0x400
    for off in range(start - base, min(start - base + 0x400, len(img) - 2), 2):
        hw = struct.unpack_from('<H', img, off)[0]
        if hw == 0xBD00 or (hw & 0xFF00) == 0xBD00:      # pop {..., pc}
            end = base + off + 2
            break
        if hw == 0x4770:                                  # bx lr
            end = base + off + 2
            break
    return start, end


def calls_into(img, base, lo, hi):
    """Every BL/B.W whose target is inside [lo,hi) - i.e. call sites of the accessor."""
    hits = []
    for off in range(0, len(img) - 4, 2):
        hw1 = struct.unpack_from('<H', img, off)[0]
        if (hw1 & 0xF800) != 0xF000:
            continue
        hw2 = struct.unpack_from('<H', img, off + 2)[0]
        if (hw2 & 0xD000) not in (0xD000, 0x9000, 0xB000):
            continue
        sbit = (hw1 >> 10) & 1
        imm10, j1, j2, imm11 = hw1 & 0x3FF, (hw2 >> 13) & 1, (hw2 >> 11) & 1, hw2 & 0x7FF
        i1, i2 = 1 - (j1 ^ sbit), 1 - (j2 ^ sbit)
        imm = (sbit << 24) | (i1 << 23) | (i2 << 22) | (imm10 << 12) | (imm11 << 1)
        if sbit:
            imm -= 0x2000000
        tgt = (base + off + 4 + imm) & 0xFFFFFFFF
        if lo <= tgt < hi:
            hits.append((base + off, tgt))
    return hits


def run(img, base, start, end, qid, limit=4000):
    mu = Uc(UC_ARCH_ARM, UC_MODE_THUMB)
    mu.mem_map(0x08000000, 0x04000000)
    mu.mem_map(0x86000000, 0x02000000)
    mu.mem_write(base, img)
    mu.mem_write(QID_WORD, struct.pack('<H', qid))
    mu.reg_write(UC_ARM_REG_SP, 0x08100000)
    mu.reg_write(UC_ARM_REG_LR, 0x0BADF000)

    trace = []
    stop = [False]

    def on_code(mu, address, size, _):
        if len(trace) < limit:
            trace.append(address)
        if address < start or address >= end:
            # a call into something we are not modelling: pretend it returned 0
            mu.reg_write(UC_ARM_REG_R0, 0)
            mu.reg_write(UC_ARM_REG_PC, mu.reg_read(UC_ARM_REG_LR))
            if mu.reg_read(UC_ARM_REG_PC) == 0x0BADF000:
                stop[0] = True

    def on_unmapped(mu, access, address, size, value, _):
        # the vendor code touches structures we do not model; hand it scratch pages
        page = address & ~0xFFFF
        try:
            mu.mem_map(page, 0x10000, UC_PROT_ALL)
        except UcError:
            pass
        return True

    mu.hook_add(UC_HOOK_CODE, on_code)
    mu.hook_add(UC_HOOK_MEM_READ_UNMAPPED | UC_HOOK_MEM_WRITE_UNMAPPED, on_unmapped)
    try:
        mu.emu_start(start | 1, 0x0BADF000, count=limit)
    except UcError:
        pass
    return trace


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dump', required=True)
    ap.add_argument('--base', type=lambda s: int(s, 0), default=0x86280000)
    ap.add_argument('--qids', default='0xED,0xF1,0xF3,0xF4,0x9B,0x26,0x00')
    ap.add_argument('--limit', type=int, default=4000)
    ap.add_argument('--callers', action='store_true', help='list call sites of the accessor')
    ap.add_argument('--emit', metavar='FILE', help='write the discovery map as JSON')
    ap.add_argument('--check', metavar='FILE', help='compare against a saved map; exit 1 on drift')
    args = ap.parse_args()

    img = open(args.dump, 'rb').read()
    qids = [int(q, 0) for q in args.qids.split(',')]

    lits = find_literals(img, args.base, QID_WORD)
    print(f'active-QID word 0x{QID_WORD:08X}: {len(lits)} literal(s) ' +
          ' '.join(f'0x{l:08X}' for l in lits))
    sites = ldr_literal_sites(img, args.base, set(lits))
    print(f'readers: {len(sites)} ldr site(s) ' + ' '.join(f'0x{s[0]:08X}' for s in sites))
    if not sites:
        return 0

    funcs = {}
    for site, _lit, _rt in sites:
        start, end = function_bounds(img, args.base, site)
        if start:
            funcs.setdefault((start, end), []).append((site, _lit, _rt))

    import hashlib
    import json
    discovery = {
        'note': 'Where the firmware reads the active Rec Quality id. Regenerate with --emit.',
        'source': {'file': args.dump.rsplit('/', 1)[-1], 'base': args.base,
                   'sha256': hashlib.sha256(img).hexdigest()},
        'qidWord': QID_WORD,
        'literals': list(lits),
        'readers': [{'ldr': s0, 'literal': lit, 'function': f'{st:#x}..{en:#x}'}
                    for (st, en), ss in funcs.items() for s0, lit, _rt in ss],
        'callers': [],
    }
    if args.callers or args.emit:
        for (st, en) in funcs:
            for a, _t in calls_into(img, args.base, st, en):
                discovery['callers'].append({'call': f'0x{a:x}', 'into': f'0x{st:x}'})
        if args.callers:
            print(f'\n{len(discovery["callers"])} call site(s) into the accessor '
                  '(the mode-dependent decision points):')
            for c in discovery['callers']:
                print('   ' + c['call'])
    if args.emit:
        with open(args.emit, 'w') as f:
            json.dump(discovery, f, indent=2, sort_keys=True)
            f.write('\n')
        print(f'wrote {args.emit}')
    if args.check:
        with open(args.check) as f:
            saved = json.load(f)
        if saved.get('readers') != discovery['readers']:
            print('qid map: FAIL (reader set changed)')
            return 1
        print('qid map: PASS')

    for (start, end), sites_in in sorted(funcs.items()):
        print(f'\nfunction 0x{start:08X}..0x{end:08X}  (reads QID at ' +
              ' '.join(f'0x{s0:08X}' for s0, _l, _r in sites_in) + ')')
        traces = {q: run(img, args.base, start, end, q, args.limit) for q in qids}
        base_q = qids[0]
        groups = {}
        for q, tr in traces.items():
            groups.setdefault(tuple(tr), []).append(q)
        for tr, qs in groups.items():
            label = ' '.join(f'0x{q:02X}' for q in qs)
            print(f'   qid {label:30} {len(tr):4} blocks, first 0x{tr[0]:08X}, last 0x{tr[-1]:08X}')
        if len(groups) == 1:
            print('   -> every QID executes the same path')
        else:
            for q, tr in traces.items():
                if q == base_q:
                    continue
                for i, (a, b) in enumerate(zip(traces[base_q], tr)):
                    if a != b:
                        print(f'   qid 0x{q:02X} diverges from 0x{base_q:02X} at step {i}: '
                              f'0x{a:08X} vs 0x{b:08X}')
                        break

    return 0


if __name__ == '__main__':
    sys.exit(main())

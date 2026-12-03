#!/usr/bin/env python3
"""Run a small function from a firmware dump and see what a patch actually changes.

    python3 tools/parity/emulate/dispatch_probe.py --dump ~/dumps/program_postboot_after_official_v29.bin \
        --entry 0x868251EC --stop 0x868251F8 --reg r4 --patch 0x868251F6=0x249B

Why this exists: the v2.0 -> v2.1 "10-bit 120p" fix (#11) changed a byte in a
*mode-constant dispatcher*. Every static check we have would have passed on v2.0 —
right address, right stock byte, install succeeds — and the feature still did
nothing, because the patched `movw` sits on a branch that the S&Q path never
reaches. Proving "this patch changes what the function returns for this input"
needs execution.

Unicorn gives us that without a camera: map the dump, stub the callees we do not
care about, run the function, read the register.

Requires: pip install unicorn   (and a dump; see tools/parity/README.md)
"""
import argparse
import sys

try:
    from unicorn import Uc, UcError, UC_ARCH_ARM, UC_MODE_THUMB
    from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2, \
        UC_ARM_REG_R3, UC_ARM_REG_R4, UC_ARM_REG_R5, UC_ARM_REG_R6, UC_ARM_REG_R7, \
        UC_ARM_REG_R8, UC_ARM_REG_R9, UC_ARM_REG_R10, UC_ARM_REG_R11, UC_ARM_REG_R12, \
        UC_ARM_REG_SP, UC_ARM_REG_LR, UC_ARM_REG_PC
except ImportError:
    sys.exit('this tool needs unicorn:  pip install unicorn')

REGS = {
    'r0': UC_ARM_REG_R0, 'r1': UC_ARM_REG_R1, 'r2': UC_ARM_REG_R2, 'r3': UC_ARM_REG_R3,
    'r4': UC_ARM_REG_R4, 'r5': UC_ARM_REG_R5, 'r6': UC_ARM_REG_R6, 'r7': UC_ARM_REG_R7,
    'r8': UC_ARM_REG_R8, 'r9': UC_ARM_REG_R9, 'r10': UC_ARM_REG_R10, 'r11': UC_ARM_REG_R11,
    'r12': UC_ARM_REG_R12, 'sp': UC_ARM_REG_SP, 'lr': UC_ARM_REG_LR, 'pc': UC_ARM_REG_PC,
}


def parse_pairs(items):
    out = []
    for it in items or []:
        addr, val = it.split('=')
        out.append((int(addr, 0), int(val, 0)))
    return out


def parse_bytes(items):
    """--stub 0x866B26E6=01207047  (raw Thumb bytes for a callee)"""
    out = []
    for it in items or []:
        addr, hexbytes = it.split('=')
        out.append((int(addr, 0), bytes.fromhex(hexbytes)))
    return out


def run(args, patch=(), stubs=()):
    img = open(args.dump, 'rb').read()
    mu = Uc(UC_ARCH_ARM, UC_MODE_THUMB)
    # windows must be aligned to their size in unicorn/qemu
    mu.mem_map(0x08000000, 0x04000000)
    mu.mem_map(0x86000000, 0x02000000)
    mu.mem_write(args.base, img)
    mu.reg_write(UC_ARM_REG_SP, args.stack)
    mu.reg_write(UC_ARM_REG_LR, args.stop)
    for addr, val in args.setreg or []:
        name, v = val.split('=')
        mu.reg_write(REGS[name], int(v, 0))
    if args.qid is not None:
        mu.mem_write(0x08CC553A, bytes([args.qid & 0xFF, (args.qid >> 8) & 0xFF]))
    for addr, data in stubs:
        mu.mem_write(addr, data)
    for addr, hw in patch:
        mu.mem_write(addr, hw.to_bytes(2, 'little'))
    try:
        # unicorn needs bit 0 set to start in Thumb state; `until` must be exact
        mu.emu_start(args.entry | 1, args.stop, count=args.count)
    except UcError as e:
        return None, str(e)
    return mu, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dump', required=True)
    ap.add_argument('--base', type=lambda s: int(s, 0), default=0x86280000)
    ap.add_argument('--entry', type=lambda s: int(s, 0), required=True)
    ap.add_argument('--stop', type=lambda s: int(s, 0), required=True)
    ap.add_argument('--stack', type=lambda s: int(s, 0), default=0x08100000)
    ap.add_argument('--reg', action='append', default=[], help='register(s) to report, e.g. --reg r4')
    ap.add_argument('--patch', action='append', default=[], help='addr=halfword, applied to the image')
    ap.add_argument('--stub', action='append', default=[], help='addr=hexbytes for called functions')
    ap.add_argument('--set', dest='setreg', action='append', default=[], help='reg=value before entry')
    ap.add_argument('--qid', type=lambda s: int(s, 0), default=None,
                    help='write this rec-quality id to 0x08CC553A before entry')
    ap.add_argument('--expect', default=None,
                    help='assert the reported register, e.g. --expect r4=0x29B; exit 1 otherwise')
    ap.add_argument('--count', type=int, default=2000)
    ap.add_argument('--compare', action='store_true', help='run stock first, then with --patch/--stub')
    args = ap.parse_args()

    regs = [r.lower() for r in args.reg] or ['r0']
    patches = parse_pairs(args.patch)
    stubs = parse_bytes(args.stub)

    rows = [('stock', (), ())] if args.compare else [('patched', patches, stubs)]
    if args.compare:
        rows = [('stock', (), stubs), ('patched', patches, stubs)]

    last = None
    for label, p, s in rows:
        mu, err = run(args, p, s)
        if err:
            print(f'{label:8} error: {err}')
            continue
        last = mu
        vals = '  '.join(f'{r}={mu.reg_read(REGS[r]):#06x}' for r in regs)
        print(f'{label:8} {vals}')

    if args.expect:
        reg, want = args.expect.split('=')
        if last is None:
            sys.exit('expected a value but the run failed')
        got = last.reg_read(REGS[reg.lower()])
        ok = got == int(want, 0)
        print(f'expect   {reg.lower()} == {int(want,0):#06x} -> {"PASS" if ok else "FAIL"} (got {got:#06x})')
        sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()

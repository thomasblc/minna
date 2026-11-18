"""Copy a GGUF file without the tensors whose name starts with a prefix (standard library only).

Used to drop the UNet from sdxs-f16.gguf: on the phone the UNet runs from the Core ML file, so its
600 MB of GGUF weights are never read but still downloaded and stored.

    python3 -I gguf-drop.py in.gguf out.gguf --drop unet.up_blocks.,unet.down_blocks.,unet.mid_block. [--list]
"""
import struct
import sys

# GGUF value types -> struct format (fixed size) ; 8 = string, 9 = array
FMT = {0: 'B', 1: 'b', 2: 'H', 3: 'h', 4: 'I', 5: 'i', 6: 'f', 7: '?', 10: 'Q', 11: 'q', 12: 'd'}


class R:
    def __init__(self, f):
        self.f = f

    def u(self, fmt):
        n = struct.calcsize('<' + fmt)
        return struct.unpack('<' + fmt, self.f.read(n))[0]

    def s(self):
        n = self.u('Q')
        return self.f.read(n)

    def value(self, t):
        if t in FMT:
            return self.u(FMT[t])
        if t == 8:
            return self.s()
        if t == 9:
            it = self.u('I')
            n = self.u('Q')
            return (it, [self.value(it) for _ in range(n)])
        raise ValueError(f'unknown GGUF type {t}')


def wvalue(out, t, v):
    if t in FMT:
        out.write(struct.pack('<' + FMT[t], v))
    elif t == 8:
        out.write(struct.pack('<Q', len(v)) + v)
    elif t == 9:
        it, items = v
        out.write(struct.pack('<IQ', it, len(items)))
        for x in items:
            wvalue(out, it, x)


def main():
    a = sys.argv[1:]
    src, dst = a[0], a[1]
    drop = tuple(x.encode() for x in a[a.index('--drop') + 1].split(',')) if '--drop' in a else None
    with open(src, 'rb') as f:
        r = R(f)
        assert f.read(4) == b'GGUF', 'not a GGUF file'
        version = r.u('I')
        n_tensors = r.u('Q')
        n_kv = r.u('Q')
        kvs = []
        align = 32
        for _ in range(n_kv):
            k = r.s()
            t = r.u('I')
            v = r.value(t)
            if k == b'general.alignment':
                align = v
            kvs.append((k, t, v))
        tensors = []
        for _ in range(n_tensors):
            name = r.s()
            nd = r.u('I')
            dims = [r.u('Q') for _ in range(nd)]
            typ = r.u('I')
            off = r.u('Q')
            tensors.append([name, dims, typ, off])
        data_start = (f.tell() + align - 1) // align * align
        f.seek(0, 2)
        end = f.tell()
        # each tensor's size = next offset - its offset (sorted by offset)
        order = sorted(tensors, key=lambda x: x[3])
        size = {}
        for i, t in enumerate(order):
            nxt = order[i + 1][3] if i + 1 < len(order) else end - data_start
            size[t[0]] = nxt - t[3]
        if '--list' in a:
            groups = {}
            for t in tensors:
                g = b'.'.join(t[0].split(b'.')[:2]).decode()
                groups[g] = groups.get(g, 0) + size[t[0]]
            for g, b in sorted(groups.items(), key=lambda x: -x[1]):
                print(f'{g}: {b / 1e6:.0f} MB')
            return
        keep = [t for t in tensors if not (drop and t[0].startswith(drop))]
        with open(dst, 'wb') as out:
            out.write(b'GGUF' + struct.pack('<IQQ', version, len(keep), n_kv))
            for k, t, v in kvs:
                out.write(struct.pack('<Q', len(k)) + k + struct.pack('<I', t))
                wvalue(out, t, v)
            off = 0
            new_off = {}
            for t in keep:
                new_off[t[0]] = off
                off = (off + size[t[0]] + align - 1) // align * align
            for name, dims, typ, _ in keep:
                out.write(struct.pack('<Q', len(name)) + name + struct.pack('<I', len(dims)))
                out.write(b''.join(struct.pack('<Q', d) for d in dims))
                out.write(struct.pack('<IQ', typ, new_off[name]))
            pad = (out.tell() + align - 1) // align * align - out.tell()
            out.write(b'\0' * pad)
            base = out.tell()
            for name, dims, typ, old in keep:
                out.seek(base + new_off[name])
                f.seek(data_start + old)
                left = size[name]
                while left:
                    chunk = f.read(min(left, 1 << 24))
                    out.write(chunk)
                    left -= len(chunk)
            out.truncate()
        print(f'kept {len(keep)} of {len(tensors)} tensors -> {dst}')


if __name__ == '__main__':
    main()

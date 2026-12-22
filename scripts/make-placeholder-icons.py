#!/usr/bin/env python3
"""Erzeugt PLATZHALTER-PNG-Icons (nur stdlib). Wird ersetzt, sobald das finale App-Icon steht.

Aufruf (aus Repo-Wurzel):  python3 scripts/make-placeholder-icons.py
"""
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(__file__), '..', 'web', 'public', 'icons')
BG = (0xB8, 0x42, 0x22)  # --color-terracotta
FG = (0xFF, 0xFD, 0xF9)  # --color-text-inverse


def chunk(tag, data):
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)


def make(name, size, maskable):
    # maskable: Motiv innerhalb der 80-%-Safe-Zone, vollflächig deckend
    c = size / 2
    r_out = size * (0.28 if maskable else 0.36)
    r_in = size * (0.20 if maskable else 0.27)
    r_dot = size * (0.08 if maskable else 0.10)
    rad = 0 if maskable else size * 0.18
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            alpha = 255
            if rad:
                cx = min(max(x, rad), size - 1 - rad)
                cy = min(max(y, rad), size - 1 - rad)
                if (x - cx) ** 2 + (y - cy) ** 2 > rad * rad:
                    alpha = 0
            d = ((x + .5 - c) ** 2 + (y + .5 - c) ** 2) ** .5
            col = FG if (r_in <= d <= r_out or d <= r_dot) else BG
            row += bytes(col) + bytes([alpha])
        rows.append(bytes(row))
    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(b''.join(rows), 9))
    png += chunk(b'IEND', b'')
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), 'wb') as f:
        f.write(png)
    print(f'{name}: {size}x{size}')


if __name__ == '__main__':
    make('icon-192.png', 192, False)
    make('icon-512.png', 512, False)
    make('icon-maskable-192.png', 192, True)
    make('icon-maskable-512.png', 512, True)
    make('apple-touch-icon.png', 180, True)  # iOS rundet selbst ab → vollflächig

#!/usr/bin/env python3
"""Erzeugt die App-Icons (any + maskable) aus dem Design in favicon.svg.

Aufruf (aus Repo-Wurzel):  python3 scripts/make-icons.py

Benötigt Pillow: python3 -m pip install pillow
"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / 'web' / 'public' / 'icons'
SIZE = 512
TERRACOTTA = (184, 66, 34, 255)
CREAM = (250, 245, 236, 255)
BLUE = (27, 77, 126, 255)


def pt(x, y, scale):
    """Koordinate um die Bildmitte (256, 256) skalieren."""
    return 256 + (x - 256) * scale, 256 + (y - 256) * scale


def render(scale=1.0, maskable=False):
    im = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)

    # Vollflächige Hintergrund: auch maskable nicht transparent.
    d.rectangle((0, 0, SIZE - 1, SIZE - 1), fill=TERRACOTTA)

    # Sprechblase: abgerundetes Rechteck plus Schwanz nach unten links.
    box = [pt(112, 72, scale), pt(392, 348, scale)]
    d.rounded_rectangle(box, radius=int(28 * scale), fill=CREAM)
    tail = [(220, 348), (160, 420), (180, 348)]
    tail = [pt(x, y, scale) for x, y in tail]
    d.polygon(tail, fill=CREAM)

    # Die 4: linke Säule, Querstrich oben, Diagonale und Querstrich unten.
    strokes = [
        ((200, 160), (200, 310)),
        ((200, 160), (330, 160)),
        ((200, 160), (250, 290)),
        ((250, 290), (330, 290)),
    ]
    for a, b in strokes:
        a = pt(*a, scale)
        b = pt(*b, scale)
        d.line((a, b), fill=BLUE, width=max(1, int(26 * scale)), joint='curve')

    return im


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    variants = [
        ('icon-512.png', render(1.0, False)),
        ('icon-192.png', render(1.0, False).resize((192, 192), Image.Resampling.LANCZOS)),
        ('apple-touch-icon.png', render(1.0, False).resize((180, 180), Image.Resampling.LANCZOS)),
        ('icon-maskable-512.png', render(0.86, True)),
        ('icon-maskable-192.png', render(0.86, True).resize((192, 192), Image.Resampling.LANCZOS)),
    ]
    for name, im in variants:
        im.save(OUT / name, 'PNG')
        print(f'{name}: {im.size[0]}x{im.size[1]}')


if __name__ == '__main__':
    main()
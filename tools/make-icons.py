#!/usr/bin/env python3
"""Erzeugt die SendPilot-Icons als PNG (16/32/48/128 px) ohne externe Abhängigkeiten.

Motiv: abgerundetes Quadrat mit diagonalem Indigo→Cyan-Verlauf, darin ein
weißer Papierflieger mit schattierter Knickfläche (Senden/Pilot-Motiv).
Gerendert wird mit Supersampling (Antialiasing), reiner Stdlib-Code.
Aufruf: python3 tools/make-icons.py
"""

import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")

INDIGO = (79, 70, 229)    # #4f46e5
CYAN = (6, 182, 212)      # #06b6d4
WHITE = (255, 255, 255)
SHADE = (186, 230, 253)   # #bae6fd – schattierte Knickfläche des Fliegers


def lerp(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def rounded_rect_alpha(x, y, size, radius):
    """Deckung eines abgerundeten Quadrats (0..1)."""
    inset = size * 0.04
    left, top = inset, inset
    right, bottom = size - inset, size - inset
    cx = min(max(x, left + radius), right - radius)
    cy = min(max(y, top + radius), bottom - radius)
    dist = math.hypot(x - cx, y - cy)
    if not (left <= x <= right and top <= y <= bottom):
        return 0.0
    if dist == 0:
        return 1.0
    return max(0.0, min(1.0, radius + 0.5 - dist))


def point_in_polygon(px, py, polygon):
    """Ray-Casting Point-in-Polygon-Test."""
    inside = False
    n = len(polygon)
    j = n - 1
    for i in range(n):
        xi, yi = polygon[i]
        xj, yj = polygon[j]
        if (yi > py) != (yj > py) and px < (xj - xi) * (py - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


# Papierflieger, nach oben-rechts gerichtet (normalisierte Koordinaten).
NOSE = (0.88, 0.14)
LEFT = (0.10, 0.44)
NOTCH = (0.47, 0.58)   # konkave Kerbe zwischen den Flügeln
BOTTOM = (0.38, 0.90)
BODY = [NOSE, LEFT, NOTCH, BOTTOM]        # weißer Grundkörper
FOLD = [NOSE, NOTCH, BOTTOM]              # schattierte Knickfläche


def render(size):
    ss = max(3, min(8, 320 // size))          # Supersampling-Faktor
    big = size * ss
    radius = big * 0.22
    pixels = bytearray()

    for y in range(size):
        for x in range(size):
            hits = 0
            r_sum = g_sum = b_sum = 0
            for sy in range(ss):
                py = (y + (sy + 0.5) / ss) * ss
                for sx in range(ss):
                    px = (x + (sx + 0.5) / ss) * ss
                    bg_alpha = rounded_rect_alpha(px, py, big, radius)
                    if bg_alpha <= 0:
                        continue
                    hits += 1
                    # Diagonaler Verlauf oben-links → unten-rechts
                    t = (px + py) / (2.0 * big)
                    color = lerp(INDIGO, CYAN, t)
                    nx, ny = px / big, py / big  # normalisierte Koordinaten fürs Polygon
                    if point_in_polygon(nx, ny, FOLD):
                        color = SHADE
                    elif point_in_polygon(nx, ny, BODY):
                        color = WHITE
                    r_sum += color[0]
                    g_sum += color[1]
                    b_sum += color[2]
            if hits == 0:
                pixels += bytes((0, 0, 0, 0))
            else:
                pixels += bytes((
                    round(r_sum / hits),
                    round(g_sum / hits),
                    round(b_sum / hits),
                    round(255 * hits / (ss * ss)),
                ))
    return pixels


def write_png(path, size, pixels):
    def chunk(tag, data):
        raw = struct.pack(">I", len(data)) + tag + data
        return raw + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw_rows = b"".join(
        b"\x00" + bytes(pixels[y * size * 4:(y + 1) * size * 4]) for y in range(size)
    )
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", header)
    png += chunk(b"IDAT", zlib.compress(raw_rows, 9))
    png += chunk(b"IEND", b"")

    with open(path, "wb") as handle:
        handle.write(png)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in (16, 32, 48, 128):
        path = os.path.join(OUT_DIR, f"icon{size}.png")
        write_png(path, size, render(size))
        print(f"{path} ({os.path.getsize(path)} Bytes)")


if __name__ == "__main__":
    main()
"""Writes public/models/tree.glb: a low-poly tree for Navara's TreesPlugin.

A hexagonal trunk under an icosahedron crown, flat-shaded, in metres, Y up,
with its origin at the foot of the trunk, as Navara's scatter expects. Run
again after changing the shape or the colours:

    python3 scripts/make-tree.py
"""

import json
import math
import struct
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public" / "models" / "tree.glb"

TRUNK_RADIUS = 0.3
TRUNK_TOP = 4.0
CROWN_CENTRE = 6.6
CROWN_RADIUS = 3.2
CROWN_STRETCH = 1.15  # a little taller than wide

# sRGB; glTF wants linear.
CROWN_COLOUR = "#3e6b47"
TRUNK_COLOUR = "#4a3b33"


def linear(hex_colour):
    def channel(c):
        c /= 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    h = hex_colour.lstrip("#")
    return [channel(int(h[i : i + 2], 16)) for i in (0, 2, 4)] + [1.0]


def sub(a, b):
    return [a[i] - b[i] for i in range(3)]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def normalise(v):
    n = math.sqrt(sum(c * c for c in v))
    return [c / n for c in v]


def flat(triangles):
    """Positions and normals, one normal per face, for counter-clockwise triangles."""
    positions, normals = [], []
    for a, b, c in triangles:
        n = normalise(cross(sub(b, a), sub(c, a)))
        positions += [a, b, c]
        normals += [n, n, n]
    return positions, normals


def trunk():
    sides = 6
    ring = [
        (math.cos(2 * math.pi * i / sides) * TRUNK_RADIUS, math.sin(2 * math.pi * i / sides) * TRUNK_RADIUS)
        for i in range(sides)
    ]
    triangles = []
    for i in range(sides):
        (x0, z0), (x1, z1) = ring[i], ring[(i + 1) % sides]
        b0, b1 = [x0, 0, z0], [x1, 0, z1]
        t0, t1 = [x0, TRUNK_TOP, z0], [x1, TRUNK_TOP, z1]
        triangles += [(b0, t1, b1), (b0, t0, t1)]
    return flat(triangles)


def crown():
    p = (1 + math.sqrt(5)) / 2
    v = [
        (-1, p, 0), (1, p, 0), (-1, -p, 0), (1, -p, 0),
        (0, -1, p), (0, 1, p), (0, -1, -p), (0, 1, -p),
        (p, 0, -1), (p, 0, 1), (-p, 0, -1), (-p, 0, 1),
    ]
    faces = [
        (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
        (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
        (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
        (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1),
    ]

    def place(i):
        x, y, z = normalise(v[i])
        return [x * CROWN_RADIUS, CROWN_CENTRE + y * CROWN_RADIUS * CROWN_STRETCH, z * CROWN_RADIUS]

    return flat([(place(a), place(b), place(c)) for a, b, c in faces])


def build():
    parts = [("crown", crown(), CROWN_COLOUR), ("trunk", trunk(), TRUNK_COLOUR)]
    blob = bytearray()
    buffer_views, accessors, meshes, materials, nodes = [], [], [], [], []

    def add_view(data, target):
        while len(blob) % 4:
            blob.append(0)
        buffer_views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob.extend(data)
        return len(buffer_views) - 1

    for name, (positions, normals), colour in parts:
        flat_pos = [c for p in positions for c in p]
        flat_nrm = [c for n in normals for c in n]
        pos_view = add_view(struct.pack(f"<{len(flat_pos)}f", *flat_pos), 34962)
        nrm_view = add_view(struct.pack(f"<{len(flat_nrm)}f", *flat_nrm), 34962)
        accessors.append({
            "bufferView": pos_view, "componentType": 5126, "count": len(positions), "type": "VEC3",
            "min": [min(p[i] for p in positions) for i in range(3)],
            "max": [max(p[i] for p in positions) for i in range(3)],
        })
        accessors.append({"bufferView": nrm_view, "componentType": 5126, "count": len(normals), "type": "VEC3"})
        materials.append({
            "name": name,
            "pbrMetallicRoughness": {"baseColorFactor": linear(colour), "metallicFactor": 0, "roughnessFactor": 1},
        })
        meshes.append({"name": name, "primitives": [{
            "attributes": {"POSITION": len(accessors) - 2, "NORMAL": len(accessors) - 1},
            "material": len(materials) - 1,
        }]})
        nodes.append({"name": name, "mesh": len(meshes) - 1})

    gltf = {
        "asset": {"version": "2.0", "generator": "scripts/make-tree.py"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes, "meshes": meshes, "materials": materials,
        "accessors": accessors, "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(blob)}],
    }
    while len(blob) % 4:
        blob.append(0)
    gltf["buffers"][0]["byteLength"] = len(blob)
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    length = 12 + 8 + len(text) + 8 + len(blob)
    out = struct.pack("<4sII", b"glTF", 2, length)
    out += struct.pack("<I4s", len(text), b"JSON") + text
    out += struct.pack("<I4s", len(blob), b"BIN\0") + bytes(blob)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(out)
    print(f"{OUT}: {len(out)} bytes")


if __name__ == "__main__":
    build()

"""Make simple 3D models (GLB for viewing/AR, STL for 3D printing, OBJ) from a checked shape list, using free open-source trimesh."""
from __future__ import annotations

import re
from typing import Any

MAX_PARTS = 80
SHAPES = {"box", "sphere", "cylinder", "cone", "capsule", "torus"}
FORMATS = ("glb", "stl", "obj")

SPEC_HELP = """Return ONLY a JSON object describing the model as simple shapes (units are centimetres, Y is up):
{"name":"short-name","parts":[{"shape":"box|sphere|cylinder|cone|capsule|torus",
 "size":[width,height,depth]            (box only),
 "radius":2.0                           (sphere, cylinder, cone, capsule),
 "height":5.0                           (cylinder, cone, capsule),
 "major":3.0,"minor":0.8                (torus only: ring radius and tube radius),
 "position":[x,y,z],"rotation":[rx,ry,rz] (degrees, optional),"color":"#c08a4b"}]}
Build the object from at most 60 parts, resting on y=0, with sensible real-world proportions. A table = one flat box + 4 thin boxes as legs."""


def _vec(v, n: int, default: float, lo: float, hi: float) -> list[float]:
    if v is None:
        return [default] * n
    if not isinstance(v, (list, tuple)) or len(v) != n:
        raise ValueError(f"Expected {n} numbers.")
    out = []
    for x in v:
        x = float(x)
        if x != x or x < lo or x > hi:
            raise ValueError(f"The number {x} is outside {lo}..{hi}.")
        out.append(x)
    return out


def _one(v, lo=0.01, hi=10000.0, default=1.0) -> float:
    x = float(default if v is None else v)
    if x != x or x < lo or x > hi:
        raise ValueError(f"The number {x} is outside {lo}..{hi}.")
    return x


def build(spec: Any):
    """Validated spec -> trimesh.Scene. Raises ValueError with a friendly message."""
    import numpy as np
    import trimesh
    from trimesh import creation, transformations as T

    if not isinstance(spec, dict) or not isinstance(spec.get("parts"), list) or not spec["parts"]:
        raise ValueError('The model needs a "parts" list.')
    if len(spec["parts"]) > MAX_PARTS:
        raise ValueError(f"Too many parts (max {MAX_PARTS}).")
    scene = trimesh.Scene()
    for i, p in enumerate(spec["parts"]):
        if not isinstance(p, dict) or str(p.get("shape", "")).lower() not in SHAPES:
            raise ValueError(f"Part {i + 1}: shape must be one of {', '.join(sorted(SHAPES))}.")
        shape = str(p["shape"]).lower()
        if shape == "box":
            m = creation.box(extents=_vec(p.get("size"), 3, 1.0, 0.01, 10000))
        elif shape == "sphere":
            m = creation.icosphere(subdivisions=2, radius=_one(p.get("radius")))
        elif shape == "cylinder":
            m = creation.cylinder(radius=_one(p.get("radius")), height=_one(p.get("height")), sections=32)
            m.apply_transform(T.rotation_matrix(np.pi / 2, [1, 0, 0]))        # trimesh stands cylinders on Z; we use Y as up
        elif shape == "cone":
            m = creation.cone(radius=_one(p.get("radius")), height=_one(p.get("height")), sections=32)
            m.apply_transform(T.rotation_matrix(np.pi / 2, [1, 0, 0]))
        elif shape == "capsule":
            m = creation.capsule(height=_one(p.get("height")), radius=_one(p.get("radius")))
            m.apply_transform(T.rotation_matrix(np.pi / 2, [1, 0, 0]))
        else:
            m = creation.torus(major_radius=_one(p.get("major"), default=2.0), minor_radius=_one(p.get("minor"), default=0.5), major_sections=48, minor_sections=16)
            m.apply_transform(T.rotation_matrix(np.pi / 2, [1, 0, 0]))
        rx, ry, rz = _vec(p.get("rotation"), 3, 0.0, -720, 720)
        for ang, axis in ((rx, [1, 0, 0]), (ry, [0, 1, 0]), (rz, [0, 0, 1])):
            if ang:
                m.apply_transform(T.rotation_matrix(np.radians(ang), axis))
        m.apply_translation(_vec(p.get("position"), 3, 0.0, -100000, 100000))
        color = str(p.get("color") or "#b0b0b0")
        if re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            rgba = [int(color[j:j + 2], 16) for j in (1, 3, 5)] + [255]
            m.visual.face_colors = np.tile(rgba, (len(m.faces), 1))
        scene.add_geometry(m, node_name=f"part{i + 1}_{shape}")
    return scene


def export(scene, fmt: str) -> bytes:
    import trimesh
    fmt = fmt.lower()
    if fmt not in FORMATS:
        raise ValueError(f"Format must be one of {', '.join(FORMATS)}.")
    if fmt == "glb":
        return scene.export(file_type="glb")
    whole = trimesh.util.concatenate([g for g in scene.geometry.values()])
    out = whole.export(file_type=fmt)
    return out.encode() if isinstance(out, str) else out

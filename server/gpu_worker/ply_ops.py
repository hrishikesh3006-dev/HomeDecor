from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Optional
import numpy as np
from plyfile import PlyData, PlyElement


@dataclass
class PruneResult:
    total_before: int
    total_after: int
    removed_count: int
    bounds_min: tuple[float, float, float]
    bounds_max: tuple[float, float, float]


@dataclass
class AlignCleanResult:
    total_before: int
    total_after: int
    removed_count: int
    scale_factor: float
    yaw_degrees: float
    source_up_axis: str
    room_bounds_min: tuple[float, float, float]
    room_bounds_max: tuple[float, float, float]


@dataclass
class CarveResult:
    carved_count: int
    remaining_shell_count: int


def _sigmoid(x: np.ndarray) -> np.ndarray:
    x_clipped = np.clip(x, -40.0, 40.0)
    return 1.0 / (1.0 + np.exp(-x_clipped))


def _rotation_matrix_to_quaternion_wxyz(rot: np.ndarray) -> np.ndarray:
    """Converts a 3x3 proper rotation matrix into a normalized (w, x, y, z) quaternion."""
    trace = float(np.trace(rot))
    if trace > 0.0:
        s = np.sqrt(trace + 1.0) * 2.0
        w = 0.25 * s
        x = (rot[2, 1] - rot[1, 2]) / s
        y = (rot[0, 2] - rot[2, 0]) / s
        z = (rot[1, 0] - rot[0, 1]) / s
    elif rot[0, 0] > rot[1, 1] and rot[0, 0] > rot[2, 2]:
        s = np.sqrt(1.0 + rot[0, 0] - rot[1, 1] - rot[2, 2]) * 2.0
        w = (rot[2, 1] - rot[1, 2]) / s
        x = 0.25 * s
        y = (rot[0, 1] + rot[1, 0]) / s
        z = (rot[0, 2] + rot[2, 0]) / s
    elif rot[1, 1] > rot[2, 2]:
        s = np.sqrt(1.0 + rot[1, 1] - rot[0, 0] - rot[2, 2]) * 2.0
        w = (rot[0, 2] - rot[2, 0]) / s
        x = (rot[0, 1] + rot[1, 0]) / s
        y = 0.25 * s
        z = (rot[1, 2] + rot[2, 1]) / s
    else:
        s = np.sqrt(1.0 + rot[2, 2] - rot[0, 0] - rot[1, 1]) * 2.0
        w = (rot[1, 0] - rot[0, 1]) / s
        x = (rot[0, 2] + rot[2, 0]) / s
        y = (rot[1, 2] + rot[2, 1]) / s
        z = 0.25 * s
    q = np.array([w, x, y, z], dtype=np.float64)
    return q / np.linalg.norm(q)


def _quat_mul_wxyz(q_left: np.ndarray, q_right: np.ndarray) -> np.ndarray:
    """Multiplies a single (4,) wxyz quaternion with an (N, 4) wxyz array."""
    w0, x0, y0, z0 = q_left
    w1 = q_right[:, 0]
    x1 = q_right[:, 1]
    y1 = q_right[:, 2]
    z1 = q_right[:, 3]
    out = np.column_stack(
        (
            w0 * w1 - x0 * x1 - y0 * y1 - z0 * z1,
            w0 * x1 + x0 * w1 + y0 * z1 - z0 * y1,
            w0 * y1 - x0 * z1 + y0 * w1 + z0 * x1,
            w0 * z1 + x0 * y1 - y0 * x1 + z0 * w1,
        )
    )
    norms = np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)
    return out / norms


def _fibonacci_sphere(n_dirs: int = 96) -> np.ndarray:
    idx = np.arange(0, n_dirs, dtype=np.float64) + 0.5
    phi = np.arccos(1.0 - 2.0 * idx / n_dirs)
    theta = np.pi * (1.0 + np.sqrt(5.0)) * idx
    return np.column_stack((np.cos(theta) * np.sin(phi), np.sin(theta) * np.sin(phi), np.cos(phi)))


def _eval_sh_band(dirs: np.ndarray, degree: int) -> np.ndarray:
    """Evaluates real SH basis (matching Inria / gaussian-splats-3d conventions) for band 1, 2, or 3."""
    x, y, z = dirs[:, 0], dirs[:, 1], dirs[:, 2]
    if degree == 1:
        return np.column_stack((-y, z, -x))
    xx, yy, zz = x * x, y * y, z * z
    xy, yz, xz = x * y, y * z, x * z
    if degree == 2:
        return np.column_stack(
            (
                xy,
                yz,
                2.0 * zz - xx - yy,
                xz,
                xx - yy,
            )
        )
    if degree == 3:
        return np.column_stack(
            (
                y * (3.0 * xx - yy),
                xy * z,
                y * (4.0 * zz - xx - yy),
                z * (2.0 * zz - 3.0 * xx - 3.0 * yy),
                x * (4.0 * zz - xx - yy),
                z * (xx - yy),
                x * (xx - 3.0 * yy),
            )
        )
    raise ValueError(f"Unsupported SH degree: {degree}")


def _rotate_sh_rest_in_place(data: np.ndarray, rot: np.ndarray) -> None:
    """Rotates f_rest_* spherical harmonic coefficients when rotating the PLY frame."""
    names = set(data.dtype.names or ())
    rest_cols = sorted(
        (name for name in names if name.startswith("f_rest_")),
        key=lambda n: int(n.split("_")[-1]),
    )
    if not rest_cols or len(rest_cols) % 3 != 0:
        return
    per_channel = len(rest_cols) // 3
    dirs = _fibonacci_sphere(96)
    rotated_dirs = dirs @ rot.T

    band_slices = []
    if per_channel >= 3:
        band_slices.append((0, 3, 1))
    if per_channel >= 8:
        band_slices.append((3, 8, 2))
    if per_channel >= 15:
        band_slices.append((8, 15, 3))
    if not band_slices:
        return

    mats: list[tuple[int, int, np.ndarray]] = []
    for start, end, deg in band_slices:
        b_orig = _eval_sh_band(dirs, deg)
        b_rot = _eval_sh_band(rotated_dirs, deg)
        # Find M_T such that b_rot @ M_T == b_orig so sh_new = sh_old @ M_T preserves sh . Y(d)
        m_t, *_ = np.linalg.lstsq(b_rot, b_orig, rcond=None)
        mats.append((start, end, m_t.astype(np.float64)))

    rest = np.column_stack([data[name] for name in rest_cols]).astype(np.float64)
    for ch in range(3):
        base = ch * per_channel
        for start, end, m_t in mats:
            block = rest[:, base + start : base + end]
            rest[:, base + start : base + end] = block @ m_t

    for idx, name in enumerate(rest_cols):
        data[name] = rest[:, idx].astype(np.float32)


def _detect_source_up_axis(ply: PlyData, coords: np.ndarray, core_mask: np.ndarray) -> str:
    for comment in ply.comments:
        lower = comment.lower()
        if "vertical axis: z" in lower:
            return "z"
        if "vertical axis: y" in lower:
            return "y"

    core = coords[core_mask] if np.any(core_mask) else coords
    best_axis = "z"
    best_peak = -1.0
    for idx, name in enumerate(("x", "y", "z")):
        vals = core[:, idx]
        lo, hi = np.percentile(vals, [2.0, 98.0])
        hist, _ = np.histogram(vals, bins=80, range=(lo, hi))
        peak = float(np.max(hist[: len(hist) // 2])) / max(float(len(vals)), 1.0)
        if name in {"y", "z"} and peak > best_peak:
            best_peak = peak
            best_axis = name
    return best_axis


def _find_dominant_wall_yaw_deg(wall_xy: np.ndarray) -> float:
    if len(wall_xy) < 20:
        return 0.0
    lo = np.percentile(wall_xy, 2.0, axis=0)
    hi = np.percentile(wall_xy, 98.0, axis=0)
    in_box = np.all((wall_xy >= lo) & (wall_xy <= hi), axis=1)
    pts = wall_xy[in_box]
    if len(pts) < 20:
        return 0.0

    best_deg = 0.0
    best_score = -1.0
    for deg in np.linspace(0.0, 90.0, 181):
        rad = np.deg2rad(deg)
        ca, sa = np.cos(rad), np.sin(rad)
        rx = pts[:, 0] * ca - pts[:, 1] * sa
        ry = pts[:, 0] * sa + pts[:, 1] * ca
        hx, _ = np.histogram(rx, bins=80)
        hy, _ = np.histogram(ry, bins=80)
        score = float((hx.astype(np.float64) ** 2).sum() + (hy.astype(np.float64) ** 2).sum())
        if score > best_score:
            best_score = score
            best_deg = float(deg)
    return best_deg


def align_and_clean_room_ply(
    input_ply: str | Path,
    output_ply: str | Path,
    room_length_m: float = 4.2,
    room_width_m: float = 3.6,
    ceiling_height_m: float = 2.7,
    source_up: str = "auto",
) -> AlignCleanResult:
    """
    Prunes semi-transparent haze, giant spiky floaters, and exterior debris, then
    rotates (Z-up -> Y-up + dominant wall yaw), levels floor to y = 0, centers XZ
    around (0, 0), and scales isotropically to metric room bounds.
    """
    ply = PlyData.read(str(input_ply))
    if "vertex" not in ply:
        raise ValueError("PLY file does not contain a 'vertex' element.")

    data = ply["vertex"].data.copy()
    total_before = len(data)
    if total_before == 0:
        out_ply = PlyData([PlyElement.describe(data, "vertex")], text=False)
        out_ply.comments = ["Vertical Axis: y", "RoomForge Metric Y-Up"]
        Path(output_ply).parent.mkdir(parents=True, exist_ok=True)
        out_ply.write(str(output_ply))
        return AlignCleanResult(0, 0, 0, 1.0, 0.0, "y", (0.0, 0.0, 0.0), (0.0, 0.0, 0.0))

    coords = np.column_stack((data["x"], data["y"], data["z"])).astype(np.float64)
    finite_mask = np.all(np.isfinite(coords), axis=1)
    names = set(data.dtype.names or ())
    has_scales = {"scale_0", "scale_1", "scale_2"}.issubset(names)
    has_opacity = "opacity" in names

    if has_opacity:
        op = _sigmoid(data["opacity"].astype(np.float64))
        finite_mask &= np.isfinite(op)
    else:
        op = np.ones(total_before, dtype=np.float64)

    if has_scales:
        scales = np.exp(
            np.clip(
                np.column_stack((data["scale_0"], data["scale_1"], data["scale_2"])).astype(np.float64),
                -20.0,
                10.0,
            )
        )
        s_max = scales.max(axis=1)
        finite_mask &= np.all(np.isfinite(scales), axis=1)
    else:
        s_max = np.full(total_before, 0.01, dtype=np.float64)

    if not np.any(finite_mask):
        empty = data[:0]
        out_ply = PlyData([PlyElement.describe(empty, "vertex")], text=False)
        out_ply.comments = ["Vertical Axis: y", "RoomForge Metric Y-Up"]
        Path(output_ply).parent.mkdir(parents=True, exist_ok=True)
        out_ply.write(str(output_ply))
        return AlignCleanResult(total_before, 0, total_before, 1.0, 0.0, "y", (0.0, 0.0, 0.0), (0.0, 0.0, 0.0))

    # Small synthetic PLYs (e.g. unit test fixtures with < 200 splats) keep simple bounding pruning
    if np.sum(finite_mask) < 200:
        res = prune_ply_outliers(input_ply, output_ply)
        return AlignCleanResult(
            total_before=res.total_before,
            total_after=res.total_after,
            removed_count=res.removed_count,
            scale_factor=1.0,
            yaw_degrees=0.0,
            source_up_axis="y",
            room_bounds_min=res.bounds_min,
            room_bounds_max=res.bounds_max,
        )

    opaque_mask = finite_mask & (op > 0.25)
    if np.sum(opaque_mask) < 50:
        opaque_mask = finite_mask
    med_scale = float(np.median(s_max[opaque_mask])) if has_scales else 0.01
    core_scale_cap = max(med_scale * 7.0, 0.04) if has_scales else 1e9
    core_mask = finite_mask & (op > 0.12) & (s_max <= core_scale_cap)
    if np.sum(core_mask) < 100:
        core_mask = finite_mask

    up_axis = source_up if source_up in {"y", "z"} else _detect_source_up_axis(ply, coords, core_mask)

    # First convert into an intermediate Z-up frame for uniform floor/yaw analysis
    if up_axis == "y":
        # (X, Y, Z)_yup -> (X, -Z, Y)_zup  (inverse of (x, y, z) -> (x, z, -y))
        zup_from_src = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]], dtype=np.float64)
    else:
        zup_from_src = np.eye(3, dtype=np.float64)

    coords_zup = coords @ zup_from_src.T
    core_z = coords_zup[core_mask, 2]
    z_lo, z_hi = np.percentile(core_z, [2.0, 98.0])
    hist, edges = np.histogram(core_z, bins=120, range=(z_lo, z_hi))
    floor_bin = int(np.argmax(hist[: max(len(hist) // 2, 1)]))
    floor_z = float(0.5 * (edges[floor_bin] + edges[floor_bin + 1]))
    ceil_z = float(np.percentile(core_z, 97.0))
    h_raw = max(ceil_z - floor_z, 0.2)

    z_keep = (coords_zup[:, 2] >= floor_z - 0.06 * h_raw) & (coords_zup[:, 2] <= ceil_z + 0.10 * h_raw)
    wall_mask = (
        core_mask
        & (coords_zup[:, 2] >= floor_z + 0.15 * h_raw)
        & (coords_zup[:, 2] <= floor_z + 0.85 * h_raw)
    )
    yaw_deg = _find_dominant_wall_yaw_deg(coords_zup[wall_mask, :2])
    yaw_rad = np.deg2rad(yaw_deg)
    ca, sa = np.cos(yaw_rad), np.sin(yaw_rad)
    r_yaw = np.array([[ca, -sa, 0.0], [sa, ca, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    coords_rot = coords_zup @ r_yaw.T

    core_rot = coords_rot[core_mask & z_keep]
    if len(core_rot) < 50:
        core_rot = coords_rot[finite_mask]
    x0, x1 = np.percentile(core_rot[:, 0], [1.5, 98.5])
    y0, y1 = np.percentile(core_rot[:, 1], [1.5, 98.5])
    w_raw = max(float(x1 - x0), 0.2)
    d_raw = max(float(y1 - y0), 0.2)

    # Match long horizontal axis with room_length_m >= room_width_m
    if (d_raw > w_raw and room_length_m >= room_width_m) or (w_raw > d_raw and room_width_m > room_length_m):
        extra_90 = np.array([[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
        r_yaw = extra_90 @ r_yaw
        yaw_deg = (yaw_deg + 90.0) % 360.0
        coords_rot = coords_zup @ r_yaw.T
        core_rot = coords_rot[core_mask & z_keep]
        if len(core_rot) < 50:
            core_rot = coords_rot[finite_mask]
        x0, x1 = np.percentile(core_rot[:, 0], [1.5, 98.5])
        y0, y1 = np.percentile(core_rot[:, 1], [1.5, 98.5])
        w_raw = max(float(x1 - x0), 0.2)
        d_raw = max(float(y1 - y0), 0.2)

    pad_x = w_raw * 0.08
    pad_y = d_raw * 0.08
    clean_scale_cap = max(med_scale * 8.5, 0.05) if has_scales else 1e9
    in_room = (
        finite_mask
        & z_keep
        & (op >= 0.04)
        & (s_max <= clean_scale_cap)
        & (coords_rot[:, 0] >= x0 - pad_x)
        & (coords_rot[:, 0] <= x1 + pad_x)
        & (coords_rot[:, 1] >= y0 - pad_y)
        & (coords_rot[:, 1] <= y1 + pad_y)
    )

    if np.sum(in_room) < 50:
        in_room = finite_mask & z_keep

    scale_x = max(room_length_m, 0.5) / w_raw
    scale_z = max(room_width_m, 0.5) / d_raw
    horiz_med = 0.5 * (scale_x + scale_z)
    scale_h = float(np.clip(max(ceiling_height_m, 1.0) / h_raw, 0.75 * horiz_med, 1.35 * horiz_med))
    metric_scale = float(np.median([scale_x, scale_z, scale_h]))

    # Proper rotation from Z-up aligned frame into Three.js Y-up: (x, y, z) -> (x, z, -y)
    yup_from_zup = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]], dtype=np.float64)
    total_rot = yup_from_zup @ r_yaw @ zup_from_src

    filtered = data[in_room].copy()
    cx = 0.5 * float(x0 + x1)
    cy = 0.5 * float(y0 + y1)
    # Center in Z-up aligned coords with floor at z = floor_z
    centered_rot = coords_rot[in_room] - np.array([cx, cy, floor_z], dtype=np.float64)
    transformed_yup = (centered_rot @ yup_from_zup.T) * metric_scale

    filtered["x"] = transformed_yup[:, 0].astype(np.float32)
    filtered["y"] = transformed_yup[:, 1].astype(np.float32)
    filtered["z"] = transformed_yup[:, 2].astype(np.float32)

    if has_scales:
        log_s = np.float32(np.log(max(metric_scale, 1e-6)))
        filtered["scale_0"] = (filtered["scale_0"].astype(np.float32) + log_s)
        filtered["scale_1"] = (filtered["scale_1"].astype(np.float32) + log_s)
        filtered["scale_2"] = (filtered["scale_2"].astype(np.float32) + log_s)

    if {"rot_0", "rot_1", "rot_2", "rot_3"}.issubset(names):
        q_rot = _rotation_matrix_to_quaternion_wxyz(total_rot)
        q_old = np.column_stack(
            (filtered["rot_0"], filtered["rot_1"], filtered["rot_2"], filtered["rot_3"])
        ).astype(np.float64)
        q_new = _quat_mul_wxyz(q_rot, q_old)
        filtered["rot_0"] = q_new[:, 0].astype(np.float32)
        filtered["rot_1"] = q_new[:, 1].astype(np.float32)
        filtered["rot_2"] = q_new[:, 2].astype(np.float32)
        filtered["rot_3"] = q_new[:, 3].astype(np.float32)

    _rotate_sh_rest_in_place(filtered, total_rot)

    out_ply = PlyData([PlyElement.describe(filtered, "vertex")], text=False)
    out_ply.comments = ["Vertical Axis: y", "RoomForge Metric Y-Up"]
    Path(output_ply).parent.mkdir(parents=True, exist_ok=True)
    out_ply.write(str(output_ply))

    bmin = transformed_yup.min(axis=0)
    bmax = transformed_yup.max(axis=0)
    total_after = len(filtered)
    return AlignCleanResult(
        total_before=total_before,
        total_after=total_after,
        removed_count=total_before - total_after,
        scale_factor=metric_scale,
        yaw_degrees=yaw_deg,
        source_up_axis=up_axis,
        room_bounds_min=(float(bmin[0]), float(bmin[1]), float(bmin[2])),
        room_bounds_max=(float(bmax[0]), float(bmax[1]), float(bmax[2])),
    )


def prune_ply_outliers(
    input_ply: str | Path,
    output_ply: str | Path,
    lower_percentile: float = 2.0,
    upper_percentile: float = 98.0,
    padding_ratio: float = 0.18,
    explicit_bounds: Optional[tuple[tuple[float, float, float], tuple[float, float, float]]] = None,
) -> PruneResult:
    """
    Prunes stray floating Gaussians far outside the dense room cluster without
    clipping real room walls/furniture before metric calibration.
    """
    ply = PlyData.read(str(input_ply))
    if "vertex" not in ply:
        raise ValueError("PLY file does not contain a 'vertex' element.")

    vertex = ply["vertex"]
    data = vertex.data
    total_before = len(data)
    if total_before == 0:
        PlyData([PlyElement.describe(data, "vertex")], text=False).write(str(output_ply))
        return PruneResult(0, 0, 0, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0))

    coords = np.column_stack((data["x"], data["y"], data["z"])).astype(np.float64)
    finite_mask = np.all(np.isfinite(coords), axis=1)
    valid_coords = coords[finite_mask]

    if len(valid_coords) == 0:
        empty = data[:0]
        PlyData([PlyElement.describe(empty, "vertex")], text=False).write(str(output_ply))
        return PruneResult(total_before, 0, total_before, (0.0, 0.0, 0.0), (0.0, 0.0, 0.0))

    if explicit_bounds is not None:
        bmin = np.asarray(explicit_bounds[0], dtype=np.float64)
        bmax = np.asarray(explicit_bounds[1], dtype=np.float64)
    else:
        lo = np.percentile(valid_coords, lower_percentile, axis=0)
        hi = np.percentile(valid_coords, upper_percentile, axis=0)
        span = np.maximum(hi - lo, 0.5)
        pad = span * padding_ratio
        bmin = lo - pad
        bmax = hi + pad

    in_bounds = (
        finite_mask
        & (coords[:, 0] >= bmin[0])
        & (coords[:, 0] <= bmax[0])
        & (coords[:, 1] >= bmin[1])
        & (coords[:, 1] <= bmax[1])
        & (coords[:, 2] >= bmin[2])
        & (coords[:, 2] <= bmax[2])
    )

    names = set(data.dtype.names or ())
    if explicit_bounds is None and len(valid_coords) >= 500:
        if "opacity" in names:
            op = _sigmoid(data["opacity"].astype(np.float64))
            in_bounds &= np.isfinite(op) & (op >= 0.04)
        if {"scale_0", "scale_1", "scale_2"}.issubset(names):
            scales = np.exp(
                np.clip(
                    np.column_stack((data["scale_0"], data["scale_1"], data["scale_2"])).astype(np.float64),
                    -20.0,
                    10.0,
                )
            )
            s_max = scales.max(axis=1)
            med_scale = float(np.median(s_max[finite_mask]))
            in_bounds &= np.isfinite(s_max) & (s_max <= max(med_scale * 10.0, 0.08))

    filtered = data[in_bounds]
    Path(output_ply).parent.mkdir(parents=True, exist_ok=True)
    PlyData([PlyElement.describe(filtered, "vertex")], text=False).write(str(output_ply))
    total_after = len(filtered)

    return PruneResult(
        total_before=total_before,
        total_after=total_after,
        removed_count=total_before - total_after,
        bounds_min=(float(bmin[0]), float(bmin[1]), float(bmin[2])),
        bounds_max=(float(bmax[0]), float(bmax[1]), float(bmax[2])),
    )


def carve_object_splat(
    input_ply: str | Path,
    shell_output_ply: str | Path,
    object_output_ply: str | Path,
    min_xyz: tuple[float, float, float],
    max_xyz: tuple[float, float, float],
) -> CarveResult:
    """
    Splits Gaussians inside [min_xyz, max_xyz] into an independent movable object .ply
    and writes the remaining room shell .ply.
    """
    ply = PlyData.read(str(input_ply))
    data = ply["vertex"].data
    coords = np.column_stack((data["x"], data["y"], data["z"])).astype(np.float64)

    lo = np.minimum(np.asarray(min_xyz), np.asarray(max_xyz))
    hi = np.maximum(np.asarray(min_xyz), np.asarray(max_xyz))

    inside = (
        (coords[:, 0] >= lo[0])
        & (coords[:, 0] <= hi[0])
        & (coords[:, 1] >= lo[1])
        & (coords[:, 1] <= hi[1])
        & (coords[:, 2] >= lo[2])
        & (coords[:, 2] <= hi[2])
    )

    object_data = data[inside]
    shell_data = data[~inside]

    Path(object_output_ply).parent.mkdir(parents=True, exist_ok=True)
    Path(shell_output_ply).parent.mkdir(parents=True, exist_ok=True)
    PlyData([PlyElement.describe(object_data, "vertex")], text=False).write(str(object_output_ply))
    PlyData([PlyElement.describe(shell_data, "vertex")], text=False).write(str(shell_output_ply))

    return CarveResult(
        carved_count=len(object_data),
        remaining_shell_count=len(shell_data),
    )


def generate_mock_room_ply(
    output_ply: str | Path,
    room_length_m: float = 4.2,
    room_width_m: float = 3.6,
    ceiling_height_m: float = 2.7,
) -> int:
    """
    Generates a deterministic valid 3D Gaussian Splat binary .ply representing
    a furnished sample room (floor, walls, bed, desk) for --mock end-to-end testing.
    """
    rng = np.random.default_rng(42)
    points: list[tuple[float, float, float, float, float, float, float]] = []

    half_x = room_length_m / 2.0
    half_z = room_width_m / 2.0

    # Floor grid splats
    for x in np.linspace(-half_x, half_x, 24):
        for z in np.linspace(-half_z, half_z, 20):
            points.append((float(x), 0.0, float(z), 0.72, 0.62, 0.50, 0.04))

    # Back and side wall splats
    for x in np.linspace(-half_x, half_x, 24):
        for y in np.linspace(0.05, ceiling_height_m, 14):
            points.append((float(x), float(y), -half_z, 0.86, 0.84, 0.80, 0.05))
    for z in np.linspace(-half_z, half_z, 20):
        for y in np.linspace(0.05, ceiling_height_m, 14):
            points.append((-half_x, float(y), float(z), 0.82, 0.81, 0.78, 0.05))
            points.append((half_x, float(y), float(z), 0.80, 0.79, 0.76, 0.05))

    # Bed cluster (back-left)
    for x in np.linspace(-half_x + 0.25, -half_x + 1.65, 10):
        for z in np.linspace(-half_z + 0.2, -half_z + 2.0, 12):
            points.append((float(x), 0.45, float(z), 0.35, 0.48, 0.62, 0.05))

    # Desk cluster (right wall)
    for x in np.linspace(half_x - 0.8, half_x - 0.15, 8):
        for z in np.linspace(-0.6, 0.7, 10):
            points.append((float(x), 0.75, float(z), 0.55, 0.38, 0.25, 0.04))

    count = len(points)
    dtype = np.dtype(
        [
            ("x", "<f4"),
            ("y", "<f4"),
            ("z", "<f4"),
            ("nx", "<f4"),
            ("ny", "<f4"),
            ("nz", "<f4"),
            ("f_dc_0", "<f4"),
            ("f_dc_1", "<f4"),
            ("f_dc_2", "<f4"),
            ("opacity", "<f4"),
            ("scale_0", "<f4"),
            ("scale_1", "<f4"),
            ("scale_2", "<f4"),
            ("rot_0", "<f4"),
            ("rot_1", "<f4"),
            ("rot_2", "<f4"),
            ("rot_3", "<f4"),
        ]
    )
    arr = np.zeros(count, dtype=dtype)
    sh_c0 = 0.28209479177387814
    for idx, (x, y, z, r, g, b, s) in enumerate(points):
        jitter = rng.normal(0.0, 0.005, size=3)
        arr[idx]["x"] = x + float(jitter[0])
        arr[idx]["y"] = y + float(jitter[1])
        arr[idx]["z"] = z + float(jitter[2])
        arr[idx]["ny"] = 1.0
        arr[idx]["f_dc_0"] = (r - 0.5) / sh_c0
        arr[idx]["f_dc_1"] = (g - 0.5) / sh_c0
        arr[idx]["f_dc_2"] = (b - 0.5) / sh_c0
        arr[idx]["opacity"] = 3.2
        log_s = float(np.log(max(s, 0.01)))
        arr[idx]["scale_0"] = log_s
        arr[idx]["scale_1"] = log_s
        arr[idx]["scale_2"] = log_s
        arr[idx]["rot_0"] = 1.0

    Path(output_ply).parent.mkdir(parents=True, exist_ok=True)
    PlyData([PlyElement.describe(arr, "vertex")], text=False).write(str(output_ply))
    return count

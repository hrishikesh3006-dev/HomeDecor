from __future__ import annotations

from pathlib import Path
import time
import numpy as np
from fastapi.testclient import TestClient
from plyfile import PlyData, PlyElement

from gpu_worker.app import create_app
from gpu_worker.commands import (
    build_export_splat_command,
    build_process_data_command,
    build_splatfacto_train_command,
)
from gpu_worker.ply_ops import carve_object_splat, prune_ply_outliers
from gpu_worker.worker import ReconstructionJobManager


def _write_synthetic_ply(path: Path, points: list[tuple[float, float, float]]) -> None:
    dtype = np.dtype(
        [
            ("x", "<f4"),
            ("y", "<f4"),
            ("z", "<f4"),
            ("f_dc_0", "<f4"),
            ("f_dc_1", "<f4"),
            ("f_dc_2", "<f4"),
            ("opacity", "<f4"),
        ]
    )
    arr = np.zeros(len(points), dtype=dtype)
    for idx, (x, y, z) in enumerate(points):
        arr[idx]["x"] = x
        arr[idx]["y"] = y
        arr[idx]["z"] = z
        arr[idx]["opacity"] = 1.0
    PlyData([PlyElement.describe(arr, "vertex")], text=False).write(str(path))


def test_rtx_4050_6gb_command_flags(tmp_path: Path) -> None:
    process_cmd = build_process_data_command(tmp_path / "walk.mp4", tmp_path / "data")
    assert process_cmd[:3] == ["ns-process-data", "video", "--data"]
    assert "--num-frames-target" in process_cmd
    assert "130" in process_cmd

    train_cmd = build_splatfacto_train_command(tmp_path / "data", tmp_path / "out")
    assert train_cmd[:2] == ["ns-train", "splatfacto"]
    assert "--max-num-iterations" in train_cmd
    assert "15000" in train_cmd
    assert "--pipeline.datamanager.cache-images" in train_cmd
    assert "cpu" in train_cmd
    assert "--pipeline.datamanager.cache-images-type" in train_cmd
    assert "uint8" in train_cmd
    assert "--pipeline.model.cull-alpha-thresh" in train_cmd
    assert "0.005" in train_cmd
    assert "--pipeline.model.stop-split-at" in train_cmd
    assert "--pipeline.model.use-scale-regularization" in train_cmd
    assert "True" in train_cmd
    assert "--vis" in train_cmd
    assert "viewer_legacy" in train_cmd
    assert "--viewer.quit-on-train-completion" in train_cmd
    assert "--pipeline.datamanager.camera-res-scale-factor" not in train_cmd

    scaled_cmd = build_splatfacto_train_command(tmp_path / "data", tmp_path / "out", camera_res_scale_factor=0.6667)
    assert "--pipeline.datamanager.camera-res-scale-factor" in scaled_cmd
    assert "0.6667" in scaled_cmd

    export_cmd = build_export_splat_command(tmp_path / "config.yml", tmp_path / "export")
    assert export_cmd[:2] == ["ns-export", "gaussian-splat"]


def test_ply_outlier_pruning_and_object_carve(tmp_path: Path) -> None:
    rng = np.random.default_rng(7)
    inliers = [(float(x), float(y), float(z)) for x, y, z in rng.uniform(-2.0, 2.0, size=(300, 3))]
    outliers = [(500.0, 500.0, 500.0), (-420.0, 220.0, 900.0), (0.0, 120.0, -300.0)]
    raw_ply = tmp_path / "raw.ply"
    pruned_ply = tmp_path / "pruned.ply"
    _write_synthetic_ply(raw_ply, inliers + outliers)

    res = prune_ply_outliers(raw_ply, pruned_ply)
    assert res.total_before == 303
    assert res.removed_count == 3
    assert res.total_after == 300

    shell_ply = tmp_path / "shell.ply"
    obj_ply = tmp_path / "bed.ply"
    carve = carve_object_splat(
        pruned_ply,
        shell_ply,
        obj_ply,
        min_xyz=(0.0, -2.5, 0.0),
        max_xyz=(2.5, 2.5, 2.5),
    )
    assert carve.carved_count + carve.remaining_shell_count == 300
    assert carve.carved_count > 0
    assert carve.remaining_shell_count > 0


def test_job_state_transitions_and_mock_artifacts(tmp_path: Path) -> None:
    app = create_app(workspace_root=tmp_path, mock_mode=True)
    client = TestClient(app)

    create_resp = client.post(
        "/api/v1/reconstruct-3dgs",
        data={
            "project_id": "proj-bedroom-1",
            "room_length_m": "4.2",
            "room_width_m": "3.6",
            "ceiling_height_m": "2.7",
        },
        files={"video": ("room_walk.mp4", b"fake-mp4-bytes", "video/mp4")},
    )
    assert create_resp.status_code == 200
    body = create_resp.json()
    job_id = body["job_id"]
    assert body["status"] == "created"
    assert body["mock_mode"] is True

    final_status = None
    for _ in range(40):
        poll = client.get(f"/api/v1/jobs/{job_id}")
        assert poll.status_code == 200
        payload = poll.json()
        if payload["status"] in {"succeeded", "failed"}:
            final_status = payload
            break
        time.sleep(0.05)

    assert final_status is not None
    assert final_status["status"] == "succeeded"
    assert final_status["stage"] == "succeeded"
    assert final_status["pruned_gaussian_count"] > 100
    assert final_status["splat_asset_url"].endswith("/artifacts/proj-bedroom-1/room_pruned.ply")

    artifact_resp = client.get("/artifacts/proj-bedroom-1/room_pruned.ply")
    assert artifact_resp.status_code == 200
    assert artifact_resp.headers.get("access-control-allow-origin") == "*"
    assert artifact_resp.headers.get("cross-origin-resource-policy") == "cross-origin"
    assert artifact_resp.content.startswith(b"ply\n")

    # Test object carving endpoint on generated room_pruned.ply
    carve_resp = client.post(
        "/api/v1/projects/proj-bedroom-1/carve-object",
        json={
            "object_id": "bed-main",
            "label": "My Bed",
            "category": "bed",
            "min_xyz": {"x": -2.2, "y": 0.1, "z": -1.9},
            "max_xyz": {"x": -0.3, "y": 1.1, "z": 0.4},
        },
    )
    assert carve_resp.status_code == 200
    carve_data = carve_resp.json()
    assert carve_data["carved_splat_count"] > 0
    assert carve_data["remaining_shell_count"] > 0


def test_gpu_pipeline_transitions_with_stub_runner(tmp_path: Path) -> None:
    recorded_cmds: list[list[str]] = []

    def fake_runner(cmd: list[str], on_line) -> int:
        recorded_cmds.append(cmd)
        if cmd[0] == "ns-train":
            out_dir = Path(cmd[cmd.index("--output-dir") + 1]) / "run"
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / "config.yml").write_text("pipeline: {}\n")
            on_line("Step 7500/15000")
        elif cmd[0] == "ns-export":
            exp_dir = Path(cmd[cmd.index("--output-dir") + 1])
            exp_dir.mkdir(parents=True, exist_ok=True)
            _write_synthetic_ply(exp_dir / "splat.ply", [(0.0, 0.0, 0.0), (1.0, 0.5, 1.0), (-1.0, 0.5, -1.0)])
        return 0

    manager = ReconstructionJobManager(workspace_root=tmp_path, default_mock_mode=False, runner=fake_runner)
    vid = tmp_path / "vid.mp4"
    vid.write_bytes(b"mp4")
    rec = manager.submit_job(
        project_id="proj-gpu",
        input_path=vid,
        bounds=type("B", (), {"room_length_m": 4.0, "room_width_m": 3.5, "ceiling_height_m": 2.6})(),
    )
    for _ in range(40):
        cur = manager.get_job(rec.job_id)
        if cur and cur.status in {"succeeded", "failed"}:
            break
        time.sleep(0.03)

    final_rec = manager.get_job(rec.job_id)
    assert final_rec is not None
    assert final_rec.status == "succeeded"
    assert [c[0] for c in recorded_cmds] == ["ns-process-data", "ns-train", "ns-export"]


def test_subprocess_env_prepends_active_python_bin(monkeypatch) -> None:
    import os
    import sys

    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    monkeypatch.delenv("CUDA_HOME", raising=False)
    monkeypatch.delenv("CC", raising=False)
    monkeypatch.delenv("CXX", raising=False)
    monkeypatch.delenv("MAX_JOBS", raising=False)
    monkeypatch.delenv("TORCH_COMPILE_DISABLE", raising=False)
    monkeypatch.delenv("PYTORCH_CUDA_ALLOC_CONF", raising=False)
    monkeypatch.delenv("TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD", raising=False)

    env = ReconstructionJobManager._build_subprocess_env()
    expected_bin = str(Path(os.path.abspath(sys.executable)).parent)
    assert env["PATH"].split(os.pathsep)[0] == expected_bin
    assert env["MAX_JOBS"] == "1"
    assert env["TORCH_COMPILE_DISABLE"] == "1"
    assert env["PYTORCH_CUDA_ALLOC_CONF"] == "expandable_segments:True"
    assert env["TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD"] == "1"


def test_camera_res_scale_factor_caps_high_res(tmp_path: Path) -> None:
    import json

    work_4k = tmp_path / "4k"
    work_4k.mkdir()
    (work_4k / "transforms.json").write_text(json.dumps({"w": 3840, "h": 2160, "frames": []}))
    assert ReconstructionJobManager._compute_camera_res_scale_factor(work_4k) == 0.3333

    work_720p = tmp_path / "720p"
    work_720p.mkdir()
    (work_720p / "transforms.json").write_text(json.dumps({"w": 1280, "h": 720, "frames": []}))
    assert ReconstructionJobManager._compute_camera_res_scale_factor(work_720p) == 1.0


def test_align_and_clean_room_ply_converts_zup_and_prunes_floaters(tmp_path: Path) -> None:
    from gpu_worker.ply_ops import align_and_clean_room_ply

    rng = np.random.default_rng(123)
    pts: list[tuple[float, float, float, float, float]] = []
    # Build a synthetic Nerfstudio Z-up room rotated 37 deg, offset, and scaled by 0.4x
    yaw = np.deg2rad(37.0)
    ca, sa = np.cos(yaw), np.sin(yaw)

    def add_pt(lx: float, ly: float, lz: float, op_logit: float = 2.5, scale_log: float = -4.6) -> None:
        rx = (lx * ca - ly * sa) * 0.4 + 0.8
        ry = (lx * sa + ly * ca) * 0.4 - 0.5
        rz = lz * 0.4 - 0.45
        pts.append((float(rx), float(ry), float(rz), op_logit, scale_log))

    # Floor (dense plane at lz = 0)
    for x in np.linspace(-2.1, 2.1, 20):
        for y in np.linspace(-1.8, 1.8, 18):
            add_pt(float(x), float(y), 0.0)
    # Four walls (0 < lz < 2.7)
    for x in np.linspace(-2.1, 2.1, 18):
        for z in np.linspace(0.2, 2.6, 10):
            add_pt(float(x), -1.8, float(z))
            add_pt(float(x), 1.8, float(z))
    for y in np.linspace(-1.8, 1.8, 16):
        for z in np.linspace(0.2, 2.6, 10):
            add_pt(-2.1, float(y), float(z))
            add_pt(2.1, float(y), float(z))

    # Add giant spiky exterior floaters and ultra-faint haze
    for _ in range(40):
        pts.append((float(rng.uniform(-4, 4)), float(rng.uniform(-4, 4)), float(rng.uniform(1.5, 4.0)), 0.0, float(np.log(0.4))))
        pts.append((0.0, 0.0, 0.0, -5.0, -4.6))

    dtype = np.dtype(
        [
            ("x", "<f4"),
            ("y", "<f4"),
            ("z", "<f4"),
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
    arr = np.zeros(len(pts), dtype=dtype)
    for idx, (x, y, z, op, sc) in enumerate(pts):
        arr[idx]["x"] = x
        arr[idx]["y"] = y
        arr[idx]["z"] = z
        arr[idx]["opacity"] = op
        arr[idx]["scale_0"] = sc
        arr[idx]["scale_1"] = sc
        arr[idx]["scale_2"] = sc
        arr[idx]["rot_0"] = 1.0

    raw_ply = tmp_path / "ns_raw.ply"
    out_ply = tmp_path / "room_aligned.ply"
    raw_doc = PlyData([PlyElement.describe(arr, "vertex")], text=False)
    raw_doc.comments = ["Vertical Axis: z"]
    raw_doc.write(str(raw_ply))

    res = align_and_clean_room_ply(
        raw_ply,
        out_ply,
        room_length_m=4.2,
        room_width_m=3.6,
        ceiling_height_m=2.7,
        source_up="z",
    )
    assert res.removed_count >= 80
    assert abs(res.scale_factor - 2.5) < 0.35
    assert abs(res.room_bounds_min[1]) < 0.2
    assert 2.2 <= res.room_bounds_max[1] <= 3.1

    aligned = PlyData.read(str(out_ply))
    assert "Vertical Axis: y" in aligned.comments
    assert "RoomForge Metric Y-Up" in aligned.comments
    v = aligned["vertex"].data
    assert abs(float(np.mean(v["x"]))) < 0.2
    assert abs(float(np.mean(v["z"]))) < 0.2

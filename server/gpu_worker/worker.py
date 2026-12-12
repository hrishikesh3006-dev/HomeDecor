from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
from typing import Callable, Optional
import uuid

from .commands import (
    DEFAULT_MAX_ITERATIONS,
    DEFAULT_NUM_FRAMES_TARGET,
    build_export_splat_command,
    build_process_data_command,
    build_splatfacto_train_command,
)
from .models import (
    CanonicalStatus,
    ReconstructionJobStatusResponse,
    ReconstructionStage,
    RoomMetricBounds,
)
from .ply_ops import align_and_clean_room_ply, generate_mock_room_ply, prune_ply_outliers

ITERATION_PATTERN = re.compile(r"(\d+)\s*/\s*(\d+)")


@dataclass
class JobRecord:
    job_id: str
    project_id: str
    input_path: Path
    bounds: RoomMetricBounds
    mock_mode: bool
    status: CanonicalStatus = "created"
    stage: ReconstructionStage = "queued"
    progress_percent: float = 0.0
    current_iteration: int = 0
    total_iterations: int = DEFAULT_MAX_ITERATIONS
    eta_seconds: Optional[int] = None
    splat_asset_url: Optional[str] = None
    shell_splat_asset_url: Optional[str] = None
    splat_format: Optional[str] = None
    pruned_gaussian_count: Optional[int] = None
    removed_outlier_count: Optional[int] = None
    quality_warning: Optional[str] = None
    logs: list[str] = field(default_factory=list)
    error_message: Optional[str] = None


class ReconstructionJobManager:
    """Manages local RTX 4050 3DGS jobs with sequential GPU execution and --mock support."""

    def __init__(
        self,
        workspace_root: Path,
        default_mock_mode: bool = False,
        runner: Optional[Callable[[list[str], Callable[[str], None]], int]] = None,
    ) -> None:
        self.workspace_root = Path(workspace_root)
        self.artifacts_root = self.workspace_root / "artifacts"
        self.jobs_root = self.workspace_root / "jobs"
        self.artifacts_root.mkdir(parents=True, exist_ok=True)
        self.jobs_root.mkdir(parents=True, exist_ok=True)
        self.default_mock_mode = default_mock_mode
        self._runner = runner or self._default_subprocess_runner
        self._jobs: dict[str, JobRecord] = {}
        self._lock = threading.Lock()
        # Only one heavy 6 GB VRAM Nerfstudio job executes at a time
        self._executor = ThreadPoolExecutor(max_workers=1)

    def submit_job(
        self,
        project_id: str,
        input_path: Path,
        bounds: RoomMetricBounds,
        mock_override: Optional[bool] = None,
    ) -> JobRecord:
        job_id = f"3dgs-{uuid.uuid4().hex[:12]}"
        use_mock = self.default_mock_mode if mock_override is None else mock_override
        record = JobRecord(
            job_id=job_id,
            project_id=project_id,
            input_path=input_path,
            bounds=bounds,
            mock_mode=use_mock,
            status="created",
            stage="queued",
            progress_percent=0.0,
            logs=[f"Queued 3DGS reconstruction job {job_id} for project {project_id}."],
        )
        with self._lock:
            self._jobs[job_id] = record
        self._executor.submit(self._run_job, job_id)
        return record

    def get_job(self, job_id: str) -> Optional[JobRecord]:
        with self._lock:
            return self._jobs.get(job_id)

    def to_status_response(self, record: JobRecord, base_url: str = "") -> ReconstructionJobStatusResponse:
        with self._lock:
            prefix = base_url.rstrip("/")
            splat_url = f"{prefix}{record.splat_asset_url}" if record.splat_asset_url and prefix else record.splat_asset_url
            shell_url = (
                f"{prefix}{record.shell_splat_asset_url}"
                if record.shell_splat_asset_url and prefix
                else record.shell_splat_asset_url
            )
            return ReconstructionJobStatusResponse(
                job_id=record.job_id,
                project_id=record.project_id,
                status=record.status,
                stage=record.stage,
                progress_percent=record.progress_percent,
                current_iteration=record.current_iteration,
                total_iterations=record.total_iterations,
                eta_seconds=record.eta_seconds,
                splat_asset_url=splat_url,
                shell_splat_asset_url=shell_url,
                splat_format=record.splat_format,
                pruned_gaussian_count=record.pruned_gaussian_count,
                removed_outlier_count=record.removed_outlier_count,
                quality_warning=record.quality_warning,
                logs=list(record.logs[-50:]),
                error_message=record.error_message,
            )

    def _update(
        self,
        job_id: str,
        *,
        status: Optional[CanonicalStatus] = None,
        stage: Optional[ReconstructionStage] = None,
        progress_percent: Optional[float] = None,
        current_iteration: Optional[int] = None,
        eta_seconds: Optional[int] = None,
        log_line: Optional[str] = None,
        error_message: Optional[str] = None,
    ) -> None:
        with self._lock:
            rec = self._jobs[job_id]
            if status is not None:
                rec.status = status
            if stage is not None:
                rec.stage = stage
            if progress_percent is not None:
                rec.progress_percent = round(min(max(progress_percent, 0.0), 100.0), 1)
            if current_iteration is not None:
                rec.current_iteration = current_iteration
            if eta_seconds is not None:
                rec.eta_seconds = eta_seconds
            if log_line:
                rec.logs.append(log_line)
            if error_message is not None:
                rec.error_message = error_message

    def _run_job(self, job_id: str) -> None:
        record = self.get_job(job_id)
        if record is None:
            return

        if record.mock_mode:
            self._run_mock_pipeline(record)
            return

        self._run_gpu_pipeline(record)

    def _run_mock_pipeline(self, record: JobRecord) -> None:
        job_id = record.job_id
        project_artifacts = self.artifacts_root / record.project_id
        project_artifacts.mkdir(parents=True, exist_ok=True)
        raw_ply = project_artifacts / f"{job_id}_raw.ply"
        pruned_ply = project_artifacts / "room_pruned.ply"

        try:
            self._update(
                job_id,
                status="processing",
                stage="extracting_frames",
                progress_percent=12.0,
                eta_seconds=3,
                log_line="[mock] Extracting sharp keyframes (target 130 frames).",
            )
            time.sleep(0.05)

            self._update(
                job_id,
                stage="colmap_sfm",
                progress_percent=30.0,
                eta_seconds=2,
                log_line="[mock] Estimating camera poses with single-camera intrinsics.",
            )
            time.sleep(0.05)

            self._update(
                job_id,
                stage="training_splatfacto",
                progress_percent=65.0,
                current_iteration=DEFAULT_MAX_ITERATIONS,
                eta_seconds=1,
                log_line="[mock] Running RTX 4050 6 GB VRAM splatfacto preset (15,000 iters).",
            )
            generate_mock_room_ply(
                raw_ply,
                room_length_m=record.bounds.room_length_m,
                room_width_m=record.bounds.room_width_m,
                ceiling_height_m=record.bounds.ceiling_height_m,
            )

            self._update(
                job_id,
                stage="pruning_outliers",
                progress_percent=90.0,
                eta_seconds=0,
                log_line="[mock] Pruning stray Gaussian outliers outside dense room volume.",
            )
            prune_res = prune_ply_outliers(raw_ply, pruned_ply)

            with self._lock:
                rec = self._jobs[job_id]
                rec.status = "succeeded"
                rec.stage = "succeeded"
                rec.progress_percent = 100.0
                rec.eta_seconds = 0
                rec.splat_asset_url = f"/artifacts/{record.project_id}/room_pruned.ply"
                rec.splat_format = "ply"
                rec.pruned_gaussian_count = prune_res.total_after
                rec.removed_outlier_count = prune_res.removed_count
                rec.logs.append(
                    f"[mock] Completed: {prune_res.total_after} Gaussians kept, {prune_res.removed_count} pruned."
                )
        except Exception as exc:
            self._update(
                job_id,
                status="failed",
                stage="failed",
                error_message=str(exc),
                log_line=f"[mock] Failed: {exc}",
            )

    def _run_gpu_pipeline(self, record: JobRecord) -> None:
        job_id = record.job_id
        work_dir = self.jobs_root / job_id / "nerfstudio_data"
        train_dir = self.jobs_root / job_id / "outputs"
        export_dir = self.jobs_root / job_id / "export"
        project_artifacts = self.artifacts_root / record.project_id
        work_dir.mkdir(parents=True, exist_ok=True)
        train_dir.mkdir(parents=True, exist_ok=True)
        export_dir.mkdir(parents=True, exist_ok=True)
        project_artifacts.mkdir(parents=True, exist_ok=True)

        try:
            is_images = record.input_path.is_dir()
            self._update(
                job_id,
                status="processing",
                stage="extracting_frames",
                progress_percent=8.0,
                log_line="Running ns-process-data (frame extraction & COLMAP SfM).",
            )
            process_cmd = build_process_data_command(
                record.input_path,
                work_dir,
                num_frames_target=DEFAULT_NUM_FRAMES_TARGET,
                is_images_dir=is_images,
            )

            def on_process_line(line: str) -> None:
                if "colmap" in line.lower() or "feature" in line.lower() or "mapper" in line.lower():
                    self._update(job_id, stage="colmap_sfm", progress_percent=22.0, log_line=line)
                else:
                    self._update(job_id, log_line=line)

            rc = self._runner(process_cmd, on_process_line)
            if rc != 0:
                raise RuntimeError(f"ns-process-data failed with exit code {rc}")

            camera_res_scale = self._compute_camera_res_scale_factor(work_dir)
            scale_note = (
                f" (rescaling frames by {camera_res_scale:.2f}x for 6 GB VRAM)"
                if camera_res_scale < 1.0
                else ""
            )
            self._update(
                job_id,
                stage="training_splatfacto",
                progress_percent=35.0,
                log_line=f"Starting RTX 4050 6 GB VRAM splatfacto training{scale_note}.",
            )
            train_cmd = build_splatfacto_train_command(
                work_dir,
                train_dir,
                DEFAULT_MAX_ITERATIONS,
                camera_res_scale_factor=camera_res_scale,
            )

            def on_train_line(line: str) -> None:
                match = ITERATION_PATTERN.search(line)
                if match:
                    step = int(match.group(1))
                    total = max(int(match.group(2)), 1)
                    pct = 35.0 + (step / total) * 50.0
                    self._update(
                        job_id,
                        progress_percent=pct,
                        current_iteration=step,
                        log_line=line,
                    )
                else:
                    self._update(job_id, log_line=line)

            rc = self._runner(train_cmd, on_train_line)
            if rc != 0:
                raise RuntimeError(f"ns-train splatfacto failed with exit code {rc}")

            configs = sorted(train_dir.rglob("config.yml"), key=lambda p: p.stat().st_mtime, reverse=True)
            if not configs:
                raise RuntimeError("Could not locate trained Nerfstudio config.yml after training.")

            self._update(
                job_id,
                stage="exporting_ply",
                progress_percent=88.0,
                log_line=f"Exporting Gaussian splat from {configs[0].name}.",
            )
            export_cmd = build_export_splat_command(configs[0], export_dir)
            rc = self._runner(export_cmd, lambda line: self._update(job_id, log_line=line))
            if rc != 0:
                raise RuntimeError(f"ns-export gaussian-splat failed with exit code {rc}")

            exported_plys = sorted(export_dir.rglob("*.ply"), key=lambda p: p.stat().st_mtime, reverse=True)
            if not exported_plys:
                raise RuntimeError("ns-export succeeded but produced no .ply file.")

            self._update(
                job_id,
                stage="pruning_outliers",
                progress_percent=94.0,
                log_line="Pruning floaters and auto-aligning room to metric Y-up walkthrough space.",
            )
            pruned_ply = project_artifacts / "room_pruned.ply"
            align_res = align_and_clean_room_ply(
                exported_plys[0],
                pruned_ply,
                room_length_m=record.bounds.room_length_m,
                room_width_m=record.bounds.room_width_m,
                ceiling_height_m=record.bounds.ceiling_height_m,
                source_up="z",
            )

            with self._lock:
                rec = self._jobs[job_id]
                rec.status = "succeeded"
                rec.stage = "succeeded"
                rec.progress_percent = 100.0
                rec.eta_seconds = 0
                rec.splat_asset_url = f"/artifacts/{record.project_id}/room_pruned.ply"
                rec.splat_format = "ply"
                rec.pruned_gaussian_count = align_res.total_after
                rec.removed_outlier_count = align_res.removed_count
                rec.logs.append(
                    f"Reconstruction complete: {align_res.total_after} Gaussians kept, "
                    f"{align_res.removed_count} floaters pruned "
                    f"(auto-aligned yaw {align_res.yaw_degrees:.1f} deg, scale {align_res.scale_factor:.2f}x)."
                )
        except Exception as exc:
            self._update(
                job_id,
                status="failed",
                stage="failed",
                error_message=str(exc),
                log_line=f"GPU pipeline failed: {exc}",
            )
        finally:
            if os.environ.get("ROOMFORGE_KEEP_JOB_FILES") != "1":
                shutil.rmtree(self.jobs_root / job_id, ignore_errors=True)

    @staticmethod
    def _compute_camera_res_scale_factor(work_dir: Path, max_long_edge_px: int = 1280) -> float:
        """Cap training frame long edge to keep 6 GB VRAM and pinned RAM bounded on 1080p/4K videos."""
        transforms_path = work_dir / "transforms.json"
        w = h = None
        if transforms_path.is_file():
            try:
                meta = json.loads(transforms_path.read_text())
                w = meta.get("w")
                h = meta.get("h")
                if (not w or not h) and isinstance(meta.get("frames"), list) and meta["frames"]:
                    first = meta["frames"][0]
                    w = first.get("w")
                    h = first.get("h")
            except Exception:
                w = h = None

        if not w or not h:
            images_dir = work_dir / "images"
            if images_dir.is_dir():
                try:
                    from PIL import Image

                    first_img = next((p for p in sorted(images_dir.iterdir()) if p.is_file()), None)
                    if first_img is not None:
                        with Image.open(first_img) as img:
                            w, h = img.size
                except Exception:
                    w = h = None

        if not w or not h:
            return 1.0
        long_edge = max(int(w), int(h))
        if long_edge <= max_long_edge_px:
            return 1.0
        return max(0.25, round(max_long_edge_px / long_edge, 4))

    @staticmethod
    def _build_subprocess_env() -> dict[str, str]:
        """Ensure child CLI tools (ns-*, colmap, ffmpeg, nvcc, gcc 13) resolve inside the active Python env."""
        env = os.environ.copy()
        env_bin = Path(os.path.abspath(sys.executable)).parent
        bin_str = str(env_bin)
        path_parts = [p for p in env.get("PATH", "").split(os.pathsep) if p]
        if bin_str not in path_parts:
            env["PATH"] = os.pathsep.join([bin_str, *path_parts])

        if (env_bin / "nvcc").exists():
            env["CUDA_HOME"] = str(env_bin.parent)
        if (env_bin / "gcc").exists():
            env["CC"] = str(env_bin / "gcc")
        if (env_bin / "g++").exists():
            env["CXX"] = str(env_bin / "g++")

        # Prevent gsplat/PyTorch JIT CUDA compilation from spawning 10+ parallel nvcc/cudafe++
        # processes that exhaust 15 GB host RAM and freeze the desktop.
        env.setdefault("MAX_JOBS", "1")
        # Disable torch.compile Inductor worker pool (~12 python3.11 workers / ~3.6 GB RAM)
        # for lightweight ops like get_viewmat in splatfacto.
        env.setdefault("TORCH_COMPILE_DISABLE", "1")
        env.setdefault("TORCHINDUCTOR_COMPILE_THREADS", "1")
        # Reduce CUDA allocator fragmentation on 6 GB VRAM GPUs during Gaussian densification.
        env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
        # Nerfstudio 1.1.5 loads checkpoints without weights_only=False on PyTorch 2.6+.
        env.setdefault("TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD", "1")
        # Bound CPU thread pools so the desktop UI remains responsive.
        env.setdefault("OMP_NUM_THREADS", "4")
        env.setdefault("MKL_NUM_THREADS", "4")
        return env

    @classmethod
    def _default_subprocess_runner(cls, cmd: list[str], on_line: Callable[[str], None]) -> int:
        process = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=cls._build_subprocess_env(),
        )
        try:
            os.setpriority(os.PRIO_PROCESS, process.pid, 10)
        except (AttributeError, OSError):
            pass
        assert process.stdout is not None
        for raw_line in process.stdout:
            line = raw_line.strip()
            if line:
                on_line(line)
        return process.wait()

from __future__ import annotations

from pathlib import Path


DEFAULT_NUM_FRAMES_TARGET = 130
DEFAULT_MAX_ITERATIONS = 15000


def build_process_data_command(
    video_path: str | Path,
    work_dir: str | Path,
    num_frames_target: int = DEFAULT_NUM_FRAMES_TARGET,
    is_images_dir: bool = False,
) -> list[str]:
    """Build ns-process-data command tuned for steady frame coverage."""
    source_type = "images" if is_images_dir else "video"
    return [
        "ns-process-data",
        source_type,
        "--data",
        str(video_path),
        "--output-dir",
        str(work_dir),
        "--num-frames-target",
        str(num_frames_target),
        "--matching-method",
        "exhaustive",
    ]


def build_splatfacto_train_command(
    work_dir: str | Path,
    output_dir: str | Path,
    max_num_iterations: int = DEFAULT_MAX_ITERATIONS,
    camera_res_scale_factor: float = 1.0,
) -> list[str]:
    """Build ns-train splatfacto command tuned for RTX 4050 6 GB VRAM."""
    stop_split_at = min(10000, max(1000, int(max_num_iterations * 0.67)))
    cmd = [
        "ns-train",
        "splatfacto",
        "--data",
        str(work_dir),
        "--output-dir",
        str(output_dir),
        "--max-num-iterations",
        str(max_num_iterations),
        "--steps-per-save",
        "5000",
        "--pipeline.datamanager.cache-images",
        "cpu",
        "--pipeline.datamanager.cache-images-type",
        "uint8",
        "--pipeline.model.cull-alpha-thresh",
        "0.005",
        "--pipeline.model.sh-degree",
        "2",
        "--pipeline.model.stop-split-at",
        str(stop_split_at),
        "--pipeline.model.use-scale-regularization",
        "True",
        "--vis",
        "viewer_legacy",
        "--viewer.quit-on-train-completion",
        "True",
    ]
    if camera_res_scale_factor < 1.0:
        cmd.extend(["--pipeline.datamanager.camera-res-scale-factor", f"{camera_res_scale_factor:.4f}"])
    return cmd


def build_export_splat_command(
    config_path: str | Path,
    export_dir: str | Path,
) -> list[str]:
    """Build ns-export gaussian-splat command to emit standard .ply splats."""
    return [
        "ns-export",
        "gaussian-splat",
        "--load-config",
        str(config_path),
        "--output-dir",
        str(export_dir),
    ]

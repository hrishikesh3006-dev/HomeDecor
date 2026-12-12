from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
from typing import Optional
import zipfile

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
import uvicorn

from .models import (
    CarveObjectRequest,
    CarveObjectResponse,
    ReconstructJobCreatedResponse,
    ReconstructionJobStatusResponse,
    RoomMetricBounds,
)
from .ply_ops import carve_object_splat
from .worker import ReconstructionJobManager


def create_app(
    workspace_root: Optional[Path] = None,
    mock_mode: Optional[bool] = None,
) -> FastAPI:
    resolved_root = Path(
        workspace_root or os.environ.get("ROOMFORGE_GPU_WORKDIR", "/tmp/roomforge_gpu_worker")
    )
    resolved_mock = (
        mock_mode
        if mock_mode is not None
        else os.environ.get("ROOMFORGE_GPU_MOCK", "0") == "1"
    )

    manager = ReconstructionJobManager(
        workspace_root=resolved_root,
        default_mock_mode=resolved_mock,
    )

    app = FastAPI(title="RoomForge Local 3DGS GPU Worker", version="1.0.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.job_manager = manager

    @app.get("/health")
    def health() -> dict[str, object]:
        return {"ok": True, "mock_mode": manager.default_mock_mode}

    @app.post("/api/v1/reconstruct-3dgs", response_model=ReconstructJobCreatedResponse)
    async def reconstruct_3dgs(
        project_id: str = Form(...),
        room_length_m: float = Form(...),
        room_width_m: float = Form(...),
        ceiling_height_m: float = Form(...),
        mock: Optional[bool] = Form(default=None),
        video: UploadFile = File(...),
    ) -> ReconstructJobCreatedResponse:
        safe_project = _sanitize_segment(project_id)
        bounds = RoomMetricBounds(
            room_length_m=room_length_m,
            room_width_m=room_width_m,
            ceiling_height_m=ceiling_height_m,
        )

        upload_dir = manager.jobs_root / "uploads" / safe_project
        upload_dir.mkdir(parents=True, exist_ok=True)
        filename = Path(video.filename or "walkthrough.mp4").name
        dest_path = upload_dir / filename
        with dest_path.open("wb") as out:
            shutil.copyfileobj(video.file, out)

        input_path = dest_path
        if dest_path.suffix.lower() == ".zip":
            frames_dir = upload_dir / f"{dest_path.stem}_frames"
            frames_dir.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(dest_path, "r") as zf:
                zf.extractall(frames_dir)
            input_path = frames_dir

        record = manager.submit_job(
            project_id=safe_project,
            input_path=input_path,
            bounds=bounds,
            mock_override=mock,
        )
        return ReconstructJobCreatedResponse(
            job_id=record.job_id,
            project_id=record.project_id,
            status=record.status,
            stage=record.stage,
            mock_mode=record.mock_mode,
        )

    @app.get("/api/v1/jobs/{job_id}", response_model=ReconstructionJobStatusResponse)
    def get_job_status(job_id: str, request: Request) -> ReconstructionJobStatusResponse:
        record = manager.get_job(job_id)
        if record is None:
            raise HTTPException(status_code=404, detail=f"Job {job_id} not found")
        base_url = str(request.base_url).rstrip("/")
        return manager.to_status_response(record, base_url=base_url)

    @app.post("/api/v1/projects/{project_id}/carve-object", response_model=CarveObjectResponse)
    def carve_object(
        project_id: str,
        payload: CarveObjectRequest,
        request: Request,
    ) -> CarveObjectResponse:
        safe_project = _sanitize_segment(project_id)
        safe_obj = _sanitize_segment(payload.object_id)
        project_dir = manager.artifacts_root / safe_project
        source_ply = project_dir / Path(payload.source_ply).name
        if not source_ply.exists():
            raise HTTPException(status_code=404, detail="Source room PLY not found")

        shell_ply = project_dir / "room_shell.ply"
        object_ply = project_dir / f"object_{safe_obj}.ply"

        res = carve_object_splat(
            input_ply=source_ply,
            shell_output_ply=shell_ply,
            object_output_ply=object_ply,
            min_xyz=(payload.min_xyz.x, payload.min_xyz.y, payload.min_xyz.z),
            max_xyz=(payload.max_xyz.x, payload.max_xyz.y, payload.max_xyz.z),
        )
        base_url = str(request.base_url).rstrip("/")
        return CarveObjectResponse(
            object_id=safe_obj,
            object_splat_url=f"{base_url}/artifacts/{safe_project}/{object_ply.name}",
            shell_splat_url=f"{base_url}/artifacts/{safe_project}/{shell_ply.name}",
            carved_splat_count=res.carved_count,
            remaining_shell_count=res.remaining_shell_count,
        )

    @app.get("/artifacts/{project_id}/{filename}")
    def get_artifact(project_id: str, filename: str) -> FileResponse:
        safe_project = _sanitize_segment(project_id)
        safe_name = Path(filename).name
        artifact_path = (manager.artifacts_root / safe_project / safe_name).resolve()
        expected_root = (manager.artifacts_root / safe_project).resolve()
        if not str(artifact_path).startswith(str(expected_root)) or not artifact_path.is_file():
            raise HTTPException(status_code=404, detail="Artifact not found")

        media_type = (
            "application/octet-stream"
            if artifact_path.suffix.lower() in {".ply", ".splat", ".ksplat"}
            else "application/octet-stream"
        )
        return FileResponse(
            path=artifact_path,
            media_type=media_type,
            headers={
                "Access-Control-Allow-Origin": "*",
                "Cross-Origin-Resource-Policy": "cross-origin",
            },
        )

    return app


def _sanitize_segment(value: str) -> str:
    cleaned = "".join(ch for ch in value if ch.isalnum() or ch in {"-", "_"})
    if not cleaned:
        raise HTTPException(status_code=400, detail="Invalid identifier")
    return cleaned


def main() -> None:
    parser = argparse.ArgumentParser(description="RoomForge Local 3DGS GPU Worker")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--mock", action="store_true", help="Enable mock .ply generation mode")
    parser.add_argument("--workdir", default="/tmp/roomforge_gpu_worker")
    args = parser.parse_args()

    app = create_app(workspace_root=Path(args.workdir), mock_mode=args.mock)
    uvicorn.run(app, host=args.host, port=args.port)


if __name__ == "__main__":
    main()

from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field

CanonicalStatus = Literal[
    "created",
    "uploading",
    "processing",
    "review_required",
    "succeeded",
    "failed",
    "timeout",
    "cancelled",
    "retrying",
]

ReconstructionStage = Literal[
    "queued",
    "extracting_frames",
    "colmap_sfm",
    "training_splatfacto",
    "exporting_ply",
    "pruning_outliers",
    "succeeded",
    "failed",
]


class RoomMetricBounds(BaseModel):
    room_length_m: float = Field(gt=0.5, le=50.0)
    room_width_m: float = Field(gt=0.5, le=50.0)
    ceiling_height_m: float = Field(gt=1.5, le=12.0)


class Vector3Snake(BaseModel):
    x: float
    y: float
    z: float


class CarveObjectRequest(BaseModel):
    object_id: str
    label: str
    category: str = "furniture"
    source_ply: str = "room_pruned.ply"
    min_xyz: Vector3Snake
    max_xyz: Vector3Snake


class CarveObjectResponse(BaseModel):
    object_id: str
    object_splat_url: str
    shell_splat_url: str
    carved_splat_count: int
    remaining_shell_count: int


class ReconstructJobCreatedResponse(BaseModel):
    job_id: str
    project_id: str
    status: CanonicalStatus
    stage: ReconstructionStage
    mock_mode: bool


class ReconstructionJobStatusResponse(BaseModel):
    job_id: str
    project_id: str
    status: CanonicalStatus
    stage: ReconstructionStage
    progress_percent: float
    current_iteration: int = 0
    total_iterations: int = 15000
    eta_seconds: Optional[int] = None
    splat_asset_url: Optional[str] = None
    shell_splat_asset_url: Optional[str] = None
    splat_format: Optional[str] = None
    pruned_gaussian_count: Optional[int] = None
    removed_outlier_count: Optional[int] = None
    quality_warning: Optional[str] = None
    logs: list[str] = Field(default_factory=list)
    error_message: Optional[str] = None

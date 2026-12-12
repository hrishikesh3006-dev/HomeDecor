import { doc, getDoc, getFirestore, serverTimestamp, setDoc } from 'firebase/firestore'

import {
  defaultSplatCalibrationTransform,
  splatCalibrationFromSnakeCase,
  splatCalibrationToSnakeCase,
  splatSceneFromSnakeCase,
  splatSceneToSnakeCase,
  type CanonicalReconstructionStatus,
  type ReconstructionMode,
  type SnakeCaseSplatSceneDocument,
  type SplatCalibrationTransform,
  type SplatScenePayload,
} from '../../../../packages/spatialContracts.ts'
import { roomForgeFirebaseApp } from '../../firebase/config'

export type GpuReconstructionJobStatus = {
  job_id: string
  project_id: string
  status: CanonicalReconstructionStatus
  stage:
    | 'queued'
    | 'extracting_frames'
    | 'colmap_sfm'
    | 'training_splatfacto'
    | 'exporting_ply'
    | 'pruning_outliers'
    | 'succeeded'
    | 'failed'
  progress_percent: number
  current_iteration: number
  total_iterations: number
  eta_seconds?: number | null
  splat_asset_url?: string | null
  shell_splat_asset_url?: string | null
  splat_format?: 'ply' | 'splat' | 'ksplat' | null
  pruned_gaussian_count?: number | null
  removed_outlier_count?: number | null
  quality_warning?: string | null
  logs: string[]
  error_message?: string | null
}

export type WalkthroughVideoCheckResult = {
  valid: boolean
  durationSeconds?: number
  widthPx?: number
  heightPx?: number
  warnings: string[]
}

export function gpuWorkerBaseUrl(): string {
  const configured = import.meta.env.VITE_ROOMFORGE_GPU_WORKER_URL as string | undefined
  return (configured?.trim() || 'http://127.0.0.1:8000').replace(/\/+$/, '')
}

export async function validateWalkthroughVideoFile(
  file: File,
): Promise<WalkthroughVideoCheckResult> {
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.zip')) {
    return { valid: true, warnings: ['Frame archive selected (.zip). Ensure 75%+ frame overlap.'] }
  }
  if (!file.type.startsWith('video/') && !lower.endsWith('.mp4') && !lower.endsWith('.mov')) {
    return {
      valid: false,
      warnings: ['Select an .mp4, .mov walkthrough video, or a .zip of overlapping frames.'],
    }
  }
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { valid: true, warnings: [] }
  }

  return new Promise((resolve) => {
    const video = document.createElement('video')
    const objectUrl = URL.createObjectURL(file)
    video.preload = 'metadata'
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : undefined
      const width = video.videoWidth || undefined
      const height = video.videoHeight || undefined
      URL.revokeObjectURL(objectUrl)
      const warnings: string[] = []
      if (duration !== undefined && duration < 15) {
        warnings.push(`Clip is short (${duration.toFixed(1)} s); 30–45 s slow panning works best.`)
      } else if (duration !== undefined && duration > 120) {
        warnings.push(`Clip is long (${duration.toFixed(0)} s); consider trimming to 30–45 s.`)
      }
      if (height !== undefined && height < 720) {
        warnings.push(`Resolution is ${width ?? '?'}x${height}; 1080p is recommended for crisp splats.`)
      }
      resolve({ valid: true, durationSeconds: duration, widthPx: width, heightPx: height, warnings })
    }
    video.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      resolve({
        valid: true,
        warnings: ['Could not read video metadata in browser; worker will inspect frames directly.'],
      })
    }
    video.src = objectUrl
  })
}

export async function startGpu3dgsReconstruction(options: {
  projectId: string
  file: File
  roomLengthM: number
  roomWidthM: number
  ceilingHeightM: number
  mock?: boolean
}): Promise<{ job_id: string; project_id: string; status: CanonicalReconstructionStatus; mock_mode: boolean }> {
  const form = new FormData()
  form.append('project_id', options.projectId)
  form.append('room_length_m', String(options.roomLengthM))
  form.append('room_width_m', String(options.roomWidthM))
  form.append('ceiling_height_m', String(options.ceilingHeightM))
  if (options.mock !== undefined) {
    form.append('mock', String(options.mock))
  }
  form.append('video', options.file)

  const response = await fetch(`${gpuWorkerBaseUrl()}/api/v1/reconstruct-3dgs`, {
    method: 'POST',
    body: form,
  })
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`GPU worker rejected upload (${response.status}): ${text}`)
  }
  return response.json()
}

export async function fetchGpu3dgsJobStatus(jobId: string): Promise<GpuReconstructionJobStatus> {
  const response = await fetch(`${gpuWorkerBaseUrl()}/api/v1/jobs/${encodeURIComponent(jobId)}`)
  if (!response.ok) {
    throw new Error(`Failed to poll GPU worker job (${response.status})`)
  }
  return response.json()
}

const LOCAL_SPLAT_STORAGE_PREFIX = 'roomforge.splat.scene.'

export function saveLocalProjectSplatScene(projectId: string, scene: SplatScenePayload): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return
  }
  const snakeDoc = splatSceneToSnakeCase(scene)
  window.localStorage.setItem(`${LOCAL_SPLAT_STORAGE_PREFIX}${projectId}`, JSON.stringify(snakeDoc))
}

export function loadLocalProjectSplatScene(projectId: string): SplatScenePayload | null {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null
  }
  const raw = window.localStorage.getItem(`${LOCAL_SPLAT_STORAGE_PREFIX}${projectId}`)
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as SnakeCaseSplatSceneDocument
    return splatSceneFromSnakeCase(parsed)
  } catch {
    return null
  }
}

export async function saveProjectSplatSceneToFirestore(options: {
  projectId: string
  ownerUid: string
  scene: SplatScenePayload
}): Promise<void> {
  saveLocalProjectSplatScene(options.projectId, options.scene)

  const firestore = getFirestore(roomForgeFirebaseApp())
  const docRef = doc(firestore, 'projects', options.projectId, 'splat_scenes', 'latest')
  const snake = splatSceneToSnakeCase(options.scene)
  await setDoc(
    docRef,
    {
      scene_id: 'latest',
      project_id: options.projectId,
      owner_uid: options.ownerUid,
      splat_asset_url: snake.splat_asset_url,
      ...(snake.shell_splat_asset_url ? { shell_splat_asset_url: snake.shell_splat_asset_url } : {}),
      ...(snake.splat_format ? { splat_format: snake.splat_format } : {}),
      reconstruction_mode: snake.reconstruction_mode,
      splat_calibration_transform: splatCalibrationToSnakeCase(options.scene.splatCalibrationTransform),
      ...(snake.capture_video_url ? { capture_video_url: snake.capture_video_url } : {}),
      updated_at: serverTimestamp(),
      schema_version: 1,
    },
    { merge: true },
  )
}

export async function loadProjectSplatScene(
  projectId: string,
  firebaseConfigured: boolean,
): Promise<SplatScenePayload | null> {
  const local = loadLocalProjectSplatScene(projectId)
  if (!firebaseConfigured) {
    return local
  }
  try {
    const firestore = getFirestore(roomForgeFirebaseApp())
    const snap = await getDoc(doc(firestore, 'projects', projectId, 'splat_scenes', 'latest'))
    if (!snap.exists()) {
      return local
    }
    const data = snap.data()
    if (typeof data.splat_asset_url !== 'string' || data.splat_asset_url.length === 0) {
      return local
    }
    const mode: ReconstructionMode =
      data.reconstruction_mode === 'splat_immersive' ||
      data.reconstruction_mode === 'hybrid_overlay' ||
      data.reconstruction_mode === 'box_cad'
        ? data.reconstruction_mode
        : 'splat_immersive'
    const calibration: SplatCalibrationTransform = data.splat_calibration_transform
      ? splatCalibrationFromSnakeCase(data.splat_calibration_transform)
      : defaultSplatCalibrationTransform()
    return {
      splatAssetUrl: data.splat_asset_url,
      ...(typeof data.shell_splat_asset_url === 'string'
        ? { shellSplatAssetUrl: data.shell_splat_asset_url }
        : {}),
      ...(data.splat_format === 'ply' || data.splat_format === 'splat' || data.splat_format === 'ksplat'
        ? { splatFormat: data.splat_format }
        : {}),
      reconstructionMode: mode,
      splatCalibrationTransform: calibration,
      ...(typeof data.capture_video_url === 'string'
        ? { captureVideoUrl: data.capture_video_url }
        : {}),
    }
  } catch {
    return local
  }
}

export const CANONICAL_RECONSTRUCTION_STATUSES = [
  'created',
  'uploading',
  'processing',
  'review_required',
  'succeeded',
  'failed',
  'timeout',
  'cancelled',
  'retrying',
] as const

export type CanonicalReconstructionStatus = (typeof CANONICAL_RECONSTRUCTION_STATUSES)[number]

export const RECONSTRUCTION_MODES = [
  'box_cad',
  'splat_immersive',
  'hybrid_overlay',
] as const

export type ReconstructionMode = (typeof RECONSTRUCTION_MODES)[number]

export type SplatCoordinateSpace = 'colmap_raw' | 'meters'

export type Vector3Contract = {
  x: number
  y: number
  z: number
}

export type SplatCalibrationTransform = {
  coordinateSpace: 'meters'
  sourceCoordinateSpace: 'colmap_raw'
  /** Strictly uniform isotropic multiplier: 1 Three.js unit = 1.00 meter. */
  scale: number
  rotationEuler: Vector3Contract
  floorOffsetY: number
  translationMeters?: Vector3Contract
  floorLevelPointsRaw?: Vector3Contract[]
  rulerPointsRaw?: [Vector3Contract, Vector3Contract]
  rulerKnownDistanceMeters?: number
  calibratedAt?: string
  confirmedByUser: boolean
}

export type SplatCropBoundsRaw = {
  min: Vector3Contract
  max: Vector3Contract
}

export type OccludedFloorPatch = {
  centerMeters: Vector3Contract
  widthMeters: number
  depthMeters: number
  patchColorHex: string
  patchTextureUrl?: string
}

export type SegmentedSplatObject = {
  objectId: string
  label: string
  category: string
  splatUrl: string
  coverageScore: number
  coverageWarning?: string
  cropBoundsRaw?: SplatCropBoundsRaw
  originalCenterMeters: Vector3Contract
  currentPositionMeters: Vector3Contract
  rotationDegrees: number
  footprintSizeMeters: {
    widthMeters: number
    depthMeters: number
    heightMeters: number
  }
  fallbackMode: 'real_splat' | 'glb_substitute' | 'hidden'
  substituteAssetId?: string
  substituteVariantId?: string
  occludedPatchPlane?: OccludedFloorPatch
}

export type SplatScenePayload = {
  splatAssetUrl: string
  shellSplatAssetUrl?: string
  splatFormat?: 'ply' | 'splat' | 'ksplat'
  reconstructionMode: ReconstructionMode
  splatCalibrationTransform: SplatCalibrationTransform
  segmentedObjects?: SegmentedSplatObject[]
  captureVideoUrl?: string
  qualityStatus?: 'succeeded' | 'review_required' | 'failed'
  qualityReason?: string
}

export type SnakeCaseSplatCalibrationTransform = {
  coordinate_space: 'meters'
  source_coordinate_space: 'colmap_raw'
  scale: number
  rotation_euler: Vector3Contract
  floor_offset_y: number
  translation_meters?: Vector3Contract
  floor_level_points_raw?: Vector3Contract[]
  ruler_points_raw?: [Vector3Contract, Vector3Contract]
  ruler_known_distance_meters?: number
  calibrated_at?: string
  confirmed_by_user: boolean
}

export type SnakeCaseSegmentedSplatObject = {
  object_id: string
  label: string
  category: string
  splat_url: string
  coverage_score: number
  coverage_warning?: string
  crop_bounds_raw?: SplatCropBoundsRaw
  original_center_meters: Vector3Contract
  current_position_meters: Vector3Contract
  rotation_degrees: number
  footprint_size_meters: {
    width_meters: number
    depth_meters: number
    height_meters: number
  }
  fallback_mode: 'real_splat' | 'glb_substitute' | 'hidden'
  substitute_asset_id?: string
  substitute_variant_id?: string
  occluded_patch_plane?: {
    center_meters: Vector3Contract
    width_meters: number
    depth_meters: number
    patch_color_hex: string
    patch_texture_url?: string
  }
}

export type SnakeCaseSplatSceneDocument = {
  splat_asset_url: string
  shell_splat_asset_url?: string
  splat_format?: 'ply' | 'splat' | 'ksplat'
  reconstruction_mode: ReconstructionMode
  splat_calibration_transform: SnakeCaseSplatCalibrationTransform
  segmented_objects?: SnakeCaseSegmentedSplatObject[]
  capture_video_url?: string
  quality_status?: 'succeeded' | 'review_required' | 'failed'
  quality_reason?: string
}

export function defaultSplatCalibrationTransform(): SplatCalibrationTransform {
  return {
    coordinateSpace: 'meters',
    sourceCoordinateSpace: 'colmap_raw',
    scale: 1,
    rotationEuler: { x: 0, y: 0, z: 0 },
    floorOffsetY: 0,
    translationMeters: { x: 0, y: 0, z: 0 },
    confirmedByUser: false,
  }
}

export function isReconstructionMode(value: unknown): value is ReconstructionMode {
  return value === 'box_cad' || value === 'splat_immersive' || value === 'hybrid_overlay'
}

export function reconstructionStatusDisplayLabel(status: CanonicalReconstructionStatus): string {
  const labels: Record<CanonicalReconstructionStatus, string> = {
    created: 'Capture needed',
    uploading: 'Uploading',
    processing: 'Processing',
    review_required: 'Needs review',
    succeeded: '3D Ready',
    failed: 'Failed',
    timeout: 'Timed out',
    cancelled: 'Cancelled',
    retrying: 'Retrying',
  }
  return labels[status]
}

const FORBIDDEN_FIREBASE_KEY_FRAGMENTS = [
  '_firestore',
  'firestore',
  'firebaseapp',
  'firebasestorage',
  'authdomain',
  'apikey',
]

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isCamelCaseIdentifier(key: string): boolean {
  return /^[a-z][a-zA-Z0-9]*$/.test(key)
}

export function validateCamelCaseBridgeValue(value: unknown, path = 'payload'): string[] {
  const violations: string[] = []
  const ancestors = new Set<object>()

  function walk(node: unknown, currentPath: string): void {
    if (
      node === null ||
      node === undefined ||
      typeof node === 'string' ||
      typeof node === 'number' ||
      typeof node === 'boolean'
    ) {
      return
    }
    if (typeof node === 'function' || typeof node === 'symbol') {
      violations.push(`${currentPath}: non-serializable ${typeof node}`)
      return
    }
    if (typeof node !== 'object') {
      return
    }
    if (ancestors.has(node)) {
      violations.push(`${currentPath}: circular reference`)
      return
    }
    ancestors.add(node)

    try {
      if (Array.isArray(node)) {
        for (let index = 0; index < node.length; index += 1) {
          walk(node[index], `${currentPath}[${index}]`)
        }
        return
      }

      if (!isPlainRecord(node)) {
        const ctorName = (node as { constructor?: { name?: string } }).constructor?.name ?? 'Object'
        violations.push(`${currentPath}: disallowed class instance (${ctorName})`)
        return
      }

      for (const [key, entryValue] of Object.entries(node)) {
        const lowerKey = key.toLowerCase()
        if (FORBIDDEN_FIREBASE_KEY_FRAGMENTS.some((fragment) => lowerKey.includes(fragment))) {
          violations.push(`${currentPath}.${key}: Firebase/Firestore reference is forbidden in editor bridge`)
          continue
        }
        if (!isCamelCaseIdentifier(key)) {
          violations.push(`${currentPath}.${key}: bridge keys must be strict camelCase`)
        }
        walk(entryValue, `${currentPath}.${key}`)
      }
    } finally {
      ancestors.delete(node)
    }
  }

  walk(value, path)
  return violations
}

export function assertCamelCaseBridgePayload(value: unknown, path = 'payload'): void {
  const violations = validateCamelCaseBridgeValue(value, path)
  if (violations.length > 0) {
    throw new Error(`Invalid editor bridge payload: ${violations.join('; ')}`)
  }
}

export function splatCalibrationToSnakeCase(
  transform: SplatCalibrationTransform,
): SnakeCaseSplatCalibrationTransform {
  return {
    coordinate_space: 'meters',
    source_coordinate_space: 'colmap_raw',
    scale: transform.scale,
    rotation_euler: { ...transform.rotationEuler },
    floor_offset_y: transform.floorOffsetY,
    ...(transform.translationMeters ? { translation_meters: { ...transform.translationMeters } } : {}),
    ...(transform.floorLevelPointsRaw ? { floor_level_points_raw: transform.floorLevelPointsRaw.map((p) => ({ ...p })) } : {}),
    ...(transform.rulerPointsRaw
      ? { ruler_points_raw: [{ ...transform.rulerPointsRaw[0] }, { ...transform.rulerPointsRaw[1] }] }
      : {}),
    ...(transform.rulerKnownDistanceMeters !== undefined
      ? { ruler_known_distance_meters: transform.rulerKnownDistanceMeters }
      : {}),
    ...(transform.calibratedAt ? { calibrated_at: transform.calibratedAt } : {}),
    confirmed_by_user: transform.confirmedByUser,
  }
}

export function splatCalibrationFromSnakeCase(
  raw: Partial<SnakeCaseSplatCalibrationTransform> | null | undefined,
): SplatCalibrationTransform {
  if (!raw) {
    return defaultSplatCalibrationTransform()
  }
  const scale = typeof raw.scale === 'number' && Number.isFinite(raw.scale) && raw.scale > 0 ? raw.scale : 1
  const rot = raw.rotation_euler
  return {
    coordinateSpace: 'meters',
    sourceCoordinateSpace: 'colmap_raw',
    scale,
    rotationEuler: {
      x: typeof rot?.x === 'number' && Number.isFinite(rot.x) ? rot.x : 0,
      y: typeof rot?.y === 'number' && Number.isFinite(rot.y) ? rot.y : 0,
      z: typeof rot?.z === 'number' && Number.isFinite(rot.z) ? rot.z : 0,
    },
    floorOffsetY: typeof raw.floor_offset_y === 'number' && Number.isFinite(raw.floor_offset_y) ? raw.floor_offset_y : 0,
    ...(raw.translation_meters ? { translationMeters: { ...raw.translation_meters } } : {}),
    ...(raw.floor_level_points_raw ? { floorLevelPointsRaw: raw.floor_level_points_raw.map((p) => ({ ...p })) } : {}),
    ...(raw.ruler_points_raw
      ? { rulerPointsRaw: [{ ...raw.ruler_points_raw[0] }, { ...raw.ruler_points_raw[1] }] }
      : {}),
    ...(typeof raw.ruler_known_distance_meters === 'number'
      ? { rulerKnownDistanceMeters: raw.ruler_known_distance_meters }
      : {}),
    ...(raw.calibrated_at ? { calibratedAt: raw.calibrated_at } : {}),
    confirmedByUser: Boolean(raw.confirmed_by_user),
  }
}

export function segmentedSplatObjectToSnakeCase(
  item: SegmentedSplatObject,
): SnakeCaseSegmentedSplatObject {
  return {
    object_id: item.objectId,
    label: item.label,
    category: item.category,
    splat_url: item.splatUrl,
    coverage_score: item.coverageScore,
    ...(item.coverageWarning ? { coverage_warning: item.coverageWarning } : {}),
    ...(item.cropBoundsRaw ? { crop_bounds_raw: item.cropBoundsRaw } : {}),
    original_center_meters: { ...item.originalCenterMeters },
    current_position_meters: { ...item.currentPositionMeters },
    rotation_degrees: item.rotationDegrees,
    footprint_size_meters: {
      width_meters: item.footprintSizeMeters.widthMeters,
      depth_meters: item.footprintSizeMeters.depthMeters,
      height_meters: item.footprintSizeMeters.heightMeters,
    },
    fallback_mode: item.fallbackMode,
    ...(item.substituteAssetId ? { substitute_asset_id: item.substituteAssetId } : {}),
    ...(item.substituteVariantId ? { substitute_variant_id: item.substituteVariantId } : {}),
    ...(item.occludedPatchPlane
      ? {
          occluded_patch_plane: {
            center_meters: { ...item.occludedPatchPlane.centerMeters },
            width_meters: item.occludedPatchPlane.widthMeters,
            depth_meters: item.occludedPatchPlane.depthMeters,
            patch_color_hex: item.occludedPatchPlane.patchColorHex,
            ...(item.occludedPatchPlane.patchTextureUrl
              ? { patch_texture_url: item.occludedPatchPlane.patchTextureUrl }
              : {}),
          },
        }
      : {}),
  }
}

export function segmentedSplatObjectFromSnakeCase(
  raw: SnakeCaseSegmentedSplatObject,
): SegmentedSplatObject {
  return {
    objectId: raw.object_id,
    label: raw.label,
    category: raw.category,
    splatUrl: raw.splat_url,
    coverageScore: raw.coverage_score,
    ...(raw.coverage_warning ? { coverageWarning: raw.coverage_warning } : {}),
    ...(raw.crop_bounds_raw ? { cropBoundsRaw: raw.crop_bounds_raw } : {}),
    originalCenterMeters: { ...raw.original_center_meters },
    currentPositionMeters: { ...raw.current_position_meters },
    rotationDegrees: raw.rotation_degrees,
    footprintSizeMeters: {
      widthMeters: raw.footprint_size_meters.width_meters,
      depthMeters: raw.footprint_size_meters.depth_meters,
      heightMeters: raw.footprint_size_meters.height_meters,
    },
    fallbackMode: raw.fallback_mode,
    ...(raw.substitute_asset_id ? { substituteAssetId: raw.substitute_asset_id } : {}),
    ...(raw.substitute_variant_id ? { substituteVariantId: raw.substitute_variant_id } : {}),
    ...(raw.occluded_patch_plane
      ? {
          occludedPatchPlane: {
            centerMeters: { ...raw.occluded_patch_plane.center_meters },
            widthMeters: raw.occluded_patch_plane.width_meters,
            depthMeters: raw.occluded_patch_plane.depth_meters,
            patchColorHex: raw.occluded_patch_plane.patch_color_hex,
            ...(raw.occluded_patch_plane.patch_texture_url
              ? { patchTextureUrl: raw.occluded_patch_plane.patch_texture_url }
              : {}),
          },
        }
      : {}),
  }
}

export function splatSceneToSnakeCase(scene: SplatScenePayload): SnakeCaseSplatSceneDocument {
  return {
    splat_asset_url: scene.splatAssetUrl,
    ...(scene.shellSplatAssetUrl ? { shell_splat_asset_url: scene.shellSplatAssetUrl } : {}),
    ...(scene.splatFormat ? { splat_format: scene.splatFormat } : {}),
    reconstruction_mode: scene.reconstructionMode,
    splat_calibration_transform: splatCalibrationToSnakeCase(scene.splatCalibrationTransform),
    ...(scene.segmentedObjects
      ? { segmented_objects: scene.segmentedObjects.map(segmentedSplatObjectToSnakeCase) }
      : {}),
    ...(scene.captureVideoUrl ? { capture_video_url: scene.captureVideoUrl } : {}),
    ...(scene.qualityStatus ? { quality_status: scene.qualityStatus } : {}),
    ...(scene.qualityReason ? { quality_reason: scene.qualityReason } : {}),
  }
}

export function splatSceneFromSnakeCase(doc: SnakeCaseSplatSceneDocument): SplatScenePayload {
  return {
    splatAssetUrl: doc.splat_asset_url,
    ...(doc.shell_splat_asset_url ? { shellSplatAssetUrl: doc.shell_splat_asset_url } : {}),
    ...(doc.splat_format ? { splatFormat: doc.splat_format } : {}),
    reconstructionMode: isReconstructionMode(doc.reconstruction_mode) ? doc.reconstruction_mode : 'box_cad',
    splatCalibrationTransform: splatCalibrationFromSnakeCase(doc.splat_calibration_transform),
    ...(doc.segmented_objects
      ? { segmentedObjects: doc.segmented_objects.map(segmentedSplatObjectFromSnakeCase) }
      : {}),
    ...(doc.capture_video_url ? { captureVideoUrl: doc.capture_video_url } : {}),
    ...(doc.quality_status ? { qualityStatus: doc.quality_status } : {}),
    ...(doc.quality_reason ? { qualityReason: doc.quality_reason } : {}),
  }
}

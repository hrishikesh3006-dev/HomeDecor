import {
  assertCamelCaseBridgePayload,
  defaultSplatCalibrationTransform,
  isReconstructionMode,
  type ReconstructionMode,
  type SegmentedSplatObject,
  type SplatCalibrationTransform,
  type SplatScenePayload,
} from '../../../packages/spatialContracts.ts'

export const BRIDGE_VERSION = 1

export type BridgePayload = Record<string, unknown>

export type BridgeMessage = {
  type: string
  version: number
  payload: BridgePayload
  requestId?: string
}

export type SplatBridgeState = {
  splatAssetUrl?: string
  shellSplatAssetUrl?: string
  splatFormat?: 'ply' | 'splat' | 'ksplat'
  reconstructionMode: ReconstructionMode
  splatCalibrationTransform: SplatCalibrationTransform
  segmentedObjects: SegmentedSplatObject[]
  captureVideoUrl?: string
}

export function isBridgeMessage(value: unknown): value is BridgeMessage {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.type === 'string' &&
    typeof candidate.version === 'number' &&
    typeof candidate.payload === 'object' &&
    candidate.payload !== null &&
    (candidate.requestId === undefined || typeof candidate.requestId === 'string')
  )
}

export function serializeBridgeMessage(message: BridgeMessage): BridgeMessage {
  assertCamelCaseBridgePayload(message.payload, 'bridgeMessage.payload')
  return {
    type: message.type,
    version: message.version,
    payload: message.payload,
    ...(message.requestId !== undefined ? { requestId: message.requestId } : {}),
  }
}

export function postBridgeMessage(target: Window, message: BridgeMessage): void {
  const safeMessage = serializeBridgeMessage(message)
  target.postMessage(safeMessage, '*')
}

export function extractSplatBridgeState(payload: BridgePayload): SplatBridgeState {
  const scene = isRecord(payload.scene) ? payload.scene : {}
  const splatScene = isRecord(scene.splatScene ?? payload.splatScene)
    ? (scene.splatScene ?? payload.splatScene) as Record<string, unknown>
    : {}

  const rawUrl =
    optionalString(scene.splatAssetUrl) ??
    optionalString(payload.splatAssetUrl) ??
    optionalString(splatScene.splatAssetUrl)

  const rawShellUrl =
    optionalString(scene.shellSplatAssetUrl) ??
    optionalString(payload.shellSplatAssetUrl) ??
    optionalString(splatScene.shellSplatAssetUrl)

  const rawMode =
    scene.reconstructionMode ??
    payload.reconstructionMode ??
    splatScene.reconstructionMode

  const rawCalibration = isRecord(
    scene.splatCalibrationTransform ??
      payload.splatCalibrationTransform ??
      splatScene.splatCalibrationTransform,
  )
    ? ((scene.splatCalibrationTransform ??
        payload.splatCalibrationTransform ??
        splatScene.splatCalibrationTransform) as Record<string, unknown>)
    : undefined

  const rawSegmented = Array.isArray(
    scene.segmentedObjects ?? payload.segmentedObjects ?? splatScene.segmentedObjects,
  )
    ? ((scene.segmentedObjects ??
        payload.segmentedObjects ??
        splatScene.segmentedObjects) as SegmentedSplatObject[])
    : []

  return {
    ...(rawUrl ? { splatAssetUrl: rawUrl } : {}),
    ...(rawShellUrl ? { shellSplatAssetUrl: rawShellUrl } : {}),
    ...(isSplatFormat(splatScene.splatFormat ?? payload.splatFormat)
      ? { splatFormat: (splatScene.splatFormat ?? payload.splatFormat) as 'ply' | 'splat' | 'ksplat' }
      : {}),
    reconstructionMode: isReconstructionMode(rawMode)
      ? rawMode
      : rawUrl
        ? 'splat_immersive'
        : 'box_cad',
    splatCalibrationTransform: parseCalibrationTransform(rawCalibration),
    segmentedObjects: rawSegmented,
    ...(optionalString(splatScene.captureVideoUrl ?? payload.captureVideoUrl)
      ? { captureVideoUrl: optionalString(splatScene.captureVideoUrl ?? payload.captureVideoUrl) }
      : {}),
  }
}

export function createSplatCalibrationUpdatedMessage(
  scene: SplatScenePayload,
  requestId?: string,
): BridgeMessage {
  return serializeBridgeMessage({
    type: 'roomforge.splat.calibration.updated',
    version: BRIDGE_VERSION,
    ...(requestId ? { requestId } : {}),
    payload: {
      splatAssetUrl: scene.splatAssetUrl,
      ...(scene.shellSplatAssetUrl ? { shellSplatAssetUrl: scene.shellSplatAssetUrl } : {}),
      reconstructionMode: scene.reconstructionMode,
      splatCalibrationTransform: scene.splatCalibrationTransform,
      ...(scene.segmentedObjects ? { segmentedObjects: scene.segmentedObjects } : {}),
    },
  })
}

function parseCalibrationTransform(
  raw: Record<string, unknown> | undefined,
): SplatCalibrationTransform {
  const fallback = defaultSplatCalibrationTransform()
  if (!raw) {
    return fallback
  }
  const rot = isRecord(raw.rotationEuler) ? raw.rotationEuler : {}
  const trans = isRecord(raw.translationMeters) ? raw.translationMeters : undefined
  const scale = typeof raw.scale === 'number' && Number.isFinite(raw.scale) && raw.scale > 0
    ? raw.scale
    : fallback.scale
  return {
    coordinateSpace: 'meters',
    sourceCoordinateSpace: 'colmap_raw',
    scale,
    rotationEuler: {
      x: finiteOr(rot.x, 0),
      y: finiteOr(rot.y, 0),
      z: finiteOr(rot.z, 0),
    },
    floorOffsetY: finiteOr(raw.floorOffsetY, 0),
    ...(trans
      ? {
          translationMeters: {
            x: finiteOr(trans.x, 0),
            y: finiteOr(trans.y, 0),
            z: finiteOr(trans.z, 0),
          },
        }
      : { translationMeters: fallback.translationMeters }),
    ...(Array.isArray(raw.floorLevelPointsRaw)
      ? { floorLevelPointsRaw: raw.floorLevelPointsRaw as SplatCalibrationTransform['floorLevelPointsRaw'] }
      : {}),
    ...(Array.isArray(raw.rulerPointsRaw) && raw.rulerPointsRaw.length === 2
      ? { rulerPointsRaw: raw.rulerPointsRaw as SplatCalibrationTransform['rulerPointsRaw'] }
      : {}),
    ...(typeof raw.rulerKnownDistanceMeters === 'number'
      ? { rulerKnownDistanceMeters: raw.rulerKnownDistanceMeters }
      : {}),
    ...(typeof raw.calibratedAt === 'string' ? { calibratedAt: raw.calibratedAt } : {}),
    confirmedByUser: Boolean(raw.confirmedByUser),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isSplatFormat(value: unknown): boolean {
  return value === 'ply' || value === 'splat' || value === 'ksplat'
}

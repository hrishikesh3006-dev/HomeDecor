import * as THREE from 'three'

import {
  defaultSplatCalibrationTransform,
  type SplatCalibrationTransform,
  type Vector3Contract,
} from '../../packages/spatialContracts.ts'

export type CalibrationStep = 'idle' | 'floor_level' | 'wall_align' | 'metric_ruler' | 'complete'

export type CalibrationResult = {
  transform: SplatCalibrationTransform
  measuredDistanceRaw?: number
  floorNormalAngleDegrees?: number
}

const EULER_ORDER: THREE.EulerOrder = 'YXZ'

function toVec3(point: Vector3Contract): THREE.Vector3 {
  return new THREE.Vector3(point.x, point.y, point.z)
}

function toContract(vec: THREE.Vector3): Vector3Contract {
  return { x: vec.x, y: vec.y, z: vec.z }
}

/**
 * Computes pitch (X) and roll (Z) tilt plus floorOffsetY so three picked raw
 * floor points lie coplanar on y = 0. Uses YXZ Euler order so subsequent wall
 * yaw (rotationEuler.y) never tilts the leveled floor plane.
 */
export function computeFloorLevelingFromPoints(
  points: [Vector3Contract, Vector3Contract, Vector3Contract],
  currentTransform: SplatCalibrationTransform = defaultSplatCalibrationTransform(),
): CalibrationResult {
  const p1 = toVec3(points[0])
  const p2 = toVec3(points[1])
  const p3 = toVec3(points[2])

  const edge1 = p2.clone().sub(p1)
  const edge2 = p3.clone().sub(p1)
  const normal = edge1.clone().cross(edge2)
  const areaMagnitude = normal.length()
  if (!Number.isFinite(areaMagnitude) || areaMagnitude < 1e-6) {
    throw new Error('Floor points must not be collinear; pick three spread-out points on the floor.')
  }

  normal.normalize()
  if (normal.y < 0) {
    normal.negate()
  }

  const worldUp = new THREE.Vector3(0, 1, 0)
  const floorAngleDeg = THREE.MathUtils.radToDeg(normal.angleTo(worldUp))
  const levelQuaternion = new THREE.Quaternion().setFromUnitVectors(normal, worldUp)
  const leveledEuler = new THREE.Euler().setFromQuaternion(levelQuaternion, EULER_ORDER)

  const nextEuler: Vector3Contract = {
    x: leveledEuler.x,
    y: currentTransform.rotationEuler.y,
    z: leveledEuler.z,
  }

  const centroid = p1.clone().add(p2).add(p3).multiplyScalar(1 / 3)
  const nextTransform: SplatCalibrationTransform = {
    ...currentTransform,
    coordinateSpace: 'meters',
    sourceCoordinateSpace: 'colmap_raw',
    rotationEuler: nextEuler,
    floorLevelPointsRaw: points.map((p) => ({ ...p })),
    floorOffsetY: 0,
    calibratedAt: new Date().toISOString(),
  }

  const leveledCentroid = applyCalibrationToRawPoint(toContract(centroid), nextTransform)
  nextTransform.floorOffsetY = -leveledCentroid.y

  return {
    transform: nextTransform,
    floorNormalAngleDegrees: floorAngleDeg,
  }
}

/**
 * Aligns the raw wall segment (pStart -> pEnd) with the target room axis ('x' or 'z')
 * by updating only rotationEuler.y (preserving leveled floor pitch/roll).
 */
export function alignPrimaryWallRotationY(
  pStart: Vector3Contract,
  pEnd: Vector3Contract,
  targetAxis: 'x' | 'z' = 'x',
  currentTransform: SplatCalibrationTransform = defaultSplatCalibrationTransform(),
): CalibrationResult {
  const withoutYawTransform: SplatCalibrationTransform = {
    ...currentTransform,
    rotationEuler: {
      x: currentTransform.rotationEuler.x,
      y: 0,
      z: currentTransform.rotationEuler.z,
    },
    floorOffsetY: 0,
    translationMeters: { x: 0, y: 0, z: 0 },
  }

  const startLeveled = applyCalibrationToRawPoint(pStart, withoutYawTransform)
  const endLeveled = applyCalibrationToRawPoint(pEnd, withoutYawTransform)
  const dx = endLeveled.x - startLeveled.x
  const dz = endLeveled.z - startLeveled.z
  const horizLen = Math.hypot(dx, dz)
  if (!Number.isFinite(horizLen) || horizLen < 1e-5) {
    throw new Error('Wall alignment points must be distinct along the floor plane.')
  }

  // Rotation around +Y maps (x, z) -> (x*cos(y) + z*sin(y), -x*sin(y) + z*cos(y)).
  // Angle in XZ from +X toward -Z (right-hand Y rotation) is atan2(-dz, dx).
  const currentAngle = Math.atan2(-dz, dx)
  const targetAngle = targetAxis === 'x' ? 0 : -Math.PI / 2
  let yaw = targetAngle - currentAngle
  while (yaw > Math.PI) yaw -= Math.PI * 2
  while (yaw < -Math.PI) yaw += Math.PI * 2

  const nextTransform: SplatCalibrationTransform = {
    ...currentTransform,
    rotationEuler: {
      x: currentTransform.rotationEuler.x,
      y: yaw,
      z: currentTransform.rotationEuler.z,
    },
    calibratedAt: new Date().toISOString(),
  }

  if (nextTransform.floorLevelPointsRaw && nextTransform.floorLevelPointsRaw.length >= 3) {
    nextTransform.floorOffsetY = recomputeFloorOffsetY(nextTransform)
  }

  return { transform: nextTransform }
}

/**
 * Computes strictly uniform isotropic scale from two raw splat points and a
 * real-world metric distance: scale = knownWallLengthMeters / measuredSplatDistance.
 */
export function computeUniformMetricScale(
  pointA: Vector3Contract,
  pointB: Vector3Contract,
  knownWallLengthMeters: number,
  currentTransform: SplatCalibrationTransform = defaultSplatCalibrationTransform(),
): CalibrationResult {
  if (!Number.isFinite(knownWallLengthMeters) || knownWallLengthMeters <= 0) {
    throw new Error('Known wall length must be a positive number in meters.')
  }
  const a = toVec3(pointA)
  const b = toVec3(pointB)
  const measuredSplatDistance = a.distanceTo(b)
  if (!Number.isFinite(measuredSplatDistance) || measuredSplatDistance < 1e-6) {
    throw new Error('Metric ruler points must be separated in 3D splat space.')
  }

  const uniformScale = knownWallLengthMeters / measuredSplatDistance
  const nextTransform: SplatCalibrationTransform = {
    ...currentTransform,
    coordinateSpace: 'meters',
    sourceCoordinateSpace: 'colmap_raw',
    scale: uniformScale,
    rulerPointsRaw: [{ ...pointA }, { ...pointB }],
    rulerKnownDistanceMeters: knownWallLengthMeters,
    calibratedAt: new Date().toISOString(),
  }

  if (nextTransform.floorLevelPointsRaw && nextTransform.floorLevelPointsRaw.length >= 3) {
    nextTransform.floorOffsetY = recomputeFloorOffsetY(nextTransform)
  }

  return {
    transform: nextTransform,
    measuredDistanceRaw: measuredSplatDistance,
  }
}

export function calibrationQuaternion(transform: SplatCalibrationTransform): THREE.Quaternion {
  const euler = new THREE.Euler(
    transform.rotationEuler.x,
    transform.rotationEuler.y,
    transform.rotationEuler.z,
    EULER_ORDER,
  )
  return new THREE.Quaternion().setFromEuler(euler)
}

export function composeCalibrationMatrix(transform: SplatCalibrationTransform): THREE.Matrix4 {
  const scale = Number.isFinite(transform.scale) && transform.scale > 0 ? transform.scale : 1
  const tx = transform.translationMeters?.x ?? 0
  const ty = (transform.translationMeters?.y ?? 0) + transform.floorOffsetY
  const tz = transform.translationMeters?.z ?? 0
  const position = new THREE.Vector3(tx, ty, tz)
  const quaternion = calibrationQuaternion(transform)
  const scaleVec = new THREE.Vector3(scale, scale, scale)
  return new THREE.Matrix4().compose(position, quaternion, scaleVec)
}

export function applyCalibrationToRawPoint(
  rawPoint: Vector3Contract,
  transform: SplatCalibrationTransform,
): Vector3Contract {
  const matrix = composeCalibrationMatrix(transform)
  const transformed = toVec3(rawPoint).applyMatrix4(matrix)
  return toContract(transformed)
}

export function centerSplatHorizontalBounds(
  calibratedMinXZ: { x: number; z: number },
  calibratedMaxXZ: { x: number; z: number },
  transform: SplatCalibrationTransform,
): SplatCalibrationTransform {
  const centerX = (calibratedMinXZ.x + calibratedMaxXZ.x) / 2
  const centerZ = (calibratedMinXZ.z + calibratedMaxXZ.z) / 2
  const currentTx = transform.translationMeters?.x ?? 0
  const currentTy = transform.translationMeters?.y ?? 0
  const currentTz = transform.translationMeters?.z ?? 0
  return {
    ...transform,
    translationMeters: {
      x: currentTx - centerX,
      y: currentTy,
      z: currentTz - centerZ,
    },
  }
}

function recomputeFloorOffsetY(transform: SplatCalibrationTransform): number {
  const pts = transform.floorLevelPointsRaw
  if (!pts || pts.length < 3) {
    return transform.floorOffsetY
  }
  const centroid = new THREE.Vector3()
  for (let i = 0; i < 3; i += 1) {
    centroid.add(toVec3(pts[i]))
  }
  centroid.multiplyScalar(1 / 3)
  const zeroOffsetTransform: SplatCalibrationTransform = {
    ...transform,
    floorOffsetY: 0,
    translationMeters: {
      x: transform.translationMeters?.x ?? 0,
      y: 0,
      z: transform.translationMeters?.z ?? 0,
    },
  }
  return -applyCalibrationToRawPoint(toContract(centroid), zeroOffsetTransform).y
}

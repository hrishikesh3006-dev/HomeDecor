import assert from 'node:assert/strict'
import * as THREE from 'three'

import {
  alignPrimaryWallRotationY,
  applyCalibrationToRawPoint,
  computeFloorLevelingFromPoints,
  computeUniformMetricScale,
} from '../src/splatCalibration.ts'

// Simulate an arbitrarily tilted, rotated, unscaled COLMAP coordinate frame
const rawGroundTilt = new THREE.Euler(0.32, -0.48, -0.21, 'XYZ')
const rawOffset = new THREE.Vector3(1.8, -2.4, 0.9)
const rawScaleInverse = 1 / 2.75 // 1 raw unit = 2.75 meters

function toRawColmapPoint(xMeters, yMeters, zMeters) {
  return new THREE.Vector3(xMeters, yMeters, zMeters)
    .multiplyScalar(rawScaleInverse)
    .applyEuler(rawGroundTilt)
    .add(rawOffset)
}

const p1 = toRawColmapPoint(0, 0, 0)
const p2 = toRawColmapPoint(4.2, 0, 0)
const p3 = toRawColmapPoint(0, 0, 3.6)

// Step 1: 3-point floor leveling
const step1 = computeFloorLevelingFromPoints([
  { x: p1.x, y: p1.y, z: p1.z },
  { x: p2.x, y: p2.y, z: p2.z },
  { x: p3.x, y: p3.y, z: p3.z },
])

for (const rawPt of [p1, p2, p3]) {
  const leveled = applyCalibrationToRawPoint({ x: rawPt.x, y: rawPt.y, z: rawPt.z }, step1.transform)
  assert.ok(
    Math.abs(leveled.y) < 0.001,
    `Expected leveled floor point y within 1 mm of 0, got ${leveled.y}`,
  )
}

// Step 2: Primary wall yaw alignment (+X axis)
const step2 = alignPrimaryWallRotationY(
  { x: p1.x, y: p1.y, z: p1.z },
  { x: p2.x, y: p2.y, z: p2.z },
  'x',
  step1.transform,
)

const wStart = applyCalibrationToRawPoint({ x: p1.x, y: p1.y, z: p1.z }, step2.transform)
const wEnd = applyCalibrationToRawPoint({ x: p2.x, y: p2.y, z: p2.z }, step2.transform)
assert.ok(Math.abs(wEnd.z - wStart.z) < 0.001, 'Wall should align parallel to X axis within < 1 mm')
assert.ok(wEnd.x > wStart.x, 'Wall vector should point along +X')
assert.ok(Math.abs(wStart.y) < 0.001 && Math.abs(wEnd.y) < 0.001, 'Wall yaw must preserve leveled floor y=0')

// Step 3: 2-point metric ruler (known wall length = 4.20 m)
const knownWallMeters = 4.2
const step3 = computeUniformMetricScale(
  { x: p1.x, y: p1.y, z: p1.z },
  { x: p2.x, y: p2.y, z: p2.z },
  knownWallMeters,
  step2.transform,
)

assert.ok(
  Math.abs(step3.transform.scale - 2.75) < 0.001,
  `Expected isotropic scale ~2.75, got ${step3.transform.scale}`,
)

const aCal = applyCalibrationToRawPoint({ x: p1.x, y: p1.y, z: p1.z }, step3.transform)
const bCal = applyCalibrationToRawPoint({ x: p2.x, y: p2.y, z: p2.z }, step3.transform)
const cCal = applyCalibrationToRawPoint({ x: p3.x, y: p3.y, z: p3.z }, step3.transform)

const measuredAB = Math.hypot(bCal.x - aCal.x, bCal.y - aCal.y, bCal.z - aCal.z)
const measuredAC = Math.hypot(cCal.x - aCal.x, cCal.y - aCal.y, cCal.z - aCal.z)

assert.ok(
  Math.abs(measuredAB - 4.2) < 0.001,
  `Expected calibrated AB length 4.20 m within < 1 mm, got ${measuredAB}`,
)
assert.ok(
  Math.abs(measuredAC - 3.6) < 0.001,
  `Expected calibrated orthogonal wall AC length 3.60 m within < 1 mm, got ${measuredAC}`,
)
assert.ok(
  Math.abs(aCal.y) < 0.001 && Math.abs(bCal.y) < 0.001 && Math.abs(cCal.y) < 0.001,
  'Floor plane y must stay within < 1 mm of 0 after uniform scaling',
)

// Collinear rejection guard
assert.throws(() =>
  computeFloorLevelingFromPoints([
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 2, y: 0, z: 0 },
  ]),
)

console.log('Splat 3-step metric calibration verified (< 1 mm tolerance)')

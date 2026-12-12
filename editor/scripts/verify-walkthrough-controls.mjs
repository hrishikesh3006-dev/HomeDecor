import assert from 'node:assert/strict'
import * as THREE from 'three'

import {
  WALKTHROUGH_EYE_HEIGHT_METERS,
  WALKTHROUGH_WALL_MARGIN_METERS,
  WalkthroughController,
  roomBoundsFromMetricSize,
} from '../src/walkthroughControls.ts'

const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.05, 100)
const bounds = roomBoundsFromMetricSize(4.2, 3.6, 2.8)

let lockEvents = []
let focusReturnedCount = 0

const controller = new WalkthroughController({
  camera,
  bounds,
  onLockChanged: (locked) => lockEvents.push(locked),
  onEscapeFocusReturn: () => {
    focusReturnedCount += 1
  },
})

controller.enable(true)

// Verify standing human eye height lock (1.65 m)
assert.ok(
  Math.abs(camera.position.y - WALKTHROUGH_EYE_HEIGHT_METERS) < 1e-6,
  `Expected eye height ${WALKTHROUGH_EYE_HEIGHT_METERS} m, got ${camera.position.y}`,
)

// Simulate holding W + Shift sprint for 3 seconds to test forward movement and wall collision clamping
controller.input.forward = true
controller.input.sprint = true
for (let i = 0; i < 60; i += 1) {
  controller.step(0.05)
}

assert.ok(
  camera.position.z >= bounds.minZ + WALKTHROUGH_WALL_MARGIN_METERS - 1e-6,
  `Camera z (${camera.position.z}) breached front wall bound`,
)
assert.ok(
  camera.position.z <= bounds.maxZ - WALKTHROUGH_WALL_MARGIN_METERS + 1e-6,
  `Camera z (${camera.position.z}) breached back wall bound`,
)

// Simulate strafe right into wall collision clamping
controller.input.forward = false
controller.input.right = true
for (let i = 0; i < 60; i += 1) {
  controller.step(0.05)
}
assert.ok(
  camera.position.x <= bounds.maxX - WALKTHROUGH_WALL_MARGIN_METERS + 1e-6,
  `Camera x (${camera.position.x}) breached right wall bound`,
)

// Simulate Q/E height bounds
controller.input.right = false
controller.input.up = true
for (let i = 0; i < 40; i += 1) {
  controller.step(0.05)
}
assert.ok(camera.position.y <= 2.6 + 1e-6, 'Height must clamp below max eye height')

controller.resetToStandingEyeHeight()
assert.ok(Math.abs(camera.position.y - 1.65) < 1e-6, 'Reset must restore 1.65 m eye height')

// Simulate Escape key releasing pointer lock and returning focus to toolbar
controller.input.forward = true
controller.step(0.05)
controller.handleKeyDown({ code: 'Escape', target: null, preventDefault() {} })

assert.equal(focusReturnedCount, 1, 'Escape must trigger focus return to toolbar')
assert.equal(controller.isPointerLocked, false, 'Escape must unlock pointer')
assert.equal(controller.velocity.length(), 0, 'Escape must clear residual velocity')
assert.equal(controller.input.forward, false, 'Escape must clear held movement keys')
assert.equal(lockEvents.includes(false), true)

// Accessible non-pointer-lock step & corner teleport
const preset = controller.teleportToCorner(0)
assert.equal(preset.label, 'Front-Left Corner')
const beforeX = camera.position.x
controller.turnYawDegrees(90)
controller.nudgeStep('forward', 0.5)
assert.notEqual(camera.position.x, beforeX, 'Accessible nudge step should move camera position')

// Drag look delta updates yaw/pitch in YXZ without rolling horizon and clamps pitch
controller.lookDelta(120, -2000)
const eulerAfterLook = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(camera.quaternion, 'YXZ')
assert.ok(Math.abs(eulerAfterLook.z) < 1e-6, 'Walkthrough look must keep horizon level (zero roll)')
assert.ok(eulerAfterLook.x <= THREE.MathUtils.degToRad(82) + 1e-5, 'Pitch must clamp <= 82 deg')

controller.dispose()
console.log('Walkthrough WASD, 1.65 m eye height, collision bounds, and Escape focus recovery verified')

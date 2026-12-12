import * as THREE from 'three'
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js'

export const WALKTHROUGH_EYE_HEIGHT_METERS = 1.65
export const WALKTHROUGH_MIN_HEIGHT_METERS = 0.55
export const WALKTHROUGH_MAX_HEIGHT_METERS = 2.6
export const WALKTHROUGH_BASE_SPEED_MPS = 2.2
export const WALKTHROUGH_SPRINT_MULTIPLIER = 1.85
export const WALKTHROUGH_VERTICAL_SPEED_MPS = 1.15
export const WALKTHROUGH_WALL_MARGIN_METERS = 0.25

export type WalkthroughInputState = {
  forward: boolean
  backward: boolean
  left: boolean
  right: boolean
  up: boolean
  down: boolean
  sprint: boolean
}

export type WalkthroughRoomBounds = {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  ceilingHeightMeters: number
}

export type WalkthroughCornerPreset = {
  label: string
  position: THREE.Vector3
  lookAt: THREE.Vector3
}

export function createDefaultWalkthroughInput(): WalkthroughInputState {
  return {
    forward: false,
    backward: false,
    left: false,
    right: false,
    up: false,
    down: false,
    sprint: false,
  }
}

export function roomBoundsFromMetricSize(
  widthMeters: number,
  depthMeters: number,
  ceilingHeightMeters = 2.7,
): WalkthroughRoomBounds {
  const halfW = Math.max(0.6, widthMeters / 2)
  const halfD = Math.max(0.6, depthMeters / 2)
  return {
    minX: -halfW,
    maxX: halfW,
    minZ: -halfD,
    maxZ: halfD,
    ceilingHeightMeters: Math.max(2.0, ceilingHeightMeters),
  }
}

export function clampWalkthroughPosition(
  position: THREE.Vector3,
  bounds: WalkthroughRoomBounds,
  marginMeters = WALKTHROUGH_WALL_MARGIN_METERS,
): THREE.Vector3 {
  const safeMarginX = Math.min(marginMeters, (bounds.maxX - bounds.minX) * 0.35)
  const safeMarginZ = Math.min(marginMeters, (bounds.maxZ - bounds.minZ) * 0.35)
  const maxHeight = Math.min(WALKTHROUGH_MAX_HEIGHT_METERS, bounds.ceilingHeightMeters - 0.15)
  return new THREE.Vector3(
    THREE.MathUtils.clamp(position.x, bounds.minX + safeMarginX, bounds.maxX - safeMarginX),
    THREE.MathUtils.clamp(position.y, WALKTHROUGH_MIN_HEIGHT_METERS, Math.max(WALKTHROUGH_MIN_HEIGHT_METERS, maxHeight)),
    THREE.MathUtils.clamp(position.z, bounds.minZ + safeMarginZ, bounds.maxZ - safeMarginZ),
  )
}

export function cornerTeleportPresets(bounds: WalkthroughRoomBounds): WalkthroughCornerPreset[] {
  const margin = 0.55
  const xMin = bounds.minX + margin
  const xMax = bounds.maxX - margin
  const zMin = bounds.minZ + margin
  const zMax = bounds.maxZ - margin
  const centerLook = new THREE.Vector3(0, WALKTHROUGH_EYE_HEIGHT_METERS - 0.15, 0)
  return [
    {
      label: 'Front-Left Corner',
      position: new THREE.Vector3(xMin, WALKTHROUGH_EYE_HEIGHT_METERS, zMax),
      lookAt: centerLook.clone(),
    },
    {
      label: 'Front-Right Corner',
      position: new THREE.Vector3(xMax, WALKTHROUGH_EYE_HEIGHT_METERS, zMax),
      lookAt: centerLook.clone(),
    },
    {
      label: 'Back-Right Corner',
      position: new THREE.Vector3(xMax, WALKTHROUGH_EYE_HEIGHT_METERS, zMin),
      lookAt: centerLook.clone(),
    },
    {
      label: 'Back-Left Corner',
      position: new THREE.Vector3(xMin, WALKTHROUGH_EYE_HEIGHT_METERS, zMin),
      lookAt: centerLook.clone(),
    },
    {
      label: 'Room Center',
      position: new THREE.Vector3(0, WALKTHROUGH_EYE_HEIGHT_METERS, 0.01),
      lookAt: new THREE.Vector3(0, WALKTHROUGH_EYE_HEIGHT_METERS - 0.05, -1),
    },
  ]
}

export class WalkthroughController {
  readonly camera: THREE.PerspectiveCamera
  readonly input: WalkthroughInputState = createDefaultWalkthroughInput()
  readonly velocity = new THREE.Vector3()
  bounds: WalkthroughRoomBounds
  pointerControls: PointerLockControls | null = null
  isPointerLocked = false
  private active = false
  private readonly domElement: HTMLElement | null
  private readonly onLockChanged?: (locked: boolean) => void
  private readonly onEscapeFocusReturn?: () => void
  private readonly onKeyDownBound: (event: KeyboardEvent) => void
  private readonly onKeyUpBound: (event: KeyboardEvent) => void
  private readonly onPointerLockChangeBound: () => void

  constructor(options: {
    camera: THREE.PerspectiveCamera
    bounds: WalkthroughRoomBounds
    domElement?: HTMLElement | null
    onLockChanged?: (locked: boolean) => void
    onEscapeFocusReturn?: () => void
  }) {
    this.camera = options.camera
    this.bounds = options.bounds
    this.domElement = options.domElement ?? null
    this.onLockChanged = options.onLockChanged
    this.onEscapeFocusReturn = options.onEscapeFocusReturn

    this.onKeyDownBound = (event) => this.handleKeyDown(event)
    this.onKeyUpBound = (event) => this.handleKeyUp(event)
    this.onPointerLockChangeBound = () => this.handlePointerLockChange()

    if (this.domElement && typeof document !== 'undefined') {
      this.pointerControls = new PointerLockControls(this.camera, this.domElement)
      document.addEventListener('pointerlockchange', this.onPointerLockChangeBound)
    }
  }

  enable(resetPose = true): void {
    this.active = true
    if (resetPose) {
      this.resetToStandingEyeHeight()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDownBound)
      window.addEventListener('keyup', this.onKeyUpBound)
    }
  }

  disable(): void {
    this.active = false
    this.clearInputs()
    this.velocity.set(0, 0, 0)
    if (this.pointerControls && this.isPointerLocked) {
      this.pointerControls.unlock()
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound)
      window.removeEventListener('keyup', this.onKeyUpBound)
    }
  }

  lockPointer(): void {
    if (!this.active || !this.pointerControls) {
      return
    }
    this.pointerControls.lock()
  }

  releasePointerLock(returnFocus = true): void {
    this.clearInputs()
    this.velocity.set(0, 0, 0)
    if (this.pointerControls && this.isPointerLocked) {
      this.pointerControls.unlock()
    }
    this.isPointerLocked = false
    this.onLockChanged?.(false)
    if (returnFocus) {
      this.onEscapeFocusReturn?.()
    }
  }

  setBounds(bounds: WalkthroughRoomBounds): void {
    this.bounds = bounds
    if (this.active) {
      this.camera.position.copy(clampWalkthroughPosition(this.camera.position, this.bounds))
    }
  }

  resetToStandingEyeHeight(): void {
    const startZ = Math.max(this.bounds.minZ + 0.55, this.bounds.maxZ * 0.45)
    this.camera.position.copy(
      clampWalkthroughPosition(
        new THREE.Vector3(0, WALKTHROUGH_EYE_HEIGHT_METERS, startZ),
        this.bounds,
      ),
    )
    this.camera.up.set(0, 1, 0)
    this.camera.rotation.order = 'YXZ'
    this.camera.lookAt(0, WALKTHROUGH_EYE_HEIGHT_METERS - 0.05, -0.5)
    this.velocity.set(0, 0, 0)
  }

  teleportToCorner(index: number): WalkthroughCornerPreset {
    const presets = cornerTeleportPresets(this.bounds)
    const preset = presets[Math.max(0, Math.min(presets.length - 1, index))]
    this.camera.position.copy(clampWalkthroughPosition(preset.position, this.bounds))
    this.camera.up.set(0, 1, 0)
    this.camera.rotation.order = 'YXZ'
    this.camera.lookAt(preset.lookAt)
    this.velocity.set(0, 0, 0)
    return preset
  }

  /** Smooth click-and-drag first-person look without requiring pointer lock. */
  lookDelta(deltaX: number, deltaY: number, sensitivity = 0.0028): void {
    if (!this.active) {
      return
    }
    const euler = new THREE.Euler(0, 0, 0, 'YXZ').setFromQuaternion(this.camera.quaternion, 'YXZ')
    euler.y -= deltaX * sensitivity
    euler.x = THREE.MathUtils.clamp(
      euler.x - deltaY * sensitivity,
      THREE.MathUtils.degToRad(-82),
      THREE.MathUtils.degToRad(82),
    )
    euler.z = 0
    this.camera.quaternion.setFromEuler(euler)
  }

  /** Accessible discrete movement step for non-pointer-lock users. */
  nudgeStep(direction: 'forward' | 'backward' | 'left' | 'right', distanceMeters = 0.45): void {
    const forward = new THREE.Vector3()
    this.camera.getWorldDirection(forward)
    forward.y = 0
    if (forward.lengthSq() < 1e-6) {
      forward.set(0, 0, -1)
    } else {
      forward.normalize()
    }
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()
    const delta = new THREE.Vector3()
    if (direction === 'forward') delta.addScaledVector(forward, distanceMeters)
    if (direction === 'backward') delta.addScaledVector(forward, -distanceMeters)
    if (direction === 'right') delta.addScaledVector(right, distanceMeters)
    if (direction === 'left') delta.addScaledVector(right, -distanceMeters)
    this.camera.position.copy(
      clampWalkthroughPosition(this.camera.position.clone().add(delta), this.bounds),
    )
  }

  /** Accessible discrete yaw turn for non-pointer-lock users. */
  turnYawDegrees(degrees: number): void {
    this.camera.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(degrees))
  }

  /** Advances physics with smooth damping and room boundary clamping. */
  step(deltaSeconds: number): void {
    if (!this.active) {
      return
    }
    const dt = Math.min(Math.max(deltaSeconds, 0), 0.1)
    if (dt === 0) {
      return
    }

    const damping = Math.exp(-10 * dt)
    this.velocity.multiplyScalar(damping)

    const moveZ = Number(this.input.forward) - Number(this.input.backward)
    const moveX = Number(this.input.right) - Number(this.input.left)
    const moveY = Number(this.input.up) - Number(this.input.down)

    const speed =
      WALKTHROUGH_BASE_SPEED_MPS * (this.input.sprint ? WALKTHROUGH_SPRINT_MULTIPLIER : 1)

    if (moveZ !== 0 || moveX !== 0) {
      const forward = new THREE.Vector3()
      this.camera.getWorldDirection(forward)
      forward.y = 0
      if (forward.lengthSq() < 1e-6) {
        forward.set(0, 0, -1)
      } else {
        forward.normalize()
      }
      const right = new THREE.Vector3()
        .crossVectors(forward, new THREE.Vector3(0, 1, 0))
        .normalize()

      const wish = new THREE.Vector3()
        .addScaledVector(forward, moveZ)
        .addScaledVector(right, moveX)
      if (wish.lengthSq() > 0) {
        wish.normalize().multiplyScalar(speed)
        this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, wish.x, 1 - damping)
        this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, wish.z, 1 - damping)
      }
    }

    if (moveY !== 0) {
      this.velocity.y = moveY * WALKTHROUGH_VERTICAL_SPEED_MPS
    } else {
      this.velocity.y *= damping
    }

    const nextPosition = this.camera.position.clone().addScaledVector(this.velocity, dt)
    this.camera.position.copy(clampWalkthroughPosition(nextPosition, this.bounds))
  }

  handleKeyDown(event: KeyboardEvent): void {
    if (!this.active) {
      return
    }
    const code = event.code
    if (code === 'Escape') {
      this.releasePointerLock(true)
      return
    }
    if (this.isEditableTarget(event.target)) {
      return
    }
    if (this.setInputForCode(code, true)) {
      event.preventDefault()
    }
  }

  handleKeyUp(event: KeyboardEvent): void {
    const code = event.code
    if (this.setInputForCode(code, false) && this.active && !this.isEditableTarget(event.target)) {
      event.preventDefault()
    }
  }

  dispose(): void {
    this.disable()
    if (typeof document !== 'undefined') {
      document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound)
    }
    this.pointerControls?.dispose()
    this.pointerControls = null
  }

  private handlePointerLockChange(): void {
    if (!this.domElement || typeof document === 'undefined') {
      return
    }
    const locked = document.pointerLockElement === this.domElement
    const wasLocked = this.isPointerLocked
    this.isPointerLocked = locked
    if (!locked) {
      this.clearInputs()
      this.velocity.set(0, 0, 0)
      if (wasLocked) {
        this.onEscapeFocusReturn?.()
      }
    }
    this.onLockChanged?.(locked)
  }

  private clearInputs(): void {
    this.input.forward = false
    this.input.backward = false
    this.input.left = false
    this.input.right = false
    this.input.up = false
    this.input.down = false
    this.input.sprint = false
  }

  private setInputForCode(code: string, pressed: boolean): boolean {
    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        this.input.forward = pressed
        return true
      case 'KeyS':
      case 'ArrowDown':
        this.input.backward = pressed
        return true
      case 'KeyA':
      case 'ArrowLeft':
        this.input.left = pressed
        return true
      case 'KeyD':
      case 'ArrowRight':
        this.input.right = pressed
        return true
      case 'KeyE':
        this.input.up = pressed
        return true
      case 'KeyQ':
        this.input.down = pressed
        return true
      case 'ShiftLeft':
      case 'ShiftRight':
        this.input.sprint = pressed
        return true
      default:
        return false
    }
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
      return false
    }
    const tag = target.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
  }
}

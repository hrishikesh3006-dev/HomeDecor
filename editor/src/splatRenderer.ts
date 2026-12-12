import * as GaussianSplats3D from '@mkkellogg/gaussian-splats-3d'
import * as THREE from 'three'

import {
  defaultSplatCalibrationTransform,
  type ReconstructionMode,
  type SegmentedSplatObject,
  type SplatCalibrationTransform,
} from '../../packages/spatialContracts.ts'
import { calibrationQuaternion } from './splatCalibration.ts'

export type SplatLoadState = 'idle' | 'loading' | 'ready' | 'error'

export type SplatRenderOptions = {
  splatAssetUrl?: string
  shellSplatAssetUrl?: string
  reconstructionMode: ReconstructionMode
  calibration: SplatCalibrationTransform
  segmentedObjects?: SegmentedSplatObject[]
}

export class SplatSceneManager {
  private readonly threeScene: THREE.Scene
  private readonly renderer: THREE.WebGLRenderer
  private readonly camera: THREE.Camera
  private readonly patchGroup = new THREE.Group()
  private viewer: GaussianSplats3D.Viewer | null = null
  private loadedKey = ''
  private objectSceneIndices = new Map<string, number>()
  private status: SplatLoadState = 'idle'
  private lastError: string | null = null
  private mode: ReconstructionMode = 'box_cad'
  private viewVisible = true
  private calibration: SplatCalibrationTransform = defaultSplatCalibrationTransform()
  private segmentedObjects: SegmentedSplatObject[] = []

  constructor(options: {
    threeScene: THREE.Scene
    renderer: THREE.WebGLRenderer
    camera: THREE.Camera
  }) {
    this.threeScene = options.threeScene
    this.renderer = options.renderer
    this.camera = options.camera
    this.patchGroup.name = 'roomforge.occludedFloorPatches'
    this.threeScene.add(this.patchGroup)
  }

  getStatus(): { status: SplatLoadState; error: string | null } {
    return { status: this.status, error: this.lastError }
  }

  hasLoadedSplat(): boolean {
    return this.status === 'ready' && this.viewer !== null
  }

  getMode(): ReconstructionMode {
    return this.mode
  }

  async syncScene(options: SplatRenderOptions): Promise<void> {
    this.mode = options.reconstructionMode
    this.calibration = options.calibration
    this.segmentedObjects = options.segmentedObjects ?? []

    const primaryUrl =
      options.segmentedObjects && options.segmentedObjects.length > 0 && options.shellSplatAssetUrl
        ? options.shellSplatAssetUrl
        : options.splatAssetUrl

    if (!primaryUrl || this.mode === 'box_cad') {
      this.applyVisibilityAndTransforms()
      return
    }

    const nextKey = JSON.stringify({
      primaryUrl,
      segmentedUrls: this.segmentedObjects.map((o) => `${o.objectId}:${o.splatUrl}`),
    })

    if (nextKey !== this.loadedKey) {
      await this.loadSplatAssets(primaryUrl, this.segmentedObjects, nextKey)
    }

    this.applyVisibilityAndTransforms()
  }

  updateCalibration(calibration: SplatCalibrationTransform): void {
    this.calibration = calibration
    this.applyVisibilityAndTransforms()
  }

  updateSegmentedObjects(segmentedObjects: SegmentedSplatObject[]): void {
    this.segmentedObjects = segmentedObjects
    this.applyVisibilityAndTransforms()
  }

  setMode(mode: ReconstructionMode): void {
    this.mode = mode
    this.applyVisibilityAndTransforms()
  }

  setViewVisible(visible: boolean): void {
    if (this.viewVisible === visible) {
      return
    }
    this.viewVisible = visible
    this.applyVisibilityAndTransforms()
  }

  /**
   * Called each frame when selfDrivenMode is false so splats and Three.js
   * furniture share the exact WebGLRenderer & depth buffer.
   */
  updateAndRender(): boolean {
    if (!this.viewer || this.status !== 'ready' || this.mode === 'box_cad' || !this.viewVisible) {
      return false
    }
    this.viewer.update()
    this.viewer.render()
    return true
  }

  /**
   * Raycasts against calibrated splat points or fallback plane to support
   * clicking 3 floor points and 2 wall ruler points during calibration.
   */
  pickRawSplatPoint(
    ndc: THREE.Vector2,
    fallbackPlaneY = 0,
  ): { x: number; y: number; z: number } | null {
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(ndc, this.camera)
    const hitPoint = new THREE.Vector3()
    const horizontalPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -fallbackPlaneY)
    if (!raycaster.ray.intersectPlane(horizontalPlane, hitPoint)) {
      return null
    }
    // Convert calibrated meter-space hit back to raw splat coordinates via inverse matrix
    const quat = calibrationQuaternion(this.calibration)
    const scale = this.calibration.scale > 0 ? this.calibration.scale : 1
    const tx = this.calibration.translationMeters?.x ?? 0
    const ty = (this.calibration.translationMeters?.y ?? 0) + this.calibration.floorOffsetY
    const tz = this.calibration.translationMeters?.z ?? 0
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(tx, ty, tz),
      quat,
      new THREE.Vector3(scale, scale, scale),
    )
    const inverse = matrix.clone().invert()
    const rawPoint = hitPoint.clone().applyMatrix4(inverse)
    return { x: rawPoint.x, y: rawPoint.y, z: rawPoint.z }
  }

  async dispose(): Promise<void> {
    this.clearOccludedPatches()
    this.threeScene.remove(this.patchGroup)
    if (this.viewer) {
      await this.viewer.dispose()
      this.viewer = null
    }
    this.loadedKey = ''
    this.status = 'idle'
  }

  private async loadSplatAssets(
    primaryUrl: string,
    segmentedObjects: SegmentedSplatObject[],
    key: string,
  ): Promise<void> {
    this.status = 'loading'
    this.lastError = null
    this.objectSceneIndices.clear()

    if (this.viewer) {
      await this.viewer.dispose()
      this.viewer = null
    }

    const crossOriginIsolated = typeof self !== 'undefined' && self.crossOriginIsolated === true
    this.viewer = new GaussianSplats3D.Viewer({
      selfDrivenMode: false,
      threeScene: this.threeScene,
      renderer: this.renderer,
      camera: this.camera,
      useBuiltInControls: false,
      gpuAcceleratedSort: crossOriginIsolated,
      sharedMemoryForWorkers: crossOriginIsolated,
      enableSIMDInSort: true,
      halfPrecisionCovariancesOnGPU: false,
      dynamicScene: true,
      antialiased: false,
      sphericalHarmonicsDegree: 2,
      enableOptionalEffects: true,
      sceneRevealMode: GaussianSplats3D.SceneRevealMode.Instant,
      renderMode: GaussianSplats3D.RenderMode.Always,
      logLevel: GaussianSplats3D.LogLevel.None,
    })

    const sceneList: GaussianSplats3D.SplatSceneOptions[] = [
      {
        path: primaryUrl,
        format: inferSceneFormat(primaryUrl),
        splatAlphaRemovalThreshold: 12,
        showLoadingUI: false,
      },
    ]

    segmentedObjects.forEach((obj, idx) => {
      this.objectSceneIndices.set(obj.objectId, idx + 1)
      sceneList.push({
        path: obj.splatUrl,
        format: inferSceneFormat(obj.splatUrl),
        splatAlphaRemovalThreshold: 12,
        showLoadingUI: false,
      })
    })

    try {
      await this.viewer.addSplatScenes(sceneList, false)
      this.loadedKey = key
      this.status = 'ready'
    } catch (error) {
      this.status = 'error'
      this.lastError = error instanceof Error ? error.message : String(error)
    }
  }

  private applyVisibilityAndTransforms(): void {
    this.rebuildOccludedPatches()
    if (!this.viewer || this.status !== 'ready') {
      return
    }

    const visible = this.mode !== 'box_cad' && this.viewVisible
    const opacity = this.mode === 'hybrid_overlay' ? 0.62 : 1.0
    const quat = calibrationQuaternion(this.calibration)
    const scale = this.calibration.scale > 0 ? this.calibration.scale : 1
    const tx = this.calibration.translationMeters?.x ?? 0
    const ty = (this.calibration.translationMeters?.y ?? 0) + this.calibration.floorOffsetY
    const tz = this.calibration.translationMeters?.z ?? 0

    const shellScene = this.viewer.getSplatScene(0)
    if (shellScene) {
      shellScene.visible = visible
      shellScene.opacity = opacity
      shellScene.position.set(tx, ty, tz)
      shellScene.quaternion.copy(quat)
      shellScene.scale.set(scale, scale, scale)
      shellScene.updateTransform?.(true)
    }

    for (const obj of this.segmentedObjects) {
      const idx = this.objectSceneIndices.get(obj.objectId)
      if (idx === undefined) continue
      const objScene = this.viewer.getSplatScene(idx)
      if (!objScene) continue

      objScene.visible = visible && obj.fallbackMode === 'real_splat'
      objScene.opacity = opacity

      const dx = obj.currentPositionMeters.x - obj.originalCenterMeters.x
      const dy = obj.currentPositionMeters.y - obj.originalCenterMeters.y
      const dz = obj.currentPositionMeters.z - obj.originalCenterMeters.z
      const deltaQuat = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        THREE.MathUtils.degToRad(obj.rotationDegrees),
      )

      const rotatedBase = new THREE.Vector3(tx, ty, tz)
      const origPivot = new THREE.Vector3(
        obj.originalCenterMeters.x,
        obj.originalCenterMeters.y,
        obj.originalCenterMeters.z,
      )
      const shiftedPos = rotatedBase
        .clone()
        .sub(origPivot)
        .applyQuaternion(deltaQuat)
        .add(origPivot)
        .add(new THREE.Vector3(dx, dy, dz))

      objScene.position.copy(shiftedPos)
      objScene.quaternion.copy(deltaQuat.clone().multiply(quat))
      objScene.scale.set(scale, scale, scale)
      objScene.updateTransform?.(true)
    }
  }

  private rebuildOccludedPatches(): void {
    this.clearOccludedPatches()
    if (this.mode === 'box_cad') {
      this.patchGroup.visible = false
      return
    }
    this.patchGroup.visible = true
    for (const obj of this.segmentedObjects) {
      const patch = obj.occludedPatchPlane
      if (!patch) continue
      const movedDistance = Math.hypot(
        obj.currentPositionMeters.x - obj.originalCenterMeters.x,
        obj.currentPositionMeters.z - obj.originalCenterMeters.z,
      )
      const shouldShowPatch =
        obj.fallbackMode !== 'real_splat' ||
        movedDistance > 0.05 ||
        Math.abs(obj.rotationDegrees) > 1
      if (!shouldShowPatch) continue

      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(patch.widthMeters, patch.depthMeters),
        new THREE.MeshStandardMaterial({
          color: patch.patchColorHex,
          roughness: 0.85,
          metalness: 0.02,
          side: THREE.DoubleSide,
        }),
      )
      plane.rotation.x = -Math.PI / 2
      plane.position.set(
        patch.centerMeters.x,
        Math.max(0.002, patch.centerMeters.y),
        patch.centerMeters.z,
      )
      plane.receiveShadow = true
      this.patchGroup.add(plane)
    }
  }

  private clearOccludedPatches(): void {
    while (this.patchGroup.children.length > 0) {
      const child = this.patchGroup.children[0]
      this.patchGroup.remove(child)
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose()
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose())
        } else {
          child.material.dispose()
        }
      }
    }
  }
}

function inferSceneFormat(url: string): number {
  const lower = url.toLowerCase()
  if (lower.includes('.ksplat')) return GaussianSplats3D.SceneFormat.KSplat
  if (lower.includes('.splat')) return GaussianSplats3D.SceneFormat.Splat
  return GaussianSplats3D.SceneFormat.Ply
}

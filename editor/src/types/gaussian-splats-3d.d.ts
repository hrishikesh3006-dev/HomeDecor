declare module '@mkkellogg/gaussian-splats-3d' {
  import type * as THREE from 'three'

  export const SceneFormat: {
    readonly Splat: number
    readonly KSplat: number
    readonly Ply: number
  }

  export const RenderMode: {
    readonly Always: number
    readonly OnChange: number
    readonly Never: number
  }

  export const SceneRevealMode: {
    readonly Default: number
    readonly Gradual: number
    readonly Instant: number
  }

  export const LogLevel: {
    readonly None: number
    readonly Info: number
    readonly Warning: number
    readonly Error: number
  }

  export const SplatRenderMode: {
    readonly ThreeD: number
    readonly TwoD: number
  }

  export const WebXRMode: {
    readonly None: number
    readonly VR: number
    readonly AR: number
  }

  export type SplatSceneOptions = {
    path?: string
    format?: number
    splatAlphaRemovalThreshold?: number
    showLoadingUI?: boolean
    position?: [number, number, number]
    rotation?: [number, number, number, number]
    scale?: [number, number, number]
    progressiveLoad?: boolean
    onProgress?: (percentComplete: number, percentLabel: string, loaderStatus: number) => void
  }

  export type ViewerOptions = {
    selfDrivenMode?: boolean
    threeScene?: THREE.Scene
    renderer?: THREE.WebGLRenderer
    camera?: THREE.Camera
    useBuiltInControls?: boolean
    ignoreDevicePixelRatio?: boolean
    gpuAcceleratedSort?: boolean
    enableSIMDInSort?: boolean
    sharedMemoryForWorkers?: boolean
    integerBasedSort?: boolean
    splatSortDistanceMapPrecision?: number
    halfPrecisionCovariancesOnGPU?: boolean
    dynamicScene?: boolean
    webXRMode?: number
    renderMode?: number
    sceneRevealMode?: number
    antialiased?: boolean
    kernel2DSize?: number
    focalAdjustment?: number
    logLevel?: number
    sphericalHarmonicsDegree?: number
    enableOptionalEffects?: boolean
    optimizeSplatData?: boolean
    inMemoryCompressionLevel?: number
    freeIntermediateSplatData?: boolean
    splatRenderMode?: number
  }

  export type SplatSceneObject = {
    transform: THREE.Matrix4
    position: THREE.Vector3
    quaternion: THREE.Quaternion
    scale: THREE.Vector3
    visible: boolean
    opacity: number
    minimumAlpha: number
    updateTransform?: (dynamicMode?: boolean) => void
  }

  export class Viewer {
    readonly splatMesh: THREE.Object3D & {
      scenes?: SplatSceneObject[]
    }
    constructor(options?: ViewerOptions)
    addSplatScene(path: string, options?: SplatSceneOptions): Promise<void>
    addSplatScenes(scenes: SplatSceneOptions[], showLoadingUI?: boolean): Promise<void>
    getSplatScene(index: number): SplatSceneObject | undefined
    removeSplatScene(index: number, showLoadingUI?: boolean): Promise<void>
    start(): void
    stop(): void
    update(): void
    render(): void
    dispose(): Promise<void>
    setActiveSphericalHarmonicsDegrees(degrees: number): void
  }
}

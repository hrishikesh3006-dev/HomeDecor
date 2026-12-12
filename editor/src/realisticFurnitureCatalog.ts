import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

export type MaterialFinish =
  | 'oak'
  | 'walnut'
  | 'matte_black'
  | 'linen'
  | 'velvet'
  | 'glass'
  | 'steel'

export type FurnitureStyleVariant = {
  variantId: string
  assetId: string
  category: string
  styleName: string
  description: string
  materialFinish: MaterialFinish
  primaryColor: string
  accentColor: string
  modelUrl?: string
  defaultDimensionsMeters: {
    widthMeters: number
    depthMeters: number
    heightMeters: number
  }
}

export const FURNITURE_STYLE_CATALOG: readonly FurnitureStyleVariant[] = [
  {
    variantId: 'table.oak-dining',
    assetId: 'table.dining',
    category: 'table',
    styleName: 'Nordic Oak Table',
    description: 'Solid white oak top with splayed tapered timber legs',
    materialFinish: 'oak',
    primaryColor: '#c69f6e',
    accentColor: '#8d6840',
    defaultDimensionsMeters: { widthMeters: 1.4, depthMeters: 0.8, heightMeters: 0.75 },
  },
  {
    variantId: 'table.walnut-midcentury',
    assetId: 'table.dining',
    category: 'table',
    styleName: 'Walnut Mid-Century Table',
    description: 'Warm dark walnut veneer with bevelled edge and brass ferrules',
    materialFinish: 'walnut',
    primaryColor: '#6f4a32',
    accentColor: '#3f281a',
    defaultDimensionsMeters: { widthMeters: 1.5, depthMeters: 0.85, heightMeters: 0.75 },
  },
  {
    variantId: 'table.glass-modern',
    assetId: 'table.dining',
    category: 'table',
    styleName: 'Tempered Glass & Steel Table',
    description: 'Smoked tempered glass tabletop over matte black steel trestles',
    materialFinish: 'glass',
    primaryColor: '#a6c4cf',
    accentColor: '#252930',
    defaultDimensionsMeters: { widthMeters: 1.35, depthMeters: 0.75, heightMeters: 0.74 },
  },
  {
    variantId: 'desk.oak-studio',
    assetId: 'desk.standard',
    category: 'desk',
    styleName: 'Studio Oak Work Desk',
    description: 'Warm oak desktop with drawer pedestal and brushed steel legs',
    materialFinish: 'oak',
    primaryColor: '#c29a68',
    accentColor: '#303640',
    defaultDimensionsMeters: { widthMeters: 1.3, depthMeters: 0.65, heightMeters: 0.75 },
  },
  {
    variantId: 'desk.matte-black-pro',
    assetId: 'desk.standard',
    category: 'desk',
    styleName: 'Matte Black Workstation',
    description: 'Minimalist charcoal top with monitor riser and steel frame',
    materialFinish: 'matte_black',
    primaryColor: '#2a2f38',
    accentColor: '#566070',
    defaultDimensionsMeters: { widthMeters: 1.4, depthMeters: 0.7, heightMeters: 0.75 },
  },
  {
    variantId: 'bed.linen-upholstered',
    assetId: 'bed.double',
    category: 'bed',
    styleName: 'Linen Upholstered Queen Bed',
    description: 'Tufted oatmeal linen headboard with plush duvet & layered pillows',
    materialFinish: 'linen',
    primaryColor: '#d7cfc3',
    accentColor: '#7c6f62',
    defaultDimensionsMeters: { widthMeters: 1.6, depthMeters: 2.05, heightMeters: 0.95 },
  },
  {
    variantId: 'bed.walnut-platform',
    assetId: 'bed.double',
    category: 'bed',
    styleName: 'Walnut Platform Bed',
    description: 'Low-profile walnut timber platform with slatted headboard',
    materialFinish: 'walnut',
    primaryColor: '#6d4c36',
    accentColor: '#ece7de',
    defaultDimensionsMeters: { widthMeters: 1.55, depthMeters: 2.02, heightMeters: 0.88 },
  },
  {
    variantId: 'chair.ergonomic-mesh',
    assetId: 'chair.desk',
    category: 'chair',
    styleName: 'Ergonomic Task Chair',
    description: 'Contoured charcoal mesh back, armrests, and 5-star caster base',
    materialFinish: 'matte_black',
    primaryColor: '#2d333c',
    accentColor: '#9aa3af',
    defaultDimensionsMeters: { widthMeters: 0.6, depthMeters: 0.6, heightMeters: 0.96 },
  },
  {
    variantId: 'chair.scandi-oak',
    assetId: 'chair.desk',
    category: 'chair',
    styleName: 'Scandinavian Accent Chair',
    description: 'Curved oak backrest with warm linen seat cushion',
    materialFinish: 'oak',
    primaryColor: '#c7a272',
    accentColor: '#ded7cb',
    defaultDimensionsMeters: { widthMeters: 0.54, depthMeters: 0.55, heightMeters: 0.82 },
  },
  {
    variantId: 'sofa.linen-lounge',
    assetId: 'sofa.two-seat',
    category: 'sofa',
    styleName: 'Warm Linen Lounge Sofa',
    description: 'Deep seat cushions, bolster back pillows, and walnut legs',
    materialFinish: 'linen',
    primaryColor: '#cbc3b6',
    accentColor: '#694933',
    defaultDimensionsMeters: { widthMeters: 1.95, depthMeters: 0.92, heightMeters: 0.84 },
  },
  {
    variantId: 'sofa.velvet-emerald',
    assetId: 'sofa.two-seat',
    category: 'sofa',
    styleName: 'Velvet Mid-Century Sofa',
    description: 'Soft moss-slate velvet upholstery with slim tapered legs',
    materialFinish: 'velvet',
    primaryColor: '#486058',
    accentColor: '#8b6a43',
    defaultDimensionsMeters: { widthMeters: 1.9, depthMeters: 0.9, heightMeters: 0.82 },
  },
  {
    variantId: 'wardrobe.oak-sliding',
    assetId: 'wardrobe.standard',
    category: 'wardrobe',
    styleName: 'Natural Oak Wardrobe',
    description: 'Full-height oak cabinet with recessed vertical pulls',
    materialFinish: 'oak',
    primaryColor: '#bc9566',
    accentColor: '#3a3f46',
    defaultDimensionsMeters: { widthMeters: 1.1, depthMeters: 0.6, heightMeters: 2.05 },
  },
  {
    variantId: 'nightstand.walnut',
    assetId: 'drawer.nightstand',
    category: 'nightstand',
    styleName: 'Walnut Bedside Table',
    description: 'Two-drawer walnut nightstand on raised timber legs',
    materialFinish: 'walnut',
    primaryColor: '#6b4933',
    accentColor: '#b59a6a',
    defaultDimensionsMeters: { widthMeters: 0.48, depthMeters: 0.42, heightMeters: 0.56 },
  },
  {
    variantId: 'shelf.industrial-oak',
    assetId: 'shelf.standard',
    category: 'shelf',
    styleName: 'Oak & Steel Bookcase',
    description: 'Open oak shelving framed in slim matte-black steel uprights',
    materialFinish: 'oak',
    primaryColor: '#bd9667',
    accentColor: '#252930',
    defaultDimensionsMeters: { widthMeters: 0.95, depthMeters: 0.36, heightMeters: 1.72 },
  },
]

export function styleVariantsForCategory(category: string): FurnitureStyleVariant[] {
  return FURNITURE_STYLE_CATALOG.filter((item) => item.category === category)
}

export function findStyleVariant(variantId?: string | null): FurnitureStyleVariant | undefined {
  if (!variantId) return undefined
  return FURNITURE_STYLE_CATALOG.find((item) => item.variantId === variantId)
}

export type RoomLightingSample = {
  ambientColorHex: number
  ambientIntensity: number
  keyLightColorHex: number
  keyLightIntensity: number
  fillLightColorHex: number
  fillLightIntensity: number
}

/**
 * Matches virtual Three.js light warmth & exposure to a sampled room floor/wall hex
 * so newly added PBR furniture blends naturally into the 3DGS scan.
 */
export function sampleRoomLightingWarmth(roomSampleHex = '#c9beae'): RoomLightingSample {
  const color = new THREE.Color(roomSampleHex)
  const hsl = { h: 0, s: 0, l: 0 }
  color.getHSL(hsl)
  const brightness = THREE.MathUtils.clamp(hsl.l, 0.25, 0.85)
  const warmTint = new THREE.Color().setHSL(hsl.h, Math.min(hsl.s * 0.65, 0.28), 0.92)
  const fillTint = new THREE.Color().setHSL((hsl.h + 0.5) % 1, 0.08, 0.86)

  return {
    ambientColorHex: warmTint.getHex(),
    ambientIntensity: 0.85 + brightness * 0.55,
    keyLightColorHex: warmTint.getHex(),
    keyLightIntensity: 1.2 + brightness * 0.8,
    fillLightColorHex: fillTint.getHex(),
    fillLightIntensity: 0.45 + brightness * 0.25,
  }
}

let cachedContactShadowTexture: THREE.Texture | null | undefined

function getContactShadowTexture(): THREE.Texture | null {
  if (cachedContactShadowTexture !== undefined) {
    return cachedContactShadowTexture
  }
  if (typeof document === 'undefined') {
    cachedContactShadowTexture = null
    return null
  }
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    cachedContactShadowTexture = null
    return null
  }
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.08, size / 2, size / 2, size * 0.49)
  grad.addColorStop(0, 'rgba(10, 12, 16, 0.56)')
  grad.addColorStop(0.55, 'rgba(10, 12, 16, 0.28)')
  grad.addColorStop(1, 'rgba(10, 12, 16, 0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)
  const texture = new THREE.CanvasTexture(canvas)
  texture.needsUpdate = true
  cachedContactShadowTexture = texture
  return texture
}

export function createContactShadowPlane(widthMeters: number, depthMeters: number): THREE.Mesh {
  const shadowWidth = Math.max(0.25, widthMeters * 1.18)
  const shadowDepth = Math.max(0.25, depthMeters * 1.18)
  const geometry = new THREE.PlaneGeometry(shadowWidth, shadowDepth)
  const shadowMap = getContactShadowTexture()
  const material = new THREE.MeshBasicMaterial({
    color: 0x05070a,
    ...(shadowMap ? { map: shadowMap } : {}),
    transparent: true,
    opacity: shadowMap ? 0.92 : 0.28,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  })
  const plane = new THREE.Mesh(geometry, material)
  plane.name = 'furniture.contactShadow'
  plane.rotation.x = -Math.PI / 2
  plane.position.y = 0.004
  plane.renderOrder = 1
  return plane
}

const grainTextureCache = new Map<string, THREE.Texture>()

export function createPbrMaterialForFinish(
  finish: MaterialFinish,
  tintHex: string,
): THREE.MeshStandardMaterial {
  const baseColor = new THREE.Color(tintHex)
  if (finish === 'glass') {
    return new THREE.MeshStandardMaterial({
      color: baseColor,
      roughness: 0.08,
      metalness: 0.12,
      transparent: true,
      opacity: 0.46,
    })
  }
  if (finish === 'steel' || finish === 'matte_black') {
    return new THREE.MeshStandardMaterial({
      color: baseColor,
      roughness: finish === 'steel' ? 0.28 : 0.62,
      metalness: finish === 'steel' ? 0.85 : 0.22,
    })
  }
  const map = proceduralSurfaceTexture(finish, tintHex)
  return new THREE.MeshStandardMaterial({
    color: map ? 0xffffff : baseColor,
    ...(map ? { map } : {}),
    roughness: finish === 'velvet' ? 0.92 : finish === 'linen' ? 0.86 : 0.48,
    metalness: 0.04,
  })
}

function proceduralSurfaceTexture(finish: MaterialFinish, tintHex: string): THREE.Texture | null {
  if (typeof document === 'undefined') {
    return null
  }
  const key = `${finish}:${tintHex}`
  const existing = grainTextureCache.get(key)
  if (existing) {
    return existing
  }
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    return null
  }

  ctx.fillStyle = tintHex
  ctx.fillRect(0, 0, 128, 128)

  if (finish === 'oak' || finish === 'walnut') {
    ctx.strokeStyle = finish === 'oak' ? 'rgba(92, 60, 28, 0.16)' : 'rgba(24, 12, 6, 0.24)'
    for (let y = 0; y < 128; y += 3) {
      ctx.beginPath()
      ctx.lineWidth = (y % 9 === 0) ? 1.4 : 0.7
      ctx.moveTo(0, y)
      ctx.bezierCurveTo(42, y + Math.sin(y * 0.25) * 2.5, 86, y - Math.cos(y * 0.2) * 2.5, 128, y)
      ctx.stroke()
    }
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'
    for (let y = 0; y < 128; y += 4) {
      ctx.fillRect(0, y, 128, 1)
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.05)'
    for (let x = 0; x < 128; x += 4) {
      ctx.fillRect(x, 0, 1, 128)
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  grainTextureCache.set(key, texture)
  return texture
}

const gltfLoader = new GLTFLoader()

export async function loadGlbFurnitureModel(
  modelUrl: string,
  targetDimensions: { x: number; y: number; z: number },
): Promise<THREE.Group> {
  const gltf = await gltfLoader.loadAsync(modelUrl)
  const wrapper = new THREE.Group()
  const modelRoot = gltf.scene
  const bbox = new THREE.Box3().setFromObject(modelRoot)
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  bbox.getSize(size)
  bbox.getCenter(center)

  const scaleX = size.x > 1e-4 ? targetDimensions.x / size.x : 1
  const scaleY = size.y > 1e-4 ? targetDimensions.y / size.y : 1
  const scaleZ = size.z > 1e-4 ? targetDimensions.z / size.z : 1
  const uniformScale = Math.min(scaleX, scaleY, scaleZ)

  modelRoot.scale.setScalar(uniformScale)
  modelRoot.position.set(-center.x * uniformScale, -bbox.min.y * uniformScale, -center.z * uniformScale)
  modelRoot.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true
      child.receiveShadow = true
    }
  })

  wrapper.add(modelRoot)
  wrapper.add(createContactShadowPlane(targetDimensions.x, targetDimensions.z))
  return wrapper
}

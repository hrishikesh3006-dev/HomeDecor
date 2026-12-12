import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  assertCamelCaseBridgePayload,
  defaultSplatCalibrationTransform,
  splatCalibrationFromSnakeCase,
  splatCalibrationToSnakeCase,
} from '../../packages/spatialContracts.ts'
import {
  createEditorInitializeMessage,
  serializeEditorBridgeMessage,
} from '../src/features/editor/editorBridge.ts'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const sampleProject = {
  id: 'demo',
  name: 'Bedroom',
  status: 'succeeded',
  statusLabel: '3D Ready',
  tone: 'success',
  imageCount: 8,
  updatedAtLabel: 'Just now',
  coverMode: 'placeholder',
  description: 'Sample project',
}

// 1. Valid camelCase bridge message with splat payload succeeds
const validMessage = createEditorInitializeMessage({
  project: sampleProject,
  requestId: 'verify-splat-bridge-1',
  route: '/projects/demo/editor',
  splatAssetUrl: 'http://127.0.0.1:8000/artifacts/demo/room_pruned.ply',
  reconstructionMode: 'splat_immersive',
  splatCalibrationTransform: {
    ...defaultSplatCalibrationTransform(),
    scale: 2.5,
    floorOffsetY: -0.4,
    confirmedByUser: true,
  },
})
assert.equal(validMessage.payload.reconstructionMode, 'splat_immersive')
assert.equal(
  validMessage.payload.splatAssetUrl,
  'http://127.0.0.1:8000/artifacts/demo/room_pruned.ply',
)

// 2. Serialization rejects snake_case keys
assert.throws(
  () =>
    serializeEditorBridgeMessage({
      type: 'roomforge.scene.initialize',
      version: 1,
      payload: {
        splat_asset_url: 'http://127.0.0.1:8000/artifacts/demo/room_pruned.ply',
      },
    }),
  /strict camelCase/,
)

// 3. Serialization rejects Firebase/Firestore-coupled objects
class FakeFirestoreClient {
  app = 'firebase'
}
assert.throws(
  () =>
    assertCamelCaseBridgePayload({
      projectId: 'demo',
      firestoreRef: new FakeFirestoreClient(),
    }),
  /forbidden|disallowed class instance/i,
)
assert.throws(
  () =>
    assertCamelCaseBridgePayload({
      _firestore: {},
    }),
  /Firebase\/Firestore reference is forbidden/,
)

// 4. Verify editor/ contains zero Firebase SDK imports
const editorFiles = [
  'editor/src/runtime.ts',
  'editor/src/bridge.ts',
  'editor/src/bridge/editorBridge.ts',
  'editor/src/splatRenderer.ts',
  'editor/src/splatCalibration.ts',
  'editor/src/walkthroughControls.ts',
]
for (const relPath of editorFiles) {
  const source = readFileSync(resolve(rootDir, relPath), 'utf8')
  assert.equal(
    /from\s+['"]firebase\//.test(source),
    false,
    `${relPath} must never import Firebase SDKs`,
  )
}

// 5. Verify snake_case <-> camelCase round-trip for Firestore & FastAPI
const camelTransform = {
  ...defaultSplatCalibrationTransform(),
  scale: 1.85,
  rotationEuler: { x: 0.05, y: 1.57, z: -0.02 },
  floorOffsetY: -0.35,
  confirmedByUser: true,
}
const snakeTransform = splatCalibrationToSnakeCase(camelTransform)
assert.equal(snakeTransform.floor_offset_y, -0.35)
assert.equal(snakeTransform.confirmed_by_user, true)
assert.deepEqual(splatCalibrationFromSnakeCase(snakeTransform), camelTransform)

// 6. Verify Firestore security rules enforce project ownership on splat_scenes
const rulesSource = readFileSync(resolve(rootDir, 'app/firestore.rules'), 'utf8')
assert.ok(rulesSource.includes('match /projects/{projectId}/splat_scenes/{sceneId}'))
assert.ok(rulesSource.includes('validSplatSceneWrite(projectId, sceneId)'))
assert.ok(rulesSource.includes('ownsProject(projectId)'))
assert.ok(rulesSource.includes('splat_calibration_transform'))

console.log('Bridge camelCase/Firebase isolation and splat Firestore rules verified')

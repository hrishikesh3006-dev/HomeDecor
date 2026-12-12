import * as THREE from 'three'

import {
  BRIDGE_VERSION,
  isBridgeMessage,
  postBridgeMessage,
  type BridgePayload,
  type BridgeMessage,
} from './bridge'
import {
  cameraSnapshotForRoom,
  isCameraAction,
  shouldAnimateCamera,
  type CameraAction,
  type CameraSnapshot,
} from './cameraControls'
import {
  captureRoleSummary,
  captureSessionFromBridgePayload,
  type CaptureSessionForSceneUnderstanding,
} from './captureSession'
import {
  candidateCategoryOptions,
  candidateTrayItems,
  placeCandidateInModel,
  releaseCandidatePlacementInModel,
  rejectCandidateInModel,
  updateCandidateCategoryInModel,
} from './candidateTray'
import {
  confirmAllPlacedObjectsInModel,
  confirmSelectedObjectInModel,
} from './confirmationModel'
import {
  addFurnitureToModel,
  editSelectedFurnitureInModel,
  furnitureDefaults,
  selectedFurniture as selectedFurnitureFromModel,
  selectedFurnitureSummary,
  selectionVisualTokens,
  selectFurnitureInModel,
  type FurnitureEditAction,
} from './furnitureModel'
import {
  furnitureFootprintCornersAt,
  furnitureMagneticSnapPosition,
  signedPlanAngleDeltaDegrees,
  snappedRotationDegrees as snappedRotationDegreesForPlan,
} from './furniturePlacement'
import {
  clampFixtureOffsetForWall,
  editSelectedFixtureInModel,
  placeFixtureCandidateInModel,
  selectFixtureInModel,
  selectedFixture as selectedFixtureFromModel,
  selectedFixtureSummary,
  type FixtureEditAction,
} from './fixtureModel'
import {
  furnitureOutsideRoom,
  measurementSummaryForModel,
  placementWarningForModel,
} from './measurementGuidance'
import { createRoomObjectAssetGroup } from './roomObjectAssets'
import {
  computeSceneCoverage,
  coverageGuidanceText,
  type SceneCoverageSummary,
} from './sceneCoverage'
import { applyMetricPlacementToCandidates } from './scenePlacement'
import {
  defaultSpatialModel,
  roomBounds,
  spatialModelFromBridgePayload,
  type FurnitureCategory,
  type FurnitureObject,
  type SpatialModel,
  type StructuralFixtureObject,
  type ViewMode,
} from './spatialModel'
import {
  furnitureSizePriorForCategory,
  structuralFixtureSizePriorForCategory,
} from './sizePriors.ts'
import { SplatSceneManager } from './splatRenderer.ts'
import {
  alignPrimaryWallRotationY,
  computeFloorLevelingFromPoints,
  computeUniformMetricScale,
  type CalibrationStep,
} from './splatCalibration.ts'
import {
  WALKTHROUGH_EYE_HEIGHT_METERS,
  WalkthroughController,
  roomBoundsFromMetricSize,
} from './walkthroughControls.ts'
import {
  findStyleVariant,
  loadGlbFurnitureModel,
  sampleRoomLightingWarmth,
  styleVariantsForCategory,
  type FurnitureStyleVariant,
} from './realisticFurnitureCatalog.ts'
import {
  createSplatCalibrationUpdatedMessage,
} from './bridge/editorBridge.ts'
import {
  isReconstructionMode,
  type ReconstructionMode,
  type Vector3Contract,
} from '../../packages/spatialContracts.ts'

export type EditorRuntimeMountOptions = {
  chrome?: 'full' | 'embedded'
  postMessage?: (message: BridgeMessage) => void
}

export type EditorRuntimeHandle = {
  dispatch: (message: BridgeMessage) => void
  unmount: () => void
}

export function mountRoomForgeEditorRuntime(app: HTMLElement, options: EditorRuntimeMountOptions = {}): EditorRuntimeHandle {
  if (!app) {
    throw new Error('Missing editor root element.')
  }

  const cleanupCallbacks: Array<() => void> = []
  let animationFrame: number | null = null
  let mounted = true

  function addWindowEventListener<K extends keyof WindowEventMap>(
    type: K,
    listener: (event: WindowEventMap[K]) => void,
    listenerOptions?: boolean | AddEventListenerOptions,
  ): void {
    window.addEventListener(type, listener as EventListener, listenerOptions)
    cleanupCallbacks.push(() => window.removeEventListener(type, listener as EventListener, listenerOptions))
  }

const catalogFurnitureItems: Array<{
  category: FurnitureCategory
  label: string
  note: string
}> = [
  { category: 'bed', label: 'Bed', note: 'sleep zone' },
  { category: 'desk', label: 'Desk', note: 'work surface' },
  { category: 'chair', label: 'Chair', note: 'seating' },
  { category: 'wardrobe', label: 'Wardrobe', note: 'wall aligned' },
  { category: 'dresser', label: 'Dresser', note: 'drawer storage' },
  { category: 'nightstand', label: 'Nightstand', note: 'bedside drawer' },
  { category: 'sofa', label: 'Sofa', note: 'lounge seating' },
  { category: 'table', label: 'Table', note: 'shared surface' },
  { category: 'shelf', label: 'Shelf', note: 'vertical storage' },
  { category: 'cabinet', label: 'Cabinet', note: 'low storage' },
  { category: 'human', label: 'Human', note: 'standing scale' },
  { category: 'custom', label: 'Custom', note: 'generic proxy' },
]

const furnitureCatalogMarkup = catalogFurnitureItems
  .map((item) => {
    const prior = furnitureSizePriorForCategory(item.category)
    const label = item.label
    const note = item.note
    return `<button class="obj-tile" type="button" draggable="true" data-furniture-category="${item.category}" aria-label="${`Drag ${item.label} onto the 2D floor plan`}">
      <strong>${label}</strong>
      <span>${prior.size.widthMeters.toFixed(1)} x ${prior.size.depthMeters.toFixed(1)} m</span>
      <small>${note} · ${'drag to place'}</small>
    </button>`
  })
  .join('')

const fixtureCatalogItems: Array<{
  category: 'window' | 'door'
  label: string
  note: string
}> = [
  { category: 'window', label: 'Window', note: 'move along wall' },
  { category: 'door', label: 'Door', note: 'wall opening' },
]

const fixtureCatalogMarkup = fixtureCatalogItems
  .map((item) => {
    const prior = structuralFixtureSizePriorForCategory(item.category)
    const label = item.label
    const note = item.note
    return `<button class="obj-tile fixture-tile" type="button" data-fixture-create="${item.category}" aria-label="${`Add ${item.label} to the front wall`}">
      <strong>${label}</strong>
      <span>${prior.size.x.toFixed(1)} x ${prior.size.y.toFixed(1)} m</span>
      <small>${note} · ${'click to add'}</small>
    </button>`
  })
  .join('')

app.innerHTML = `
<section class="editor-shell" data-editor-chrome="${options.chrome === 'embedded' ? 'embedded' : 'full'}">
  <header class="editor-topbar" aria-label="${'Editor top bar'}">
    <div class="editor-project">
      <strong>${'Bedroom remodel'}</strong>
      <span>${'meters coordinate space · autosave on'}</span>
    </div>
    <div class="editor-top-actions">
      <button id="top-undo" type="button" aria-label="${'Undo geometry edit'}">${'Undo'}</button>
      <button id="top-redo" type="button" aria-label="${'Redo geometry edit'}">${'Redo'}</button>
      <button id="save-layout" type="button">${'Save'}</button>
      <span class="state-pill confirmed" id="editor-save-state">${'saved'}</span>
      <button id="export-layout" type="button">${'Export'}</button>
    </div>
  </header>
  <div class="editor-stage">
  <nav class="tool-rail" aria-label="${'Editor tools'}">
    <button type="button" data-editor-tool="select" aria-pressed="true" title="${'Select'}" aria-label="${'Select'}">S</button>
    <button type="button" data-editor-tool="move" aria-pressed="false" title="${'Move and rotate objects'}" aria-label="${'Move and rotate objects'}">↔</button>
    <button type="button" data-editor-tool="furniture" aria-controls="left-tool-panel" aria-expanded="false" aria-pressed="false" title="${'Furniture catalog'}" aria-label="${'Furniture catalog'}">${'Obj'}</button>
    <button type="button" data-editor-tool="measure" aria-pressed="false" title="${'Measure distance'}" aria-label="${'Measure distance'}">⌖</button>
    <button type="button" data-editor-tool="layers" aria-pressed="false" title="${'Layers'}" aria-label="${'Layers'}">L</button>
  </nav>
  <aside class="left-tool-panel" id="left-tool-panel" aria-label="${'Furniture and opening presets'}" aria-hidden="true" hidden>
    <div class="left-tool-panel-header">
      <div>
        <p class="eyebrow">${'Objects'}</p>
        <h2>${'Furniture candidates'}</h2>
      </div>
      <span class="state-pill measurement">${'drag/drop'}</span>
    </div>
    <div class="left-tool-panel-header left-tool-panel-subhead">
      <div>
        <p class="eyebrow">${'Walkthrough style'}</p>
        <h2>${'Furniture look'}</h2>
      </div>
    </div>
    <div id="style-variant-picker" class="style-variant-picker" aria-label="${'Select furniture style for walkthrough'}">
      <p class="style-picker-hint">${'Select a category below to pick a realistic finish, or load a custom .glb URL:'}</p>
      <div id="style-variant-list" class="style-variant-list"></div>
      <label class="custom-glb-row">
        <span>${'Custom .glb URL (optional)'}</span>
        <input id="custom-glb-url" type="url" placeholder="https://.../chair.glb" />
      </label>
    </div>
    <div class="object-catalog object-catalog-sidebar" aria-label="${'Drag furniture presets onto the canvas'}">
      ${furnitureCatalogMarkup}
    </div>
    <div class="left-tool-panel-header left-tool-panel-subhead">
      <div>
        <p class="eyebrow">${'Openings'}</p>
        <h2>${'Windows and doors'}</h2>
      </div>
    </div>
    <div class="object-catalog object-catalog-sidebar" aria-label="${'Add structural openings to the wall'}">
      ${fixtureCatalogMarkup}
    </div>
  </aside>
  <div class="viewport" aria-label="${'RoomForge editor viewport'}">
    <div class="viewport-toolbar" aria-label="${'Planning view controls'}">
      <button id="view-2d" type="button" aria-label="${'Show 2D planning view'}" aria-pressed="true">2D</button>
      <button id="view-3d" type="button" aria-label="${'Show 3D inspection view'}" aria-pressed="false">3D</button>
      <button id="view-split" type="button" aria-label="${'Show split planning view'}" aria-pressed="false">Split</button>
      <button id="view-walkthrough" type="button" aria-label="${'Show first-person walkthrough view'}" aria-pressed="false">Walk</button>
    </div>
    <div class="viewport-splat-toolbar" role="toolbar" aria-label="${'3D reconstruction mode and calibration'}">
      <button type="button" data-reconstruction-mode="box_cad" aria-pressed="true">${'CAD'}</button>
      <button type="button" data-reconstruction-mode="splat_immersive" aria-pressed="false">${'3DGS Room'}</button>
      <button type="button" data-reconstruction-mode="hybrid_overlay" aria-pressed="false">${'Hybrid'}</button>
      <button type="button" id="toggle-splat-calibration" aria-pressed="false">${'Calibrate 3DGS'}</button>
    </div>
    <div class="walkthrough-hud" id="walkthrough-hud" role="region" aria-label="${'Walkthrough controls'}" hidden>
      <button type="button" id="walkthrough-lock-pointer">${'Mouse Look (WASD)'}</button>
      <button type="button" id="walkthrough-reset-height">${'Eye 1.65 m'}</button>
      <button type="button" data-walkthrough-step="forward" aria-label="${'Step forward'}">↑</button>
      <button type="button" data-walkthrough-step="backward" aria-label="${'Step backward'}">↓</button>
      <button type="button" data-walkthrough-step="left" aria-label="${'Strafe left'}">←</button>
      <button type="button" data-walkthrough-step="right" aria-label="${'Strafe right'}">→</button>
      <button type="button" data-walkthrough-turn="-25" aria-label="${'Turn left'}">⟲</button>
      <button type="button" data-walkthrough-turn="25" aria-label="${'Turn right'}">⟳</button>
      <select id="walkthrough-corner-select" aria-label="${'Teleport to room corner'}">
        <option value="0">${'Front-Left Corner'}</option>
        <option value="1">${'Front-Right Corner'}</option>
        <option value="2">${'Back-Right Corner'}</option>
        <option value="3">${'Back-Left Corner'}</option>
        <option value="4">${'Room Center'}</option>
      </select>
    </div>
    <div class="splat-calibration-hud" id="splat-calibration-hud" role="region" aria-label="${'3DGS metric calibration gizmo'}" hidden>
      <strong id="splat-calibration-status">${'Step 1/3: Click 3 points on the floor'}</strong>
      <div class="splat-calibration-actions">
        <button type="button" data-calibration-step="floor_level">${'1. Floor (3 pts)'}</button>
        <button type="button" data-calibration-step="wall_align">${'2. Wall (2 pts)'}</button>
        <button type="button" data-calibration-step="metric_ruler">${'3. Ruler (2 pts)'}</button>
        <label class="splat-ruler-length">
          <span>${'Wall m'}</span>
          <input id="splat-ruler-known-meters" type="number" min="0.5" max="30" step="0.05" value="4.20" />
        </label>
        <button type="button" id="splat-calibration-confirm">${'Confirm'}</button>
        <button type="button" id="splat-calibration-reset">${'Reset'}</button>
      </div>
    </div>
    <div class="canvas-toolbar" role="toolbar" aria-label="${'Canvas tools'}">
      <button type="button" data-camera-action="fit">${'Fit'}</button>
      <button type="button" data-camera-action="reset">${'Reset'}</button>
      <button type="button" data-zoom-action="out" aria-label="${'Zoom out'}">-</button>
      <button type="button" data-zoom-action="in" aria-label="${'Zoom in'}">+</button>
      <button type="button" data-canvas-toggle="snap" aria-pressed="true">${'Snap'}</button>
      <button type="button" data-canvas-toggle="grid" aria-pressed="true">${'Grid'}</button>
    </div>
    <div class="viewport-layer-controls" aria-label="${'Candidate layer visibility'}">
      <button type="button" data-layer-toggle="furniture" aria-pressed="true">
        <span class="layer-dot furniture" aria-hidden="true"></span>${'Furniture'}
      </button>
      <button type="button" data-layer-toggle="fixtures" aria-pressed="true">
        <span class="layer-dot fixtures" aria-hidden="true"></span>${'Fixtures'}
      </button>
      <button type="button" data-layer-toggle="boundaries" aria-pressed="true">
        <span class="layer-dot boundaries" aria-hidden="true"></span>${'Boundaries'}
      </button>
      <button type="button" data-layer-toggle="lowConfidence" aria-pressed="true">
        <span class="layer-dot low-confidence" aria-hidden="true"></span>${'Low confidence'}
      </button>
    </div>
    <div class="viewport-measurements" id="measurement-status" role="status" aria-live="polite">
      ${'Room 4.20 m x 3.60 m'}
    </div>
    <div class="viewport-plan-hint" id="plan-hint" role="status" aria-live="polite">
      ${'2D top plan: drag furniture from the catalog, then click and drag placed objects.'}
    </div>
    <aside class="selected-furniture-panel" id="selected-furniture-panel" data-object-type="none" role="dialog" aria-modal="false" aria-labelledby="selected-furniture-panel-title" aria-label="${'Selected object size controls'}" hidden>
      <div class="selected-furniture-panel-head">
        <button type="button" data-selected-panel-action="back" aria-label="${'Back to room selection'}">‹</button>
        <div>
          <strong id="selected-furniture-panel-title">${'Furniture'}</strong>
          <span id="selected-furniture-panel-source">${'catalog model'}</span>
        </div>
      </div>
      <div class="selected-furniture-preview" id="selected-furniture-preview" aria-hidden="true"></div>
      <div class="selected-furniture-dimensions">
        <span>${'Dimensions'}</span>
        <strong id="selected-furniture-panel-dimensions">--</strong>
      </div>
      <div class="selected-furniture-size-grid" aria-label="${'Resize selected object'}">
        <label>
          <span>${'Width'}</span>
          <input type="number" min="0.2" step="0.05" inputmode="decimal" data-selected-size-field="width" />
          <output data-selected-size-output="width">--</output>
        </label>
        <label>
          <span>${'Depth'}</span>
          <input type="number" min="0.2" step="0.05" inputmode="decimal" data-selected-size-field="depth" />
          <output data-selected-size-output="depth">--</output>
        </label>
        <label>
          <span>${'Height'}</span>
          <input type="number" min="0.2" step="0.05" inputmode="decimal" data-selected-size-field="height" />
          <output data-selected-size-output="height">--</output>
        </label>
      </div>
      <div class="selected-furniture-panel-actions" aria-label="${'Selected furniture actions'}">
        <button type="button" data-furniture-edit="rotate-left" aria-label="${'Rotate left'}">⟲</button>
        <button type="button" data-furniture-edit="rotate-right" aria-label="${'Rotate right'}">⟳</button>
        <button type="button" data-furniture-edit="flip-horizontal" aria-label="${'Flip horizontal'}">⇋</button>
        <button type="button" data-furniture-edit="flip-vertical" aria-label="${'Flip vertical'}">⇅</button>
        <button type="button" data-furniture-edit="delete" aria-label="${'Delete selected furniture'}">⌫</button>
      </div>
    </aside>
    <div class="selected-furniture-toolbar" id="selected-furniture-toolbar" role="toolbar" aria-label="${'Selected furniture quick actions'}" hidden>
      <button type="button" data-furniture-edit="rotate-left" aria-label="${'Rotate left'}">⟲</button>
      <button type="button" data-furniture-edit="rotate-right" aria-label="${'Rotate right'}">⟳</button>
      <button type="button" data-furniture-edit="flip-horizontal" aria-label="${'Flip horizontal'}">⇋</button>
      <button type="button" data-furniture-edit="flip-vertical" aria-label="${'Flip vertical'}">⇅</button>
      <button type="button" data-furniture-edit="delete" aria-label="${'Delete selected furniture'}">⌫</button>
    </div>
    <div class="viewport-warning" id="placement-status" role="status" aria-live="assertive" hidden>
      ${'Placement warning'}
    </div>
    <canvas
      class="editor-canvas"
      aria-describedby="measurement-status scene-status inspector-status placement-summary"
      aria-label="${'Three.js reconstruction viewport'}"
      role="application"
      tabindex="0"
    ></canvas>
    <div class="viewport-status-strip" id="scene-status" role="status" aria-live="polite">
      ${'Initializing metric room scene'}
    </div>
    <div class="viewport-cv-readout" aria-hidden="true">
      <span>${'source image canvas'}</span>
      <strong>${'CV overlay active'}</strong>
    </div>
  </div>
  <aside class="status-panel" aria-label="${'Inspector and status'}">
    <p class="eyebrow">${'RoomForge editor'}</p>
    <h1>${'Planning editor'}</h1>
    <dl class="status-list">
      <div>
        <dt>${'Bridge'}</dt>
        <dd id="bridge-status" role="status" aria-live="polite">${'Waiting for Flutter shell'}</dd>
      </div>
      <div>
        <dt>${'OpenCV runtime'}</dt>
        <dd id="opencv-status" role="status" aria-live="polite">${'Loading worker assets'}</dd>
      </div>
      <div>
        <dt>${'Capture images'}</dt>
        <dd id="capture-session-status" role="status" aria-live="polite">${'No capture session images'}</dd>
      </div>
      <div>
        <dt>${'Viewport'}</dt>
        <dd id="viewport-status">${'Sizing scene'}</dd>
      </div>
      <div>
        <dt>${'Geometry'}</dt>
        <dd id="geometry-status">${'Candidate and confirmed overlays visible'}</dd>
      </div>
      <div>
        <dt>${'Scene'}</dt>
        <dd id="spatial-status" role="status" aria-live="polite">${'Waiting for metric floor plan'}</dd>
      </div>
      <div>
        <dt>${'Inspector'}</dt>
        <dd id="inspector-status" role="status" aria-live="polite">${'Selected room shell'}</dd>
      </div>
      <div>
        <dt>${'Placement'}</dt>
        <dd id="placement-summary" role="status" aria-live="polite">${'All objects inside room bounds'}</dd>
      </div>
    </dl>
    <section class="panel-section" aria-labelledby="opencv-review-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'OpenCV review'}</p>
          <h2 id="opencv-review-title">${'Candidate outline'}</h2>
        </div>
        <span class="state-pill warning">${'Needs review'}</span>
      </div>
      <dl class="compact-metrics">
        <div>
          <dt>${'Candidates'}</dt>
          <dd id="candidate-count">${'1 set'}</dd>
        </div>
        <div>
          <dt>${'Confidence'}</dt>
          <dd id="candidate-confidence">0.72</dd>
        </div>
      </dl>
      <div class="candidate-state-row" aria-label="${'Candidate review states'}">
        <span class="state-pill candidate">${'candidate'}</span>
        <span class="state-pill warning">${'low confidence'}</span>
        <span class="state-pill confirmed">${'accepted'}</span>
      </div>
      <div class="outline-validity-panel" id="outline-validity-panel" role="status" aria-live="polite">
        <span class="state-pill confirmed" id="outline-validity-state">${'valid polygon'}</span>
        <span id="outline-summary">${'4 points · 15.1 m² · image pixels'}</span>
      </div>
      <div class="geometry-controls" aria-label="${'Geometry correction controls'}">
        <button id="accept-candidate" type="button">${'Accept candidate'}</button>
        <button id="confirm-outline" type="button">${'Confirm outline'}</button>
        <button id="manual-outline" type="button">${'Manual rectangle'}</button>
        <button id="orthogonalize-outline" type="button">${'Right angle'}</button>
        <button id="add-corner" type="button">${'Add corner'}</button>
        <button id="delete-corner" type="button">${'Delete corner'}</button>
        <button id="undo-geometry" type="button">${'Undo'}</button>
        <button id="redo-geometry" type="button">${'Redo'}</button>
        <button id="reset-candidate" type="button">${'Reset'}</button>
      </div>
    </section>
    <section class="panel-section" aria-labelledby="candidate-tray-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'Auto placement'}</p>
          <h2 id="candidate-tray-title">${'Editable CV draft'}</h2>
        </div>
        <span class="state-pill" id="candidate-tray-count">${'0 draft items'}</span>
      </div>
      <p class="helper-text" id="candidate-tray-status" role="status" aria-live="polite">${'No auto-placement draft loaded.'}</p>
      <div class="candidate-tray-list" id="candidate-tray-list" role="list" aria-label="${'Editable CV draft items'}"></div>
    </section>
    <section class="panel-section" aria-labelledby="scale-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'Scale'}</p>
          <h2 id="scale-title">${'Metric floor plan'}</h2>
        </div>
        <span class="state-pill measurement" id="scale-state">${'reference selected'}</span>
      </div>
      <div class="reference-line-list" id="reference-line-list" aria-label="${'Reference wall segment'}"></div>
      <label class="field-label" for="known-wall-length">${'Known wall length'}</label>
      <div class="scale-input-row">
        <input
          id="known-wall-length"
          type="number"
          min="0.1"
          step="0.01"
          value="4.20"
          inputmode="decimal"
          aria-describedby="scale-status"
        />
        <span aria-hidden="true">m</span>
      </div>
      <div class="scale-summary-grid" aria-label="${'Scale calibration summary'}">
        <div>
          <strong id="scale-ratio">142 px/m</strong>
          <span>${'conversion ratio'}</span>
        </div>
        <div>
          <strong id="scale-error">±0.0%</strong>
          <span>${'estimated error'}</span>
        </div>
      </div>
      <div class="scale-recalculate-notice" id="scale-recalculate-notice" hidden>
        ${'Outline changed. Recalculate scale before exporting.'}
      </div>
      <p class="helper-text" id="scale-status">${'Use the longest trusted wall to anchor image pixels into meters.'}</p>
      <button id="generate-floor-plan" type="button">${'Apply scale'}</button>
    </section>
    <section class="panel-section" aria-labelledby="floor-plan-review-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'Plan review'}</p>
          <h2 id="floor-plan-review-title">${'Floor plan review'}</h2>
        </div>
        <span class="state-pill confirmed" id="floor-plan-state">${'metric ready'}</span>
      </div>
      <div class="review-metrics-grid" aria-label="${'Metric floor plan summary'}">
        <div>
          <strong id="review-room-size">4.20 x 3.60 m</strong>
          <span>${'room size'}</span>
        </div>
        <div>
          <strong id="review-coordinate-space">meters</strong>
          <span>${'coordinate space'}</span>
        </div>
      </div>
      <div class="warning-rail" id="floor-warning-rail" role="list" aria-label="${'Floor plan warnings'}"></div>
      <div class="artifact-grid" id="floor-artifact-grid" aria-label="${'Generated artifacts'}"></div>
      <div class="proceed-controls" aria-label="${'Floor plan proceed controls'}">
        <button id="review-candidates" type="button">${'Review draft'}</button>
        <button id="return-correction" type="button">${'Manual correction'}</button>
        <button id="proceed-editor" type="button">${'Proceed to editor'}</button>
      </div>
    </section>
    <section class="panel-section" aria-labelledby="furniture-catalog-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'Objects'}</p>
          <h2 id="furniture-catalog-title">${'Furniture catalog'}</h2>
        </div>
        <span class="state-pill" id="furniture-count">${'0 objects'}</span>
      </div>
      <p class="helper-text" id="furniture-catalog-status">${'Choose a preset to place it inside the measured room.'}</p>
      <div class="object-state-row" aria-label="${'Object state legend'}">
        <span class="state-pill candidate">${'candidate'}</span>
        <span class="state-pill confirmed">${'confirmed'}</span>
        <span class="state-pill selected">${'selected'}</span>
        <span class="state-pill collision">${'collision'}</span>
      </div>
      <div class="object-catalog furniture-controls" aria-label="${'Furniture catalog'}">
        ${furnitureCatalogMarkup}
      </div>
      <div class="furniture-object-list" id="furniture-object-list" role="list" aria-label="${'Placed furniture objects'}"></div>
    </section>
    <section class="panel-section" aria-labelledby="selection-inspector-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'Inspector'}</p>
          <h2 id="selection-inspector-title">${'Selected object'}</h2>
        </div>
        <span class="state-pill" id="selection-state">${'Room'}</span>
      </div>
      <div class="selected-object-card" id="selected-object-card" aria-label="${'Selected object summary'}">
        <div class="selected-object-header">
          <strong id="selected-object-title">${'Room shell'}</strong>
          <span id="selected-object-source">${'meters coordinate space'}</span>
        </div>
        <dl class="transform-readout" aria-label="${'Selected transform readout'}">
          <div>
            <dt>X</dt>
            <dd id="transform-x-readout">--</dd>
          </div>
          <div>
            <dt>Y</dt>
            <dd id="transform-y-readout">--</dd>
          </div>
          <div>
            <dt>${'Rotate'}</dt>
            <dd id="transform-rotation-readout">--</dd>
          </div>
          <div>
            <dt>${'Size'}</dt>
            <dd id="transform-size-readout">--</dd>
          </div>
        </dl>
      </div>
      <div class="transform-slider-grid" aria-label="${'Transform sliders'}">
        <label>
          <span>X</span>
          <input type="range" min="0" max="4.2" step="0.05" data-transform-field="position-x" disabled />
          <output data-transform-output="position-x">--</output>
        </label>
        <label>
          <span>Y</span>
          <input type="range" min="0" max="3.6" step="0.05" data-transform-field="position-y" disabled />
          <output data-transform-output="position-y">--</output>
        </label>
        <label>
          <span>${'Rotation'}</span>
          <input type="range" min="0" max="345" step="15" data-transform-field="rotation" disabled />
          <output data-transform-output="rotation">--</output>
        </label>
        <label>
          <span>${'Width'}</span>
          <input type="range" min="0.2" max="3" step="0.05" data-transform-field="width" disabled />
          <output data-transform-output="width">--</output>
        </label>
        <label>
          <span>${'Depth'}</span>
          <input type="range" min="0.2" max="3" step="0.05" data-transform-field="depth" disabled />
          <output data-transform-output="depth">--</output>
        </label>
        <label>
          <span>${'Height'}</span>
          <input type="range" min="0.2" max="2.7" step="0.05" data-transform-field="height" disabled />
          <output data-transform-output="height">--</output>
        </label>
      </div>
      <div class="placement-warning-card" id="furniture-placement-warning" role="status" aria-live="polite">
        <span class="state-pill confirmed">${'clear'}</span>
        <span>${'All objects inside room bounds'}</span>
      </div>
      <div class="furniture-edit-controls" aria-label="${'Selected furniture editing controls'}">
        <button type="button" data-furniture-edit="move-up">${'Move up'}</button>
        <button type="button" data-furniture-edit="move-down">${'Move down'}</button>
        <button type="button" data-furniture-edit="move-left">${'Move left'}</button>
        <button type="button" data-furniture-edit="move-right">${'Move right'}</button>
        <button type="button" data-furniture-edit="rotate-left">${'Rotate -15'}</button>
        <button type="button" data-furniture-edit="rotate-right">${'Rotate +15'}</button>
        <button type="button" data-furniture-edit="narrower">${'Narrower'}</button>
        <button type="button" data-furniture-edit="wider">${'Wider'}</button>
        <button type="button" data-furniture-edit="shallower">${'Shallower'}</button>
        <button type="button" data-furniture-edit="deeper">${'Deeper'}</button>
        <button type="button" data-furniture-edit="toggle-lock">${'Lock object'}</button>
        <button type="button" data-furniture-edit="delete">${'Delete'}</button>
      </div>
      <div class="fixture-edit-controls" aria-label="${'Selected fixture editing controls'}">
        <button type="button" data-fixture-edit="wall-previous">${'Previous wall'}</button>
        <button type="button" data-fixture-edit="wall-next">${'Next wall'}</button>
        <button type="button" data-fixture-edit="offset-decrease">${'Offset -'}</button>
        <button type="button" data-fixture-edit="offset-increase">${'Offset +'}</button>
        <button type="button" data-fixture-edit="narrower">${'Narrower'}</button>
        <button type="button" data-fixture-edit="wider">${'Wider'}</button>
        <button type="button" data-fixture-edit="shorter">${'Shorter'}</button>
        <button type="button" data-fixture-edit="taller">${'Taller'}</button>
        <button type="button" data-fixture-edit="category-next">${'Change category'}</button>
        <button type="button" data-fixture-edit="delete">${'Delete fixture'}</button>
      </div>
    </section>
    <section class="panel-section persistence-panel" aria-labelledby="persistence-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'Persistence'}</p>
          <h2 id="persistence-title">${'Save / load / export'}</h2>
        </div>
        <span class="state-pill confirmed" id="persistence-state">${'saved'}</span>
      </div>
      <div class="save-board" id="save-board" aria-label="${'Save targets'}"></div>
      <div class="load-selector" id="layout-load-selector" aria-label="${'Load source selector'}">
        <button type="button" data-load-source="latest" aria-pressed="true">${'Latest cloud'}</button>
        <button type="button" data-load-source="draft" aria-pressed="false">${'Local draft'}</button>
        <button type="button" data-load-source="export" aria-pressed="false">${'Previous export'}</button>
      </div>
      <pre class="json-preview" id="layout-export-preview" aria-label="${'JSON export preview'}"></pre>
      <div class="round-trip-notice" id="round-trip-notice" role="status" aria-live="polite">
        <span class="state-pill confirmed">${'verified'}</span>
        <span>${'Save, load, and export fields match.'}</span>
      </div>
      <div class="persistence-actions" aria-label="${'Persistence actions'}">
        <button type="button" data-persistence-action="load">${'Open selected'}</button>
        <button type="button" data-persistence-action="save">${'Save layout'}</button>
        <button type="button" data-persistence-action="export">${'Export JSON'}</button>
      </div>
    </section>
    <section class="panel-section" aria-labelledby="camera-title">
      <div class="panel-section-header">
        <div>
          <p class="eyebrow">${'View'}</p>
          <h2 id="camera-title">${'3D camera'}</h2>
        </div>
        <span class="state-pill">${'Presets'}</span>
      </div>
      <div class="camera-controls" aria-label="${'3D camera controls'}">
        <button type="button" data-camera-action="reset">${'Reset'}</button>
        <button type="button" data-camera-action="fit">${'Fit'}</button>
        <button type="button" data-camera-action="top">${'Top'}</button>
        <button type="button" data-camera-action="front">${'Front'}</button>
        <button type="button" data-camera-action="corner">${'Corner'}</button>
        <button type="button" data-camera-action="eye">${'Eye-level'}</button>
      </div>
      <p class="camera-status" id="camera-status">${'Camera ready'}</p>
    </section>
  </aside>
  </div>
  <footer class="editor-statusbar" aria-label="${'Editor status bar'}">
    <span class="state-pill confirmed" id="layout-validity">${'valid layout'}</span>
    <span id="layout-counts">${'0 objects · 0 fixtures'}</span>
    <span id="layout-area">15.1 m²</span>
    <span class="editor-cursor-coords" id="cursor-coords">x 0.00 · y 0.00</span>
  </footer>
</section>
`

const canvas = app.querySelector<HTMLCanvasElement>('.editor-canvas')
const editorStage = app.querySelector<HTMLElement>('.editor-stage')
const leftToolPanel = app.querySelector<HTMLElement>('#left-tool-panel')
const viewport = app.querySelector<HTMLElement>('.viewport')
const bridgeStatus = app.querySelector<HTMLElement>('#bridge-status')
const opencvStatus = app.querySelector<HTMLElement>('#opencv-status')
const captureSessionStatus = app.querySelector<HTMLElement>('#capture-session-status')
const viewportStatus = app.querySelector<HTMLElement>('#viewport-status')
const geometryStatus = app.querySelector<HTMLElement>('#geometry-status')
const spatialStatus = app.querySelector<HTMLElement>('#spatial-status')
const inspectorStatus = app.querySelector<HTMLElement>('#inspector-status')
const measurementStatus = app.querySelector<HTMLElement>('#measurement-status')
const planHint = app.querySelector<HTMLElement>('#plan-hint')
const selectedFurniturePanel = app.querySelector<HTMLElement>('#selected-furniture-panel')
const selectedFurnitureToolbar = app.querySelector<HTMLElement>('#selected-furniture-toolbar')
const selectedFurniturePanelTitle = app.querySelector<HTMLElement>('#selected-furniture-panel-title')
const selectedFurniturePanelSource = app.querySelector<HTMLElement>('#selected-furniture-panel-source')
const selectedFurniturePanelDimensions = app.querySelector<HTMLElement>('#selected-furniture-panel-dimensions')
const selectedFurniturePreview = app.querySelector<HTMLElement>('#selected-furniture-preview')
const placementStatus = app.querySelector<HTMLElement>('#placement-status')
const placementSummary = app.querySelector<HTMLElement>('#placement-summary')
const sceneStatus = app.querySelector<HTMLElement>('#scene-status')
const cameraStatus = app.querySelector<HTMLElement>('#camera-status')
const candidateCount = app.querySelector<HTMLElement>('#candidate-count')
const candidateConfidence = app.querySelector<HTMLElement>('#candidate-confidence')
const candidateTrayCount = app.querySelector<HTMLElement>('#candidate-tray-count')
const candidateTrayStatus = app.querySelector<HTMLElement>('#candidate-tray-status')
const candidateTrayList = app.querySelector<HTMLElement>('#candidate-tray-list')
const outlineValidityState = app.querySelector<HTMLElement>('#outline-validity-state')
const outlineSummary = app.querySelector<HTMLElement>('#outline-summary')
const undoGeometryButton = app.querySelector<HTMLButtonElement>('#undo-geometry')
const redoGeometryButton = app.querySelector<HTMLButtonElement>('#redo-geometry')
const confirmOutlineButton = app.querySelector<HTMLButtonElement>('#confirm-outline')
const knownWallLengthInput = app.querySelector<HTMLInputElement>('#known-wall-length')
const scaleStatus = app.querySelector<HTMLElement>('#scale-status')
const scaleState = app.querySelector<HTMLElement>('#scale-state')
const referenceLineList = app.querySelector<HTMLElement>('#reference-line-list')
const scaleRatio = app.querySelector<HTMLElement>('#scale-ratio')
const scaleError = app.querySelector<HTMLElement>('#scale-error')
const scaleRecalculateNotice = app.querySelector<HTMLElement>('#scale-recalculate-notice')
const floorPlanState = app.querySelector<HTMLElement>('#floor-plan-state')
const reviewRoomSize = app.querySelector<HTMLElement>('#review-room-size')
const reviewCoordinateSpace = app.querySelector<HTMLElement>('#review-coordinate-space')
const floorWarningRail = app.querySelector<HTMLElement>('#floor-warning-rail')
const floorArtifactGrid = app.querySelector<HTMLElement>('#floor-artifact-grid')
const reviewCandidatesButton = app.querySelector<HTMLButtonElement>('#review-candidates')
const returnCorrectionButton = app.querySelector<HTMLButtonElement>('#return-correction')
const proceedEditorButton = app.querySelector<HTMLButtonElement>('#proceed-editor')
const furnitureObjectList = app.querySelector<HTMLElement>('#furniture-object-list')
const furnitureCount = app.querySelector<HTMLElement>('#furniture-count')
const furnitureCatalogStatus = app.querySelector<HTMLElement>('#furniture-catalog-status')
const selectionState = app.querySelector<HTMLElement>('#selection-state')
const selectedObjectTitle = app.querySelector<HTMLElement>('#selected-object-title')
const selectedObjectSource = app.querySelector<HTMLElement>('#selected-object-source')
const transformXReadout = app.querySelector<HTMLElement>('#transform-x-readout')
const transformYReadout = app.querySelector<HTMLElement>('#transform-y-readout')
const transformRotationReadout = app.querySelector<HTMLElement>('#transform-rotation-readout')
const transformSizeReadout = app.querySelector<HTMLElement>('#transform-size-readout')
const furniturePlacementWarning = app.querySelector<HTMLElement>('#furniture-placement-warning')
const view2dButton = app.querySelector<HTMLButtonElement>('#view-2d')
const view3dButton = app.querySelector<HTMLButtonElement>('#view-3d')
const viewSplitButton = app.querySelector<HTMLButtonElement>('#view-split')
const viewWalkthroughButton = app.querySelector<HTMLButtonElement>('#view-walkthrough')
const reconstructionModeButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-reconstruction-mode]'),
)
const toggleSplatCalibrationButton = app.querySelector<HTMLButtonElement>('#toggle-splat-calibration')
const walkthroughHudElement = app.querySelector<HTMLElement>('#walkthrough-hud')
const walkthroughLockButton = app.querySelector<HTMLButtonElement>('#walkthrough-lock-pointer')
const walkthroughResetHeightButton = app.querySelector<HTMLButtonElement>('#walkthrough-reset-height')
const walkthroughStepButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-walkthrough-step]'),
)
const walkthroughTurnButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-walkthrough-turn]'),
)
const walkthroughCornerSelect = app.querySelector<HTMLSelectElement>('#walkthrough-corner-select')
const splatCalibrationHudElement = app.querySelector<HTMLElement>('#splat-calibration-hud')
const splatCalibrationStatusElement = app.querySelector<HTMLElement>('#splat-calibration-status')
const calibrationStepButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-calibration-step]'),
)
const splatRulerKnownMetersInput = app.querySelector<HTMLInputElement>('#splat-ruler-known-meters')
const splatCalibrationConfirmButton = app.querySelector<HTMLButtonElement>('#splat-calibration-confirm')
const splatCalibrationResetButton = app.querySelector<HTMLButtonElement>('#splat-calibration-reset')
const styleVariantListElement = app.querySelector<HTMLElement>('#style-variant-list')
const customGlbUrlInput = app.querySelector<HTMLInputElement>('#custom-glb-url')
const topUndoButton = app.querySelector<HTMLButtonElement>('#top-undo')
const topRedoButton = app.querySelector<HTMLButtonElement>('#top-redo')
const saveLayoutButton = app.querySelector<HTMLButtonElement>('#save-layout')
const editorSaveState = app.querySelector<HTMLElement>('#editor-save-state')
const exportLayoutButton = app.querySelector<HTMLButtonElement>('#export-layout')
const persistenceState = app.querySelector<HTMLElement>('#persistence-state')
const saveBoard = app.querySelector<HTMLElement>('#save-board')
const layoutLoadSelector = app.querySelector<HTMLElement>('#layout-load-selector')
const layoutExportPreview = app.querySelector<HTMLElement>('#layout-export-preview')
const roundTripNotice = app.querySelector<HTMLElement>('#round-trip-notice')
const layoutValidity = app.querySelector<HTMLElement>('#layout-validity')
const layoutCounts = app.querySelector<HTMLElement>('#layout-counts')
const layoutArea = app.querySelector<HTMLElement>('#layout-area')
const cursorCoords = app.querySelector<HTMLElement>('#cursor-coords')
const toolRailButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-editor-tool]'),
)
const canvasToggleButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-canvas-toggle]'),
)
const zoomActionButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-zoom-action]'),
)
const layerToggleButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-layer-toggle]'),
)
const cameraActionButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-camera-action]'),
)
const furnitureCategoryButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-furniture-category]'),
)
const fixtureCreateButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-fixture-create]'),
)
const furnitureEditButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-furniture-edit]'),
)
const transformInputs = Array.from(
  app.querySelectorAll<HTMLInputElement>('[data-transform-field]'),
)
const transformOutputs = Array.from(
  app.querySelectorAll<HTMLOutputElement>('[data-transform-output]'),
)
const selectedSizeInputs = Array.from(
  app.querySelectorAll<HTMLInputElement>('[data-selected-size-field]'),
)
const selectedSizeOutputs = Array.from(
  app.querySelectorAll<HTMLOutputElement>('[data-selected-size-output]'),
)
const selectedPanelActionButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-selected-panel-action]'),
)
const persistenceActionButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-persistence-action]'),
)
const layoutLoadSourceButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-load-source]'),
)
const fixtureEditButtons = Array.from(
  app.querySelectorAll<HTMLButtonElement>('[data-fixture-edit]'),
)

if (
  !canvas ||
  !editorStage ||
  !leftToolPanel ||
  !viewport ||
  !bridgeStatus ||
  !opencvStatus ||
  !captureSessionStatus ||
  !viewportStatus ||
  !geometryStatus ||
  !spatialStatus ||
  !inspectorStatus ||
  !measurementStatus ||
  !planHint ||
  !selectedFurniturePanel ||
  !selectedFurnitureToolbar ||
  !selectedFurniturePanelTitle ||
  !selectedFurniturePanelSource ||
  !selectedFurniturePanelDimensions ||
  !selectedFurniturePreview ||
  !placementStatus ||
  !placementSummary ||
  !sceneStatus ||
  !cameraStatus ||
  !candidateCount ||
  !candidateConfidence ||
  !candidateTrayCount ||
  !candidateTrayStatus ||
  !candidateTrayList ||
  !outlineValidityState ||
  !outlineSummary ||
  !undoGeometryButton ||
  !redoGeometryButton ||
  !confirmOutlineButton ||
  !knownWallLengthInput ||
  !scaleStatus ||
  !scaleState ||
  !referenceLineList ||
  !scaleRatio ||
  !scaleError ||
  !scaleRecalculateNotice ||
  !floorPlanState ||
  !reviewRoomSize ||
  !reviewCoordinateSpace ||
  !floorWarningRail ||
  !floorArtifactGrid ||
  !reviewCandidatesButton ||
  !returnCorrectionButton ||
  !proceedEditorButton ||
  !furnitureObjectList ||
  !furnitureCount ||
  !furnitureCatalogStatus ||
  !selectionState ||
  !selectedObjectTitle ||
  !selectedObjectSource ||
  !transformXReadout ||
  !transformYReadout ||
  !transformRotationReadout ||
  !transformSizeReadout ||
  !furniturePlacementWarning ||
  !view2dButton ||
  !view3dButton ||
  !viewSplitButton ||
  !topUndoButton ||
  !topRedoButton ||
  !saveLayoutButton ||
  !editorSaveState ||
  !exportLayoutButton ||
  !persistenceState ||
  !saveBoard ||
  !layoutLoadSelector ||
  !layoutExportPreview ||
  !roundTripNotice ||
  !layoutValidity ||
  !layoutCounts ||
  !layoutArea ||
  !cursorCoords ||
  toolRailButtons.length === 0 ||
  canvasToggleButtons.length === 0 ||
  zoomActionButtons.length === 0 ||
  layerToggleButtons.length === 0 ||
  cameraActionButtons.length === 0 ||
  furnitureCategoryButtons.length === 0 ||
  fixtureCreateButtons.length === 0 ||
  furnitureEditButtons.length === 0 ||
  transformInputs.length === 0 ||
  transformOutputs.length === 0 ||
  selectedSizeInputs.length === 0 ||
  selectedSizeOutputs.length === 0 ||
  selectedPanelActionButtons.length === 0 ||
  persistenceActionButtons.length === 0 ||
  layoutLoadSourceButtons.length === 0 ||
  fixtureEditButtons.length === 0
) {
  throw new Error('Missing editor UI element.')
}

const editorCanvas = canvas
const editorStageElement = editorStage
const leftToolPanelElement = leftToolPanel
const viewportElement = viewport
const bridgeStatusElement = bridgeStatus
const opencvStatusElement = opencvStatus
const captureSessionStatusElement = captureSessionStatus
const viewportStatusElement = viewportStatus
const geometryStatusElement = geometryStatus
const spatialStatusElement = spatialStatus
const inspectorStatusElement = inspectorStatus
const measurementStatusElement = measurementStatus
const planHintElement = planHint
const selectedFurniturePanelElement = selectedFurniturePanel
const selectedFurnitureToolbarElement = selectedFurnitureToolbar
const selectedFurniturePanelTitleElement = selectedFurniturePanelTitle
const selectedFurniturePanelSourceElement = selectedFurniturePanelSource
const selectedFurniturePanelDimensionsElement = selectedFurniturePanelDimensions
const selectedFurniturePreviewElement = selectedFurniturePreview
const placementStatusElement = placementStatus
const placementSummaryElement = placementSummary
const sceneStatusElement = sceneStatus
const cameraStatusElement = cameraStatus
const candidateCountElement = candidateCount
const candidateConfidenceElement = candidateConfidence
const candidateTrayCountElement = candidateTrayCount
const candidateTrayStatusElement = candidateTrayStatus
const candidateTrayListElement = candidateTrayList
const outlineValidityStateElement = outlineValidityState
const outlineSummaryElement = outlineSummary
const undoGeometryButtonElement = undoGeometryButton
const redoGeometryButtonElement = redoGeometryButton
const confirmOutlineButtonElement = confirmOutlineButton
const knownWallLengthInputElement = knownWallLengthInput
const scaleStatusElement = scaleStatus
const scaleStateElement = scaleState
const referenceLineListElement = referenceLineList
const scaleRatioElement = scaleRatio
const scaleErrorElement = scaleError
const scaleRecalculateNoticeElement = scaleRecalculateNotice
const floorPlanStateElement = floorPlanState
const reviewRoomSizeElement = reviewRoomSize
const reviewCoordinateSpaceElement = reviewCoordinateSpace
const floorWarningRailElement = floorWarningRail
const floorArtifactGridElement = floorArtifactGrid
const reviewCandidatesButtonElement = reviewCandidatesButton
const returnCorrectionButtonElement = returnCorrectionButton
const proceedEditorButtonElement = proceedEditorButton
const furnitureObjectListElement = furnitureObjectList
const furnitureCountElement = furnitureCount
const furnitureCatalogStatusElement = furnitureCatalogStatus
const selectionStateElement = selectionState
const selectedObjectTitleElement = selectedObjectTitle
const selectedObjectSourceElement = selectedObjectSource
const transformXReadoutElement = transformXReadout
const transformYReadoutElement = transformYReadout
const transformRotationReadoutElement = transformRotationReadout
const transformSizeReadoutElement = transformSizeReadout
const furniturePlacementWarningElement = furniturePlacementWarning
const view2dButtonElement = view2dButton
const view3dButtonElement = view3dButton
const viewSplitButtonElement = viewSplitButton
const viewWalkthroughButtonElement = viewWalkthroughButton!
const topUndoButtonElement = topUndoButton
const topRedoButtonElement = topRedoButton
const saveLayoutButtonElement = saveLayoutButton
const editorSaveStateElement = editorSaveState
const exportLayoutButtonElement = exportLayoutButton
const persistenceStateElement = persistenceState
const saveBoardElement = saveBoard
const layoutLoadSelectorElement = layoutLoadSelector
const layoutExportPreviewElement = layoutExportPreview
const roundTripNoticeElement = roundTripNotice
const layoutValidityElement = layoutValidity
const layoutCountsElement = layoutCounts
const layoutAreaElement = layoutArea
const cursorCoordsElement = cursorCoords
const toolRailButtonElements = toolRailButtons
const canvasToggleButtonElements = canvasToggleButtons
const zoomActionButtonElements = zoomActionButtons
const layerToggleButtonElements = layerToggleButtons
const fixtureCreateButtonElements = fixtureCreateButtons
const transformInputElements = transformInputs
const transformOutputElements = transformOutputs
const selectedSizeInputElements = selectedSizeInputs
const selectedSizeOutputElements = selectedSizeOutputs
const selectedPanelActionButtonElements = selectedPanelActionButtons
const persistenceActionButtonElements = persistenceActionButtons
const layoutLoadSourceButtonElements = layoutLoadSourceButtons
const fixtureEditButtonElements = fixtureEditButtons

const renderer = new THREE.WebGLRenderer({ canvas: editorCanvas, antialias: true })
renderer.setPixelRatio(window.devicePixelRatio)
renderer.setClearColor(0x090a0c)
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFSoftShadowMap

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100)
camera.position.set(3.5, 4, 5)
camera.lookAt(0, 0, 0)

const roomLighting = sampleRoomLightingWarmth('#d5c7b2')
const ambientLight = new THREE.AmbientLight(roomLighting.ambientColorHex, roomLighting.ambientIntensity)
const hemisphereLight = new THREE.HemisphereLight(
  roomLighting.keyLightColorHex,
  0x2c303a,
  roomLighting.fillLightIntensity,
)
const directionalKeyLight = new THREE.DirectionalLight(
  roomLighting.keyLightColorHex,
  roomLighting.keyLightIntensity,
)
directionalKeyLight.position.set(2.5, 4.2, 2.2)
directionalKeyLight.castShadow = true
directionalKeyLight.shadow.mapSize.set(1024, 1024)
scene.add(ambientLight, hemisphereLight, directionalKeyLight)

let spatialModel: SpatialModel = defaultSpatialModel()

const splatManager = new SplatSceneManager({
  threeScene: scene,
  renderer,
  camera,
})
const walkthroughController = new WalkthroughController({
  camera,
  bounds: roomBoundsFromMetricSize(4.2, 3.6, 2.7),
  domElement: editorCanvas,
  onLockChanged: (locked) => {
    if (walkthroughLockButton) {
      walkthroughLockButton.textContent = locked ? 'Pointer Locked (Esc to exit)' : 'Mouse Look (WASD)'
      walkthroughLockButton.setAttribute('aria-pressed', String(locked))
    }
  },
  onEscapeFocusReturn: () => {
    viewWalkthroughButtonElement.focus()
    cameraStatusElement.textContent = `Walkthrough unlocked · standing eye height ${WALKTHROUGH_EYE_HEIGHT_METERS.toFixed(2)} m`
  },
})

let activeCalibrationStep: CalibrationStep = 'idle'
let calibrationFloorPicks: Vector3Contract[] = []
let calibrationWallPicks: Vector3Contract[] = []
let calibrationRulerPicks: Vector3Contract[] = []
let selectedStyleVariants = new Map<FurnitureCategory, string>()
let activeStyleCategory: FurnitureCategory = 'table'
let lastFrameTimeMs = typeof performance !== 'undefined' ? performance.now() : 0

const room = new THREE.Group()
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(4, 3),
  new THREE.MeshBasicMaterial({
    color: 0xd8c7a3,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    side: THREE.DoubleSide,
  }),
)
floor.rotation.x = -Math.PI / 2
floor.userData.objectId = spatialModel.room.objectId
room.add(floor)

const measurementOverlayGroup = new THREE.Group()
measurementOverlayGroup.userData.objectType = 'plan-measurements'
room.add(measurementOverlayGroup)

const outlineMaterial = new THREE.LineBasicMaterial({ color: 0xf4f1ea })
const outlinePoints = [
  new THREE.Vector3(-2, 0.02, -1.5),
  new THREE.Vector3(2, 0.02, -1.5),
  new THREE.Vector3(2, 0.02, 1.5),
  new THREE.Vector3(-2, 0.02, 1.5),
  new THREE.Vector3(-2, 0.02, -1.5),
]
let confirmedPoints = outlinePoints.slice(0, 4).map((point) => point.clone())
const confirmedLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([...confirmedPoints, confirmedPoints[0]]),
  outlineMaterial,
)
room.add(confirmedLine)

const wallMaterial = new THREE.MeshBasicMaterial({
  color: 0x5d6673,
  transparent: true,
  opacity: 0.24,
  depthWrite: false,
  side: THREE.DoubleSide,
})
const wallGroup = new THREE.Group()
room.add(wallGroup)

const furnitureGroup = new THREE.Group()
room.add(furnitureGroup)

const fixtureGroup = new THREE.Group()
room.add(fixtureGroup)

const selectionMaterial = new THREE.LineBasicMaterial({ color: 0xd6a75b })
const selectionLine = new THREE.Line(new THREE.BufferGeometry(), selectionMaterial)
selectionLine.visible = true
room.add(selectionLine)

const furnitureSelectionMaterial = new THREE.LineBasicMaterial({ color: 0xf4f1ea })
const furnitureMeshes = new Map<string, THREE.Object3D>()
const furnitureOutlineObjects: THREE.LineSegments[] = []
const furnitureRotateHandleObjects: THREE.Object3D[] = []
const fixtureMeshes = new Map<string, THREE.Object3D>()
const fixtureOutlineObjects: THREE.LineSegments[] = []

const cornerMaterial = new THREE.MeshBasicMaterial({ color: 0xd6a75b })
const cornerMeshes: THREE.Mesh[] = []
for (const point of confirmedPoints) {
  const corner = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 16), cornerMaterial)
  corner.position.copy(point)
  room.add(corner)
  cornerMeshes.push(corner)
}
scene.add(room)

const candidateMaterial = new THREE.LineDashedMaterial({
  color: 0xd6a75b,
  dashSize: 0.12,
  gapSize: 0.08,
  transparent: true,
  opacity: 0.58,
})
let candidatePoints = [
  new THREE.Vector3(-1.85, 0.06, -1.34),
  new THREE.Vector3(1.86, 0.06, -1.42),
  new THREE.Vector3(1.72, 0.06, 1.34),
  new THREE.Vector3(-1.78, 0.06, 1.42),
  new THREE.Vector3(-1.85, 0.06, -1.34),
]
const candidateLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints(candidatePoints),
  candidateMaterial,
)
candidateLine.computeLineDistances()
room.add(candidateLine)

let runtimeState: Record<string, unknown> = { state: 'loading' }
let runtimeReady = false
let sourceImageForExtraction: SourceImageForExtraction | null = null
let captureSessionForSceneUnderstanding: CaptureSessionForSceneUnderstanding | null = null
let latestCandidateGeometry: Record<string, unknown> | null = null
let latestCandidateQualityStatus = 'review_required'
let latestCandidateReasonCode: string | null = 'low_confidence'
let latestCandidateReasonMessage: string | null = 'Candidate geometry should be reviewed before save or export.'
let activeCornerIndex: number | null = null
const raycaster = new THREE.Raycaster()
const pointer = new THREE.Vector2()
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.02)
const cameraTarget = new THREE.Vector3()
const reducedMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)')
const colorSchemeMedia = window.matchMedia('(prefers-color-scheme: light)')

type CameraDragMode = 'orbit' | 'pan' | 'walkthrough_look'

type EditorTool = 'select' | 'move' | 'furniture' | 'measure' | 'layers'

type SourceImageForExtraction = {
  dataUrl?: string
  sourceImageId?: string
  widthPx?: number
  heightPx?: number
  contentType?: string
}

type CameraTransition = {
  from: CameraSnapshot
  to: CameraSnapshot
  startedAt: number
  durationMs: number
}

type CandidateLayer = 'furniture' | 'fixtures' | 'boundaries' | 'lowConfidence'

type PersistenceState = 'saved' | 'saving' | 'exportFailed'

type LoadSource = 'latest' | 'draft' | 'export'

type TransformField =
  | 'position-x'
  | 'position-y'
  | 'rotation'
  | 'width'
  | 'depth'
  | 'height'

type OutlineValidity = {
  state: 'calibrating' | 'invalid' | 'valid'
  label: string
  detail: string
  areaSquareMeters: number
}

type FurnitureDragState = {
  pointerId: number
  objectId: string
  offset: { x: number; y: number }
}

type FurnitureRotationState = {
  pointerId: number
  objectId: string
  center: { x: number; y: number }
  startAngleDegrees: number
  initialRotationDegrees: number
}

type FixtureDragState = {
  pointerId: number
  fixtureId: string
}

type MeasurementPoint = {
  x: number
  y: number
  label: string
  sourceType: 'room' | 'furniture' | 'free'
  sourceId: string
}

type MeasurementSegment = {
  start: MeasurementPoint
  end: MeasurementPoint
}

type MeasurementBoundarySegment = {
  start: { x: number; y: number }
  end: { x: number; y: number }
  label: string
  sourceType: 'room' | 'furniture'
  sourceId: string
}

let activeCameraDrag:
  | {
      pointerId: number
      mode: CameraDragMode
      lastX: number
      lastY: number
    }
  | null = null
let activeEditorTool: EditorTool = 'select'
let editorTheme: 'dark' | 'light' = currentEditorTheme()
let activeFurnitureDrag: FurnitureDragState | null = null
let activeFurnitureRotation: FurnitureRotationState | null = null
let activeFixtureDrag: FixtureDragState | null = null
let measurementStartPoint: MeasurementPoint | null = null
let measurementPreviewPoint: MeasurementPoint | null = null
let measurementSegment: MeasurementSegment | null = null
let cameraTransition: CameraTransition | null = null
let furnitureIdCounter = 0
let fixtureIdCounter = 0
let selectedReferenceEdgeIndex = 0
let scaleNeedsRecalculation = false
let splitViewActive = false
let persistenceStateValue: PersistenceState = 'saved'
let layoutAutosaveTimer: number | undefined
let selectedLoadSource: LoadSource = 'latest'
const canvasToggleState: Record<'grid' | 'snap', boolean> = {
  grid: true,
  snap: true,
}
const geometryUndoStack: THREE.Vector3[][] = []
const geometryRedoStack: THREE.Vector3[][] = []
const layerVisibility: Record<CandidateLayer, boolean> = {
  furniture: true,
  fixtures: true,
  boundaries: true,
  lowConfidence: true,
}

function resizeRenderer(): void {
  const parent = editorCanvas.parentElement
  if (!parent) {
    return
  }

  const width = parent.clientWidth
  const height = parent.clientHeight
  renderer.setSize(width, height, false)
  camera.aspect = width / Math.max(height, 1)
  camera.updateProjectionMatrix()
  viewportStatusElement.textContent = `${width} x ${height}px`
  if (spatialModel.viewMode === '2d') {
    applyViewModeCamera()
  }
}

function render(): void {
  if (!mounted) {
    return
  }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const dt = Math.min(Math.max((now - lastFrameTimeMs) / 1000, 0), 0.1)
  lastFrameTimeMs = now

  if (spatialModel.viewMode === 'walkthrough') {
    walkthroughController.step(dt)
  } else {
    updateCameraTransition()
  }
  updateSelectedFurnitureOverlayPosition()
  if (!splatManager.updateAndRender()) {
    renderer.render(scene, camera)
  }
  animationFrame = requestAnimationFrame(render)
}

function postToParent(message: BridgeMessage): void {
  options.postMessage?.(message)
  if (window.parent && window.parent !== window) {
    postBridgeMessage(window.parent, message)
  }
}

function respondToFlutter(message: BridgeMessage): void {
  bridgeStatusElement.textContent = `Received ${message.type}`
  postToParent({
    type: `${message.type}.response`,
    version: BRIDGE_VERSION,
    requestId: message.requestId,
    payload: {
      ok: true,
      receivedType: message.type,
      editor: 'roomforge-three-editor',
      runtime: runtimeState,
      viewport: {
        width: editorCanvas.clientWidth,
        height: editorCanvas.clientHeight,
      },
      captureSession: captureSessionForSceneUnderstanding,
      focusable: true,
      cameraPose: cameraPosePayload(),
      spatialModel: spatialModelPayload(),
    },
  })
}

function handleBridgeCommand(message: BridgeMessage): void {
  if (message.type === 'roomforge.scene.initialize') {
    sourceImageForExtraction = sourceImageFromPayload(message.payload)
    captureSessionForSceneUnderstanding = captureSessionFromBridgePayload(message.payload)
    const persistedOpenCvPayload = openCvCandidatePayloadFromBridgePayload(message.payload)
    const persistedSceneUnderstandingPayload = sceneUnderstandingPayloadFromBridgePayload(message.payload)
    const initializedModel = recalculateCandidatePlacements(spatialModelFromBridgePayload(message.payload))
    spatialModel = hydrateFurnitureFromPlacedObjects(
      persistedSceneUnderstandingPayload
        ? autoPlaceDetectedCandidates(initializedModel)
        : initializedModel,
    )
    updateCaptureSessionStatus()
    applySpatialModel()
    if (persistedOpenCvPayload) {
      applyCandidateExtraction(persistedOpenCvPayload)
      postCandidateQualityWarning()
    }
    if (persistedSceneUnderstandingPayload) {
      candidateTrayStatusElement.textContent = 'Stored auto-placement draft loaded.'
      if (!persistedOpenCvPayload) {
        opencvStatusElement.textContent = 'Stored conversion result loaded'
      }
    }
    respondToFlutter(message)
    emitSceneState('roomforge.scene.initialized', message.requestId)
    if (!persistedOpenCvPayload && !persistedSceneUnderstandingPayload) {
      requestCandidateExtraction()
    }
    if (!persistedSceneUnderstandingPayload && captureSessionForSceneUnderstanding?.images.length) {
      requestSceneUnderstanding(`scene-understanding-init-${Date.now()}`)
    }
    return
  }

  if (message.type === 'roomforge.view.setMode') {
    const viewMode = message.payload.viewMode
    if (viewMode === 'split') {
      setSplitViewMode()
    } else if (viewMode === '2d' || viewMode === '3d' || viewMode === 'walkthrough') {
      setViewMode(viewMode)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.splat.setMode') {
    const mode = message.payload.reconstructionMode
    if (isReconstructionMode(mode)) {
      setReconstructionMode(mode)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.splat.load') {
    const url = stringPayloadValue(message.payload, 'splatAssetUrl')
    const shellUrl = stringPayloadValue(message.payload, 'shellSplatAssetUrl')
    const mode = message.payload.reconstructionMode
    spatialModel = {
      ...spatialModel,
      ...(url ? { splatAssetUrl: url } : {}),
      ...(shellUrl ? { shellSplatAssetUrl: shellUrl } : {}),
      ...(isReconstructionMode(mode) ? { reconstructionMode: mode } : {}),
    }
    void syncSplatSceneFromModel()
    updateSpatialStatus()
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.camera.applyAction') {
    const action = stringPayloadValue(message.payload, 'action')
    if (isCameraAction(action)) {
      applyCameraAction(action)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.layer.toggle') {
    const layer = stringPayloadValue(message.payload, 'layer')
    if (isCandidateLayer(layer)) {
      setLayerVisibility(layer, booleanPayloadValue(message.payload, 'visible'))
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.canvas.toggle') {
    const key = stringPayloadValue(message.payload, 'key')
    if (isCanvasToggleKey(key)) {
      setCanvasToggle(key, booleanPayloadValue(message.payload, 'enabled'))
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.furniture.add') {
    const category = stringPayloadValue(message.payload, 'category')
    if (isFurnitureCategory(category)) {
      addFurniture(category)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.furniture.select') {
    selectFurniture(stringPayloadValue(message.payload, 'objectId'))
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.furniture.updateTransform') {
    const field = stringPayloadValue(message.payload, 'field')
    const value = numberPayloadValue(message.payload, 'value')
    if (isTransformField(field) && value !== undefined) {
      updateSelectedFurnitureTransform(field, value)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.furniture.editSelected') {
    const action = stringPayloadValue(message.payload, 'action')
    if (isFurnitureEditAction(action)) {
      editSelectedFurniture(action)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.fixture.placeCandidate') {
    const candidateId = stringPayloadValue(message.payload, 'candidateId')
    if (candidateId) {
      placeFixtureCandidate(candidateId)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.fixture.select') {
    selectFixture(stringPayloadValue(message.payload, 'fixtureId'))
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.fixture.editSelected') {
    const action = stringPayloadValue(message.payload, 'action')
    if (isFixtureEditAction(action)) {
      editSelectedFixture(action)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.confirmation.confirmSelected') {
    confirmSelectedObject(stringPayloadValue(message.payload, 'confirmedByUid'))
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.confirmation.confirmAllPlaced') {
    confirmAllPlacedObjects(stringPayloadValue(message.payload, 'confirmedByUid'))
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.selection.clear') {
    selectRoom()
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.candidate.place') {
    const candidateId = stringPayloadValue(message.payload, 'candidateId')
    if (candidateId) {
      placeCandidate(candidateId)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.candidate.reject') {
    const candidateId = stringPayloadValue(message.payload, 'candidateId')
    if (candidateId) {
      rejectCandidate(candidateId)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.candidate.updateCategory') {
    const candidateId = stringPayloadValue(message.payload, 'candidateId')
    const category = stringPayloadValue(message.payload, 'category')
    if (candidateId && category) {
      updateCandidateCategory(candidateId, category)
    }
    respondToFlutter(message)
    return
  }

  if (message.type === 'roomforge.sceneUnderstanding.extractCandidates') {
    requestSceneUnderstanding(message.requestId, message.payload)
    respondToFlutter(message)
    return
  }

  respondToFlutter(message)
}

addWindowEventListener('message', (event: MessageEvent<unknown>) => {
  if (!isBridgeMessage(event.data)) {
    return
  }

  if (event.data.version !== BRIDGE_VERSION) {
    return
  }

  handleBridgeCommand(event.data)
})

const themeObserver = new MutationObserver(() => {
  applyEditorTheme()
})
themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
cleanupCallbacks.push(() => themeObserver.disconnect())
colorSchemeMedia.addEventListener('change', applyEditorTheme)
cleanupCallbacks.push(() => colorSchemeMedia.removeEventListener('change', applyEditorTheme))

view2dButtonElement.addEventListener('click', () => setViewMode('2d'))
view3dButtonElement.addEventListener('click', () => setViewMode('3d'))
viewSplitButtonElement.addEventListener('click', () => setSplitViewMode())
viewWalkthroughButtonElement.addEventListener('click', () => setViewMode('walkthrough'))
for (const button of reconstructionModeButtons) {
  button.addEventListener('click', () => {
    const mode = button.dataset.reconstructionMode
    if (isReconstructionMode(mode)) {
      setReconstructionMode(mode)
    }
  })
}
toggleSplatCalibrationButton?.addEventListener('click', () => {
  if (!splatCalibrationHudElement) return
  const nextHidden = !splatCalibrationHudElement.hidden
  splatCalibrationHudElement.hidden = nextHidden
  toggleSplatCalibrationButton.setAttribute('aria-pressed', String(!nextHidden))
  if (!nextHidden && activeCalibrationStep === 'idle') {
    setCalibrationStep('floor_level')
  } else if (nextHidden) {
    setCalibrationStep('idle')
  }
})
walkthroughLockButton?.addEventListener('click', () => {
  if (spatialModel.viewMode !== 'walkthrough') {
    setViewMode('walkthrough')
  }
  walkthroughController.lockPointer()
})
walkthroughResetHeightButton?.addEventListener('click', () => {
  walkthroughController.resetToStandingEyeHeight()
  cameraStatusElement.textContent = `Walkthrough eye height locked at ${WALKTHROUGH_EYE_HEIGHT_METERS.toFixed(2)} m`
})
for (const button of walkthroughStepButtons) {
  button.addEventListener('click', () => {
    const dir = button.dataset.walkthroughStep
    if (dir === 'forward' || dir === 'backward' || dir === 'left' || dir === 'right') {
      walkthroughController.nudgeStep(dir)
    }
  })
}
for (const button of walkthroughTurnButtons) {
  button.addEventListener('click', () => {
    const deg = Number(button.dataset.walkthroughTurn)
    if (Number.isFinite(deg)) {
      walkthroughController.turnYawDegrees(deg)
    }
  })
}
walkthroughCornerSelect?.addEventListener('change', () => {
  const index = Number(walkthroughCornerSelect.value)
  if (Number.isFinite(index)) {
    const preset = walkthroughController.teleportToCorner(index)
    cameraStatusElement.textContent = `Teleported to ${preset.label}`
  }
})
for (const button of calibrationStepButtons) {
  button.addEventListener('click', () => {
    const step = button.dataset.calibrationStep as CalibrationStep | undefined
    if (step === 'floor_level' || step === 'wall_align' || step === 'metric_ruler') {
      setCalibrationStep(step)
    }
  })
}
splatCalibrationConfirmButton?.addEventListener('click', () => {
  const confirmed = {
    ...spatialModel.splatCalibrationTransform,
    confirmedByUser: true,
    calibratedAt: new Date().toISOString(),
  }
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    splatCalibrationTransform: confirmed,
  }
  splatManager.updateCalibration(confirmed)
  setCalibrationStep('complete')
  if (splatCalibrationHudElement) splatCalibrationHudElement.hidden = true
  toggleSplatCalibrationButton?.setAttribute('aria-pressed', 'false')
  if (spatialModel.splatAssetUrl) {
    postToParent(
      createSplatCalibrationUpdatedMessage({
        splatAssetUrl: spatialModel.splatAssetUrl,
        shellSplatAssetUrl: spatialModel.shellSplatAssetUrl,
        reconstructionMode: spatialModel.reconstructionMode,
        splatCalibrationTransform: confirmed,
        segmentedObjects: spatialModel.segmentedSplatObjects,
      }),
    )
  }
  emitSceneState('roomforge.splat.calibration.confirmed')
})
splatCalibrationResetButton?.addEventListener('click', () => {
  calibrationFloorPicks = []
  calibrationWallPicks = []
  calibrationRulerPicks = []
  const resetTransform = {
    ...spatialModel.splatCalibrationTransform,
    scale: 1,
    rotationEuler: { x: 0, y: 0, z: 0 },
    floorOffsetY: 0,
    confirmedByUser: false,
  }
  spatialModel = { ...spatialModel, splatCalibrationTransform: resetTransform }
  splatManager.updateCalibration(resetTransform)
  setCalibrationStep('floor_level')
})
renderStyleVariantPicker(activeStyleCategory)
topUndoButtonElement.addEventListener('click', () => restoreGeometryHistory('undo'))
topRedoButtonElement.addEventListener('click', () => restoreGeometryHistory('redo'))
saveLayoutButtonElement.addEventListener('click', () => saveLayoutFromEditor())
exportLayoutButtonElement.addEventListener('click', () => prepareLayoutExport())
layoutLoadSelectorElement.addEventListener('click', (event) => {
  const target = event.target instanceof HTMLElement ? event.target : null
  const button = target?.closest<HTMLButtonElement>('[data-load-source]')
  const source = button?.dataset.loadSource
  if (isLoadSource(source)) {
    selectedLoadSource = source
    updatePersistencePanel()
  }
})
for (const button of persistenceActionButtonElements) {
  button.addEventListener('click', () => {
    const action = button.dataset.persistenceAction
    if (action === 'save') {
      saveLayoutFromEditor()
    } else if (action === 'export') {
      prepareLayoutExport()
    } else if (action === 'load') {
      sceneStatusElement.textContent = localizedLoadSourceMessage(selectedLoadSource)
      updatePersistencePanel()
    }
  })
}
for (const button of toolRailButtonElements) {
  button.addEventListener('click', () => {
    const tool = button.dataset.editorTool
    if (isEditorTool(tool)) {
      setEditorTool(tool)
    }
  })
}
for (const button of canvasToggleButtonElements) {
  button.addEventListener('click', () => {
    const key = button.dataset.canvasToggle
    if (isCanvasToggleKey(key)) {
      setCanvasToggle(key)
    }
  })
}
for (const button of zoomActionButtonElements) {
  button.addEventListener('click', () => {
    const action = button.dataset.zoomAction
    if (action === 'in' || action === 'out') {
      zoomCanvas(action)
    }
  })
}
for (const button of layerToggleButtonElements) {
  button.addEventListener('click', () => {
    const layer = button.dataset.layerToggle
    if (isCandidateLayer(layer)) {
      setLayerVisibility(layer)
    }
  })
}
for (const button of cameraActionButtons) {
  button.addEventListener('click', () => {
    const action = button.dataset.cameraAction
    if (isCameraAction(action)) {
      applyCameraAction(action)
    }
  })
}
for (const button of furnitureCategoryButtons) {
  button.addEventListener('click', () => {
    const category = button.dataset.furnitureCategory
    if (isFurnitureCategory(category)) {
      renderStyleVariantPicker(category)
      addFurniture(category)
    }
  })
  button.addEventListener('mouseenter', () => {
    const category = button.dataset.furnitureCategory
    if (isFurnitureCategory(category)) {
      renderStyleVariantPicker(category)
    }
  })
  button.addEventListener('dragstart', (event) => {
    const category = button.dataset.furnitureCategory
    if (!isFurnitureCategory(category) || !event.dataTransfer) {
      return
    }
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/x-roomforge-furniture-category', category)
    event.dataTransfer.setData('text/plain', category)
    planHintElement.textContent = 'Drop the furniture onto the 2D floor plan.'
  })
  button.addEventListener('dragend', () => {
    updatePlanHint()
  })
}
for (const button of fixtureCreateButtonElements) {
  button.addEventListener('click', () => {
    const category = button.dataset.fixtureCreate
    if (isCreatableFixtureCategory(category)) {
      addStructuralFixture(category)
    }
  })
}
for (const button of furnitureEditButtons) {
  button.addEventListener('click', () => {
    const action = button.dataset.furnitureEdit
    if (isFurnitureEditAction(action)) {
      editSelectedFurniture(action)
    }
  })
}
for (const button of selectedPanelActionButtonElements) {
  button.addEventListener('click', () => {
    if (button.dataset.selectedPanelAction === 'back') {
      selectRoom()
    }
  })
}
furnitureObjectListElement.addEventListener('click', (event) => {
  const target = event.target instanceof HTMLElement ? event.target : null
  const button = target?.closest<HTMLButtonElement>('[data-furniture-select]')
  if (button?.dataset.furnitureSelect) {
    selectFurniture(button.dataset.furnitureSelect)
  }
})
for (const input of transformInputElements) {
  input.addEventListener('input', () => {
    const field = input.dataset.transformField
    if (isTransformField(field)) {
      updateSelectedFurnitureTransform(field, input.valueAsNumber)
    }
  })
}
for (const input of selectedSizeInputElements) {
  input.addEventListener('input', () => {
    const field = input.dataset.selectedSizeField
    if (isTransformField(field)) {
      updateSelectedFurnitureTransform(field, input.valueAsNumber)
    }
  })
}
for (const button of fixtureEditButtonElements) {
  button.addEventListener('click', () => {
    const action = button.dataset.fixtureEdit
    if (isFixtureEditAction(action)) {
      editSelectedFixture(action)
    }
  })
}

candidateTrayListElement.addEventListener('click', (event) => {
  const target = event.target instanceof HTMLElement ? event.target : null
  const button = target?.closest<HTMLButtonElement>('[data-candidate-action]')
  const action = button?.dataset.candidateAction
  const candidateId = button?.dataset.candidateId
  if (candidateId && action === 'place') {
    placeCandidate(candidateId)
  } else if (candidateId && action === 'reject') {
    rejectCandidate(candidateId)
  }
})

candidateTrayListElement.addEventListener('change', (event) => {
  const target = event.target instanceof HTMLElement ? event.target : null
  const select = target?.closest<HTMLSelectElement>('select[data-candidate-category]')
  const candidateId = select?.dataset.candidateId
  const category = select?.value
  if (candidateId && category) {
    updateCandidateCategory(candidateId, category)
  }
})

app.querySelector<HTMLButtonElement>('#accept-candidate')?.addEventListener('click', () => {
  pushGeometryUndoState()
  confirmedPoints = candidatePoints.slice(0, 4).map((point) => point.clone())
  updateConfirmedGeometry('Accepted OpenCV candidate.')
})

confirmOutlineButtonElement.addEventListener('click', () => {
  const validity = outlineValidity()
  if (validity.state === 'invalid') {
    geometryStatusElement.textContent = validity.detail
    updateOutlineValidityPanel()
    return
  }
  updateConfirmedGeometry('Confirmed corrected room outline.')
})

app.querySelector<HTMLButtonElement>('#manual-outline')?.addEventListener('click', () => {
  pushGeometryUndoState()
  confirmedPoints = outlinePoints.slice(0, 4).map((point) => point.clone())
  updateConfirmedGeometry('Started from manual rectangle.')
})

app.querySelector<HTMLButtonElement>('#orthogonalize-outline')?.addEventListener('click', () => {
  if (confirmedPoints.length < 3) {
    geometryStatusElement.textContent = 'At least three corners are required.'
    updateOutlineValidityPanel()
    return
  }
  pushGeometryUndoState()
  confirmedPoints = orthogonalizedOutlinePoints()
  updateConfirmedGeometry('Orthogonalized the room outline.')
})

app.querySelector<HTMLButtonElement>('#add-corner')?.addEventListener('click', () => {
  pushGeometryUndoState()
  const lastPoint = confirmedPoints[confirmedPoints.length - 1]
  const firstPoint = confirmedPoints[0]
  confirmedPoints.push(lastPoint.clone().lerp(firstPoint, 0.5))
  updateConfirmedGeometry('Added a boundary corner.')
})

app.querySelector<HTMLButtonElement>('#delete-corner')?.addEventListener('click', () => {
  if (confirmedPoints.length <= 3) {
    geometryStatusElement.textContent = 'At least three corners are required.'
    updateOutlineValidityPanel()
    return
  }
  pushGeometryUndoState()
  confirmedPoints.pop()
  updateConfirmedGeometry('Deleted the last boundary corner.')
})

undoGeometryButtonElement.addEventListener('click', () => restoreGeometryHistory('undo'))
redoGeometryButtonElement.addEventListener('click', () => restoreGeometryHistory('redo'))

referenceLineListElement.addEventListener('click', (event) => {
  const target = event.target instanceof HTMLElement ? event.target : null
  const button = target?.closest<HTMLButtonElement>('[data-reference-edge]')
  const index = Number.parseInt(button?.dataset.referenceEdge ?? '', 10)
  if (!Number.isInteger(index) || index < 0 || index >= confirmedPoints.length) {
    return
  }
  selectedReferenceEdgeIndex = index
  scaleNeedsRecalculation = true
  updateScaleCalibrationPanel()
})

knownWallLengthInputElement.addEventListener('input', () => {
  scaleNeedsRecalculation = true
  updateScaleCalibrationPanel()
})

reviewCandidatesButtonElement.addEventListener('click', () => {
  candidateTrayStatusElement.textContent = 'Return to the candidate tray and resolve warnings before proceeding.'
})

returnCorrectionButtonElement.addEventListener('click', () => {
  geometryStatusElement.textContent = 'Manual correction controls are ready.'
  editorCanvas.focus()
})

proceedEditorButtonElement.addEventListener('click', () => {
  setViewMode('3d')
  sceneStatusElement.textContent = 'Metric floor plan handed off to the layout editor.'
})

app.querySelector<HTMLButtonElement>('#reset-candidate')?.addEventListener('click', () => {
  pushGeometryUndoState()
  confirmedPoints = candidatePoints.slice(0, 4).map((point) => point.clone())
  updateConfirmedGeometry('Reset to OpenCV candidate.')
})

app.querySelector<HTMLButtonElement>('#generate-floor-plan')?.addEventListener('click', () => {
  if (confirmedPoints.length < 3) {
    geometryStatusElement.textContent = 'Confirm at least three corners before generation.'
    return
  }
  const knownLength = Number.parseFloat(knownWallLengthInputElement.value)
  if (!Number.isFinite(knownLength) || knownLength <= 0 || knownLength > 50) {
    scaleStatusElement.textContent = 'Enter a positive known wall length before generating a floor plan.'
    geometryStatusElement.textContent = 'Invalid calibration length.'
    updateScaleCalibrationPanel()
    return
  }
  const depth = roomBounds(spatialModel).depthMeters
  geometryStatusElement.textContent = 'Generated meter-space MVP floor plan.'
  scaleStatusElement.textContent = `Calibrated with ${knownLength.toFixed(2)} m known wall length.`
  scaleNeedsRecalculation = false
  const imageGeometryBeforeCalibration = confirmedGeometryPayload()
  const metricGeometry = {
    coordinateSpace: 'meters' as const,
    points: [
      { x: 0, y: 0 },
      { x: knownLength, y: 0 },
      { x: knownLength, y: depth },
      { x: 0, y: depth },
    ],
  }
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    room: {
      ...spatialModel.room,
      floorPlan: {
        ...spatialModel.room.floorPlan,
        metricGeometry,
      },
    },
  }
  spatialModel = recalculateCandidatePlacements(spatialModel)
  applySpatialModel()
  updateScaleCalibrationPanel()
  postToParent({
    type: 'roomforge.calibration.floorPlanGenerated',
    version: BRIDGE_VERSION,
    payload: {
      unit: 'meters',
      scaleSummary: `${knownLength.toFixed(2)} m x ${depth.toFixed(2)} m rectangular MVP floor plan`,
      referenceLine: { fromIndex: 0, toIndex: 1 },
      referenceLengthValue: knownLength,
      perspectiveAssumptions: {
        model: 'mvp_rectangular_projection',
        sourceCoordinateSpace: 'image_pixels',
        targetCoordinateSpace: 'meters',
      },
      imageGeometry: imageGeometryBeforeCalibration,
      metricGeometry,
    },
  })
})

editorCanvas.addEventListener('dragover', (event) => {
  if (!hasDraggedFurnitureCategory(event.dataTransfer)) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
  planHintElement.textContent = 'Release to place the furniture at this metric position.'
})

editorCanvas.addEventListener('dragleave', () => {
  updatePlanHint()
})

editorCanvas.addEventListener('drop', (event) => {
  const category = draggedFurnitureCategory(event.dataTransfer)
  if (!category) {
    return
  }
  event.preventDefault()
  const metricPoint = metricPointFromCanvasEvent(event)
  addFurniture(category, metricPoint ?? undefined)
})

editorCanvas.addEventListener('pointerdown', (event) => {
  if (activeCalibrationStep !== 'idle' && activeCalibrationStep !== 'complete') {
    setPointerFromEvent(event)
    const rawPick = splatManager.pickRawSplatPoint(pointer, 0)
    if (rawPick) {
      handleSplatCalibrationPick(rawPick)
      event.preventDefault()
      return
    }
  }

  if (activeEditorTool === 'measure' && spatialModel.viewMode === '2d' && !splitViewActive) {
    handleMeasurementPointerDown(event)
    event.preventDefault()
    return
  }

  if (spatialModel.viewMode === 'walkthrough') {
    if (!walkthroughController.isPointerLocked) {
      activeCameraDrag = {
        pointerId: event.pointerId,
        mode: 'walkthrough_look',
        lastX: event.clientX,
        lastY: event.clientY,
      }
      cameraTransition = null
      cameraStatusElement.textContent = 'Looking around (drag or WASD)'
      editorCanvas.setPointerCapture(event.pointerId)
    }
    event.preventDefault()
    return
  }

  setPointerFromEvent(event)
  raycaster.setFromCamera(pointer, camera)
  const rotationHandleIntersections = raycaster.intersectObjects(furnitureRotateHandleObjects, true)
  if (rotationHandleIntersections.length > 0) {
    const objectId = rotationHandleIntersections[0].object.userData.objectId
    selectFurniture(objectId)
    startFurnitureRotation(event, objectId)
    event.preventDefault()
    return
  }

  const intersections =
    spatialModel.viewMode === '2d' && !splitViewActive ? raycaster.intersectObjects(cornerMeshes) : []
  if (activeEditorTool === 'select' && intersections.length > 0) {
    const cornerIndex = cornerMeshes.indexOf(intersections[0].object as THREE.Mesh)
    if (cornerIndex < 0) {
      return
    }
    pushGeometryUndoState()
    activeCornerIndex = cornerIndex
    syncCornerHandleStyles()
    editorCanvas.setPointerCapture(event.pointerId)
    return
  }

  const furnitureIntersections = raycaster.intersectObjects([...furnitureMeshes.values()], true)
  if (furnitureIntersections.length > 0) {
    const objectId = furnitureIntersections[0].object.userData.objectId
    selectFurniture(objectId)
    if (canDirectManipulateFurniture()) {
      startFurnitureDrag(event, objectId)
    }
    event.preventDefault()
    return
  }

  const fixtureIntersections = raycaster.intersectObjects([...fixtureMeshes.values()], true)
  if (fixtureIntersections.length > 0) {
    const objectId = fixtureIntersections[0].object.userData.objectId
    selectFixture(objectId)
    if (canDirectManipulateFixture()) {
      startFixtureDrag(event, objectId)
    }
    event.preventDefault()
    return
  }

  if (spatialModel.viewMode === '3d') {
    activeCameraDrag = {
      pointerId: event.pointerId,
      mode: event.shiftKey || event.button === 1 || event.button === 2 ? 'pan' : 'orbit',
      lastX: event.clientX,
      lastY: event.clientY,
    }
    cameraTransition = null
    cameraStatusElement.textContent =
      activeCameraDrag.mode === 'pan'
        ? 'Panning 3D camera'
        : 'Orbiting 3D camera'
    editorCanvas.setPointerCapture(event.pointerId)
    event.preventDefault()
    return
  }

  const roomIntersections = raycaster.intersectObject(floor)
  if (roomIntersections.length > 0) {
    selectRoom()
  }
})

editorCanvas.addEventListener('pointermove', (event) => {
  updateCursorCoordinates(event)
  if (activeEditorTool === 'measure' && measurementStartPoint) {
    updateMeasurementPreview(event)
  }
  if (activeFurnitureDrag) {
    updateFurnitureDrag(event)
    event.preventDefault()
    return
  }

  if (activeFurnitureRotation) {
    updateFurnitureRotation(event)
    event.preventDefault()
    return
  }

  if (activeFixtureDrag) {
    updateFixtureDrag(event)
    event.preventDefault()
    return
  }

  if (activeCameraDrag) {
    const deltaX = event.clientX - activeCameraDrag.lastX
    const deltaY = event.clientY - activeCameraDrag.lastY
    activeCameraDrag.lastX = event.clientX
    activeCameraDrag.lastY = event.clientY
    if (activeCameraDrag.mode === 'walkthrough_look') {
      walkthroughController.lookDelta(deltaX, deltaY)
    } else if (activeCameraDrag.mode === 'pan') {
      panCamera(deltaX, deltaY)
    } else {
      orbitCamera(deltaX, deltaY)
    }
    event.preventDefault()
    return
  }

  if (activeCornerIndex === null) {
    return
  }
  setPointerFromEvent(event)
  raycaster.setFromCamera(pointer, camera)
  const target = new THREE.Vector3()
  if (raycaster.ray.intersectPlane(dragPlane, target)) {
    confirmedPoints[activeCornerIndex] = target
    updateConfirmedGeometry('Dragging confirmed boundary corner.', false)
  }
})

editorCanvas.addEventListener('pointerup', (event) => {
  if (activeFurnitureDrag?.pointerId === event.pointerId) {
    finishFurnitureDrag(event)
    return
  }

  if (activeFurnitureRotation?.pointerId === event.pointerId) {
    finishFurnitureRotation(event)
    return
  }

  if (activeFixtureDrag?.pointerId === event.pointerId) {
    finishFixtureDrag(event)
    return
  }

  if (activeCameraDrag?.pointerId === event.pointerId) {
    if (editorCanvas.hasPointerCapture(event.pointerId)) {
      editorCanvas.releasePointerCapture(event.pointerId)
    }
    activeCameraDrag = null
    cameraStatusElement.textContent = 'Camera adjusted'
    emitCameraChanged()
    return
  }

  if (activeCornerIndex !== null) {
    updateConfirmedGeometry('Updated confirmed boundary by dragging corner.')
    if (editorCanvas.hasPointerCapture(event.pointerId)) {
      editorCanvas.releasePointerCapture(event.pointerId)
    }
  }
  activeCornerIndex = null
  syncCornerHandleStyles()
})

editorCanvas.addEventListener('pointercancel', (event) => {
  if (activeFurnitureDrag?.pointerId === event.pointerId) {
    cancelFurnitureDrag(event)
  }
  if (activeFurnitureRotation?.pointerId === event.pointerId) {
    cancelFurnitureRotation(event)
  }
  if (activeFixtureDrag?.pointerId === event.pointerId) {
    cancelFixtureDrag(event)
  }
  if (activeCameraDrag?.pointerId === event.pointerId) {
    activeCameraDrag = null
  }
  activeCornerIndex = null
  syncCornerHandleStyles()
})

editorCanvas.addEventListener(
  'wheel',
  (event) => {
    if (spatialModel.viewMode === 'walkthrough') {
      walkthroughController.nudgeStep(event.deltaY < 0 ? 'forward' : 'backward', 0.28)
      cameraStatusElement.textContent = 'Walking through room'
      event.preventDefault()
      return
    }
    zoomCamera(event.deltaY)
    cameraStatusElement.textContent =
      spatialModel.viewMode === '2d'
        ? 'Zoomed 2D canvas'
        : 'Zoomed 3D camera'
    emitCameraChanged()
    event.preventDefault()
  },
  { passive: false },
)

editorCanvas.addEventListener('contextmenu', (event) => event.preventDefault())
editorCanvas.addEventListener('keydown', (event) => {
  if (event.key === '2') {
    setViewMode('2d')
    event.preventDefault()
  } else if (event.key === '3') {
    setViewMode('3d')
    event.preventDefault()
  } else if (event.key === 'Escape') {
    selectRoom()
    event.preventDefault()
  }
})

let worker: Worker | null = null
let sceneUnderstandingWorker: Worker | null = null

function ensureOpenCvWorker(): Worker {
  if (worker !== null) {
    return worker
  }

  worker = new Worker(new URL('./opencvWorker.ts', import.meta.url), {
    type: 'module',
  })
  worker.onmessage = (event: MessageEvent<BridgeMessage>) => {
    runtimeState = event.data.payload
    if (event.data.type === 'roomforge.opencv.runtimeLoaded') {
      runtimeReady = true
      opencvStatusElement.textContent = 'OpenCV.js runtime loaded'
    } else if (event.data.type === 'roomforge.opencv.runtimeFailed') {
      runtimeReady = false
      opencvStatusElement.textContent = 'OpenCV.js runtime failed'
    } else if (event.data.type === 'roomforge.opencv.progress') {
      const progress = recordFromUnknown(event.data.payload)
      const label = stringFromUnknown(progress.label) ?? 'OpenCV worker progress'
      const percent = numberFromUnknown(progress.progress, 0)
      opencvStatusElement.textContent = `${label} · ${Math.round(percent)}%`
    }
    postToParent(event.data)
    if (event.data.type === 'roomforge.opencv.runtimeLoaded') {
      requestCandidateExtraction()
    } else if (event.data.type === 'roomforge.opencv.candidatesExtracted') {
      applyCandidateExtraction(event.data.payload)
      postCandidateQualityWarning()
    }
  }
  worker.postMessage({
    type: 'roomforge.opencv.loadRuntime',
    version: BRIDGE_VERSION,
    requestId: 'opencv-runtime-bootstrap',
    payload: {},
  } satisfies BridgeMessage)
  return worker
}

function ensureSceneUnderstandingWorker(): Worker {
  if (sceneUnderstandingWorker !== null) {
    return sceneUnderstandingWorker
  }

  sceneUnderstandingWorker = new Worker(new URL('./sceneUnderstandingWorker.ts', import.meta.url), {
    type: 'module',
  })
  sceneUnderstandingWorker.onmessage = (event: MessageEvent<BridgeMessage>) => {
    if (!isBridgeMessage(event.data)) {
      return
    }
    let messageToParent = event.data
    if (event.data.type === 'roomforge.sceneUnderstanding.progress') {
      const progress = recordFromUnknown(event.data.payload)
      const label = stringFromUnknown(progress.label) ?? 'Detecting room elements'
      const percent = numberFromUnknown(progress.progress, 0)
      candidateTrayStatusElement.textContent = `${label} · ${Math.round(percent)}%`
      postToParent(messageToParent)
      return
    }
    if (event.data.type === 'roomforge.sceneUnderstanding.candidatesExtracted') {
      const appliedPayload = applySceneUnderstandingResult(event.data.payload)
      messageToParent = {
        ...event.data,
        payload: appliedPayload,
      }
      candidateTrayStatusElement.textContent = 'Scene understanding candidates auto-placed.'
    } else if (event.data.type === 'roomforge.sceneUnderstanding.candidatesFailed') {
      const error = recordFromUnknown(event.data.payload.error)
      candidateTrayStatusElement.textContent =
        stringFromUnknown(error.message) ??
        'Scene understanding could not run.'
    }
    postToParent(messageToParent)
  }
  return sceneUnderstandingWorker
}

function requestSceneUnderstanding(requestId?: string, payload: BridgePayload = {}): void {
  ensureSceneUnderstandingWorker().postMessage({
    type: 'roomforge.sceneUnderstanding.extractCandidates',
    version: BRIDGE_VERSION,
    requestId: requestId ?? `scene-understanding-${Date.now()}`,
    payload: {
      ...payload,
      captureSession: captureSessionForSceneUnderstanding ?? payload.captureSession,
      sourceImage: sourceImageForExtraction ?? payload.sourceImage,
      spatialModel: spatialModelPayload(),
    },
  } satisfies BridgeMessage)
}

function applySceneUnderstandingResult(payload: Record<string, unknown>): Record<string, unknown> {
  const result = recordFromUnknown(payload.sceneUnderstandingResult)
  const nextModel = spatialModelFromBridgePayload({
    scene: {
      ...spatialModelPayload(),
      candidateObjects: listFromUnknown(result.candidateObjects),
      placedObjects: listFromUnknown(result.placedObjects),
      confirmedObjects: listFromUnknown(result.confirmedObjects),
      structuralFixtures: listFromUnknown(result.structuralFixtures),
    },
    sceneUnderstandingResult: result,
  })
  spatialModel = hydrateFurnitureFromPlacedObjects(
    autoPlaceDetectedCandidates(recalculateCandidatePlacements({
      ...spatialModel,
      hasUnsavedChanges: true,
      candidateObjects: nextModel.candidateObjects,
      placedObjects: nextModel.placedObjects,
      confirmedObjects: nextModel.confirmedObjects,
      structuralFixtures: nextModel.structuralFixtures,
    })),
  )
  rebuildStructuralFixtures()
  rebuildFurniture()
  updateSpatialStatus()
  emitSceneState('roomforge.sceneUnderstanding.applied')
  return {
    ...payload,
    sceneUnderstandingResult: {
      ...result,
      candidateObjects: spatialModel.candidateObjects,
      placedObjects: spatialModel.placedObjects,
      confirmedObjects: spatialModel.confirmedObjects,
      structuralFixtures: spatialModel.structuralFixtures,
    },
    spatialModel: spatialModelPayload(),
  }
}

function recalculateCandidatePlacements(model: SpatialModel): SpatialModel {
  return applyMetricPlacementToCandidates({
    model,
    images: captureSessionForSceneUnderstanding?.images ?? [],
  })
}

function autoPlaceDetectedCandidates(model: SpatialModel): SpatialModel {
  return model.candidateObjects.reduce((nextModel, candidate) => {
    if (candidate.reviewState === 'rejected' || candidate.reviewState === 'placed') {
      return nextModel
    }
    if (candidate.objectType === 'structural_fixture') {
      return placeFixtureCandidateInModel(nextModel, candidate.candidateId)
    }
    if (candidate.objectType === 'furniture') {
      return placeCandidateInModel(nextModel, candidate.candidateId)
    }
    return nextModel
  }, model)
}

function hydrateFurnitureFromPlacedObjects(model: SpatialModel): SpatialModel {
  const bounds = roomBounds(model)
  const furniture = [...model.furniture]

  for (const placed of model.placedObjects) {
    if (placed.objectType !== 'furniture' || furniture.some((item) => item.objectId === placed.objectId)) {
      continue
    }

    const category = isFurnitureCategory(placed.category) ? placed.category : 'custom'
    const prior = furnitureSizePriorForCategory(category)
    const placedSize = placed.size
    const placedPosition = placed.position
    const widthMeters = Math.max(placedSize?.x ?? prior.size.widthMeters, 0.2)
    const depthMeters = Math.max(placedSize?.z ?? prior.size.depthMeters, 0.2)
    const heightMeters = Math.max(placedSize?.y ?? prior.size.heightMeters, 0.2)

    furniture.push({
      objectId: placed.objectId,
      category,
      candidateId: placed.candidateId,
      assetId: placed.assetId ?? prior.assetId,
      source: 'cv_candidate',
      label: placed.label ?? prior.label,
      size: {
        widthMeters,
        depthMeters,
        heightMeters,
      },
      position: {
        x: clampNumber(placedPosition?.x ?? bounds.centerX, widthMeters / 2, bounds.widthMeters - widthMeters / 2),
        y: clampNumber(placedPosition?.z ?? bounds.centerY, depthMeters / 2, bounds.depthMeters - depthMeters / 2),
      },
      rotationDegrees: placed.rotationDegrees,
      color: prior.color,
      locked: placed.locked,
    })
  }

  return furniture.length === model.furniture.length
    ? model
    : {
        ...model,
        furniture,
      }
}

syncLayerToggleButtons()
syncCanvasToggleButtons()
syncEditorToolState()
applySpatialModel()
addWindowEventListener('resize', resizeRenderer)
resizeRenderer()
render()

queueMicrotask(() => {
  postToParent({
    type: 'roomforge.editor.ready',
    version: BRIDGE_VERSION,
    payload: {
      editor: 'roomforge-three-editor',
      bridgeVersion: BRIDGE_VERSION,
      spatialModel: spatialModelPayload(),
    },
  })
})

function applySpatialModel(): void {
  const bounds = roomBounds(spatialModel)
  const width = Math.max(bounds.widthMeters, 0.1)
  const depth = Math.max(bounds.depthMeters, 0.1)
  floor.geometry.dispose()
  floor.geometry = new THREE.PlaneGeometry(width, depth)
  floor.position.set(0, 0, 0)

  walkthroughController.setBounds(
    roomBoundsFromMetricSize(width, depth, spatialModel.room.heightMeters),
  )
  if (spatialModel.viewMode === 'walkthrough') {
    camera.fov = 70
    camera.near = 0.05
    camera.updateProjectionMatrix()
    walkthroughController.enable(true)
  } else {
    walkthroughController.disable()
    camera.fov = 42
    camera.near = 0.1
    camera.updateProjectionMatrix()
  }

  confirmedPoints = spatialModel.room.floorPlan.metricGeometry.points.map((point) =>
    metricPointToScene(point.x, point.y, 0.02),
  )
  syncConfirmedGeometryMeshes()
  rebuildWalls()
  rebuildStructuralFixtures()
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  void syncSplatSceneFromModel()
  applyViewModeCamera()
  updateSpatialStatus()
}

function setViewMode(viewMode: ViewMode): void {
  splitViewActive = false
  if (viewMode !== 'walkthrough') {
    walkthroughController.disable()
  }
  spatialModel = { ...spatialModel, viewMode }
  if (viewMode === 'walkthrough') {
    camera.fov = 70
    camera.near = 0.05
    camera.updateProjectionMatrix()
    walkthroughController.enable(true)
  } else {
    camera.fov = 42
    camera.near = 0.1
    camera.updateProjectionMatrix()
  }
  syncEditorToolState()
  rebuildStructuralFixtures()
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  applyViewModeCamera()
  updateSpatialStatus()
  emitSceneState('roomforge.view.changed')
}

function setReconstructionMode(mode: ReconstructionMode): void {
  spatialModel = { ...spatialModel, reconstructionMode: mode }
  splatManager.setMode(mode)
  if (mode !== 'box_cad' && spatialModel.splatAssetUrl && !splatManager.hasLoadedSplat()) {
    void syncSplatSceneFromModel()
  }
  if (mode === 'splat_immersive' && spatialModel.viewMode !== 'walkthrough') {
    setViewMode('walkthrough')
    return
  }
  applyLayerVisibility()
  updateSpatialStatus()
  emitSceneState('roomforge.splat.mode.changed')
}

async function syncSplatSceneFromModel(): Promise<void> {
  if (spatialModel.splatAssetUrl && spatialModel.reconstructionMode !== 'box_cad') {
    sceneStatusElement.textContent = 'Loading 3DGS room splats...'
  }
  await splatManager.syncScene({
    splatAssetUrl: spatialModel.splatAssetUrl,
    shellSplatAssetUrl: spatialModel.shellSplatAssetUrl,
    reconstructionMode: spatialModel.reconstructionMode,
    calibration: spatialModel.splatCalibrationTransform,
    segmentedObjects: spatialModel.segmentedSplatObjects,
  })
  const splatStatus = splatManager.getStatus()
  if (splatStatus.status === 'ready') {
    sceneStatusElement.textContent = '3DGS room splats loaded.'
  } else if (splatStatus.status === 'error') {
    sceneStatusElement.textContent = `3DGS load error: ${splatStatus.error ?? 'unknown'}`
  }
  applyLayerVisibility()
}

function setCalibrationStep(step: CalibrationStep): void {
  activeCalibrationStep = step
  for (const button of calibrationStepButtons) {
    button.classList.toggle('is-active', button.dataset.calibrationStep === step)
  }
  if (!splatCalibrationStatusElement) return
  const messages: Record<CalibrationStep, string> = {
    idle: 'Calibration idle.',
    floor_level: `Step 1/3: Click 3 spread-out floor points (${calibrationFloorPicks.length}/3 picked).`,
    wall_align: `Step 2/3: Click 2 points along a primary wall (${calibrationWallPicks.length}/2 picked).`,
    metric_ruler: `Step 3/3: Click 2 ends of the known wall (${calibrationRulerPicks.length}/2 picked).`,
    complete: `Calibrated: scale ${spatialModel.splatCalibrationTransform.scale.toFixed(3)}x · floor offset ${spatialModel.splatCalibrationTransform.floorOffsetY.toFixed(2)} m.`,
  }
  splatCalibrationStatusElement.textContent = messages[step]
}

function handleSplatCalibrationPick(rawPoint: Vector3Contract): void {
  try {
    if (activeCalibrationStep === 'floor_level') {
      calibrationFloorPicks.push(rawPoint)
      if (calibrationFloorPicks.length >= 3) {
        const result = computeFloorLevelingFromPoints(
          [calibrationFloorPicks[0], calibrationFloorPicks[1], calibrationFloorPicks[2]],
          spatialModel.splatCalibrationTransform,
        )
        calibrationFloorPicks = []
        spatialModel = { ...spatialModel, splatCalibrationTransform: result.transform }
        splatManager.updateCalibration(result.transform)
        setCalibrationStep('wall_align')
        return
      }
      setCalibrationStep('floor_level')
      return
    }
    if (activeCalibrationStep === 'wall_align') {
      calibrationWallPicks.push(rawPoint)
      if (calibrationWallPicks.length >= 2) {
        const result = alignPrimaryWallRotationY(
          calibrationWallPicks[0],
          calibrationWallPicks[1],
          'x',
          spatialModel.splatCalibrationTransform,
        )
        calibrationWallPicks = []
        spatialModel = { ...spatialModel, splatCalibrationTransform: result.transform }
        splatManager.updateCalibration(result.transform)
        setCalibrationStep('metric_ruler')
        return
      }
      setCalibrationStep('wall_align')
      return
    }
    if (activeCalibrationStep === 'metric_ruler') {
      calibrationRulerPicks.push(rawPoint)
      if (calibrationRulerPicks.length >= 2) {
        const knownMeters = Number(splatRulerKnownMetersInput?.value ?? 4.2)
        const result = computeUniformMetricScale(
          calibrationRulerPicks[0],
          calibrationRulerPicks[1],
          knownMeters > 0 ? knownMeters : 4.2,
          spatialModel.splatCalibrationTransform,
        )
        calibrationRulerPicks = []
        spatialModel = { ...spatialModel, splatCalibrationTransform: result.transform }
        splatManager.updateCalibration(result.transform)
        setCalibrationStep('complete')
        return
      }
      setCalibrationStep('metric_ruler')
    }
  } catch (error) {
    if (splatCalibrationStatusElement) {
      splatCalibrationStatusElement.textContent =
        error instanceof Error ? error.message : String(error)
    }
  }
}

function renderStyleVariantPicker(category: FurnitureCategory): void {
  activeStyleCategory = category
  if (!styleVariantListElement) return
  const variants = styleVariantsForCategory(category)
  if (variants.length === 0) {
    styleVariantListElement.innerHTML = `<span class="style-empty">Default ${category} model</span>`
    return
  }
  const activeId = selectedStyleVariants.get(category) ?? variants[0].variantId
  selectedStyleVariants.set(category, activeId)
  styleVariantListElement.innerHTML = variants
    .map(
      (variant: FurnitureStyleVariant) => `
      <button type="button" class="style-variant-chip${variant.variantId === activeId ? ' is-active' : ''}" data-style-variant-id="${variant.variantId}" data-style-category="${category}" aria-pressed="${variant.variantId === activeId}">
        <span class="style-swatch" style="background:${variant.primaryColor};border-color:${variant.accentColor}"></span>
        <span>${variant.styleName}</span>
      </button>`,
    )
    .join('')
  for (const btn of Array.from(styleVariantListElement.querySelectorAll<HTMLButtonElement>('[data-style-variant-id]'))) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.styleVariantId
      if (id) {
        selectedStyleVariants.set(category, id)
        renderStyleVariantPicker(category)
      }
    })
  }
}

function setSplitViewMode(): void {
  splitViewActive = true
  walkthroughController.disable()
  camera.fov = 42
  camera.near = 0.1
  camera.updateProjectionMatrix()
  spatialModel = { ...spatialModel, viewMode: '3d' }
  syncEditorToolState()
  rebuildStructuralFixtures()
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  queueCameraSnapshot(cameraSnapshotFor('corner'), 'Split inspection view', true)
  applyLayerVisibility()
  updateSpatialStatus()
  emitSceneState('roomforge.view.changed')
}

function applyViewModeCamera(): void {
  applyViewPresentation()
  if (spatialModel.viewMode === '2d') {
    queueCameraSnapshot(cameraSnapshotFor('top'), '2D top view', false)
  } else if (spatialModel.viewMode === 'walkthrough') {
    cameraTransition = null
    walkthroughController.resetToStandingEyeHeight()
    cameraStatusElement.textContent = `Walkthrough mode · eye height ${WALKTHROUGH_EYE_HEIGHT_METERS.toFixed(2)} m`
  } else if (splitViewActive) {
    queueCameraSnapshot(cameraSnapshotFor('corner'), 'Split inspection view', true)
  } else {
    queueCameraSnapshot(cameraSnapshotFor('corner'), '3D corner view', true)
  }
  applyLayerVisibility()
}

function applyViewPresentation(): void {
  const is2d = spatialModel.viewMode === '2d' && !splitViewActive
  viewportElement.dataset.viewMode = is2d ? '2d' : '3d'
  viewportElement.dataset.theme = editorTheme
  renderer.setClearColor(is2d ? planCanvasClearColor() : 0x090a0c)

  const floorMaterial = floor.material
  if (floorMaterial instanceof THREE.MeshBasicMaterial) {
    floorMaterial.color.set(is2d ? 0xf2d8a8 : 0xd8c7a3)
    floorMaterial.opacity = is2d ? 0.94 : 0.14
    floorMaterial.transparent = true
    floorMaterial.needsUpdate = true
  }

  outlineMaterial.color.set(is2d ? 0x0d0d0e : 0xf4f1ea)
  selectionMaterial.color.set(is2d ? 0x0ea5e9 : 0xd6a75b)
  furnitureSelectionMaterial.color.set(is2d ? 0x0ea5e9 : 0xf4f1ea)
  updatePlanHint()
}

function currentEditorTheme(): 'dark' | 'light' {
  const explicitTheme = document.documentElement.getAttribute('data-theme')
  if (explicitTheme === 'light' || explicitTheme === 'dark') {
    return explicitTheme
  }
  return colorSchemeMedia.matches ? 'light' : 'dark'
}

function applyEditorTheme(): void {
  const nextTheme = currentEditorTheme()
  if (editorTheme === nextTheme) {
    return
  }
  editorTheme = nextTheme
  applyViewPresentation()
}

function planCanvasClearColor(): number {
  return editorTheme === 'light' ? 0xffffff : 0x000000
}

function stringPayloadValue(payload: BridgePayload, key: string): string | undefined {
  const value = payload[key]
  return typeof value === 'string' ? value : undefined
}

function booleanPayloadValue(payload: BridgePayload, key: string): boolean | undefined {
  const value = payload[key]
  return typeof value === 'boolean' ? value : undefined
}

function numberPayloadValue(payload: BridgePayload, key: string): number | undefined {
  const value = payload[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isEditorTool(value: string | undefined): value is EditorTool {
  return (
    value === 'select' ||
    value === 'move' ||
    value === 'furniture' ||
    value === 'measure' ||
    value === 'layers'
  )
}

function setEditorTool(tool: EditorTool): void {
  activeEditorTool = tool
  activeFurnitureDrag = null
  activeFurnitureRotation = null
  measurementPreviewPoint = null
  if (tool !== 'measure') {
    measurementStartPoint = null
  }
  if ((tool === 'move' || tool === 'furniture' || tool === 'measure') && spatialModel.viewMode !== '2d') {
    setViewMode('2d')
  }
  syncEditorToolState()
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  updatePlanHint()
  sceneStatusElement.textContent = localizedToolSelectedMessage(tool)
}

function syncEditorToolState(): void {
  const leftPanelOpen = activeEditorTool === 'furniture'
  for (const button of toolRailButtonElements) {
    const active = button.dataset.editorTool === activeEditorTool
    button.setAttribute('aria-pressed', String(active))
    button.classList.toggle('is-active', active)
    if (button.dataset.editorTool === 'furniture') {
      button.setAttribute('aria-expanded', String(leftPanelOpen))
    }
  }
  editorStageElement.dataset.activeTool = activeEditorTool
  viewportElement.dataset.activeTool = activeEditorTool
  editorStageElement.classList.toggle('is-left-panel-open', leftPanelOpen)
  leftToolPanelElement.hidden = !leftPanelOpen
  leftToolPanelElement.setAttribute('aria-hidden', String(!leftPanelOpen))
  measurementStatusElement.hidden =
    activeEditorTool !== 'measure' || spatialModel.viewMode !== '2d' || splitViewActive
}

function localizedToolSelectedMessage(tool: EditorTool): string {
  const labels: Record<EditorTool, string> = {
    select: 'Select tool selected.',
    move: 'Move tool selected. Drag the selected object or its rotation handle.',
    furniture: 'Furniture catalog opened. Drag a preset onto the 2D plan.',
    measure: 'Measurement tool selected. Click two object boundaries to measure distance.',
    layers: 'Layer tool selected.',
  }
  return labels[tool]
}

function isCanvasToggleKey(value: string | undefined): value is keyof typeof canvasToggleState {
  return value === 'grid' || value === 'snap'
}

function setCanvasToggle(key: keyof typeof canvasToggleState, enabled = !canvasToggleState[key]): void {
  canvasToggleState[key] = enabled
  syncCanvasToggleButtons()
  sceneStatusElement.textContent = `${key} ${canvasToggleState[key] ? 'on' : 'off'}`
  emitSceneState('roomforge.canvas.changed')
}

function isCandidateLayer(value: string | undefined): value is CandidateLayer {
  return value === 'furniture' || value === 'fixtures' || value === 'boundaries' || value === 'lowConfidence'
}

function setLayerVisibility(layer: CandidateLayer, visible = !layerVisibility[layer]): void {
  layerVisibility[layer] = visible
  syncLayerToggleButtons()
  applyLayerVisibility()
  geometryStatusElement.textContent = `${localizedLayerLabel(layer)} layer ${layerVisibility[layer] ? 'shown' : 'hidden'}`
  emitSceneState('roomforge.layer.changed')
}

function syncLayerToggleButtons(): void {
  for (const button of layerToggleButtonElements) {
    const layer = button.dataset.layerToggle
    if (!isCandidateLayer(layer)) {
      continue
    }
    const isVisible = layerVisibility[layer]
    button.setAttribute('aria-pressed', String(isVisible))
    button.classList.toggle('is-active', isVisible)
  }
}

function applyLayerVisibility(): void {
  const is2dOrSplit = spatialModel.viewMode === '2d' || splitViewActive
  const isImmersiveSplat =
    spatialModel.reconstructionMode === 'splat_immersive' &&
    !is2dOrSplit
  const isHybridOverlay =
    spatialModel.reconstructionMode === 'hybrid_overlay' &&
    !is2dOrSplit

  splatManager.setViewVisible(!is2dOrSplit)
  floor.visible = !isImmersiveSplat && !isHybridOverlay
  furnitureGroup.visible = layerVisibility.furniture
  fixtureGroup.visible = layerVisibility.fixtures && !isImmersiveSplat
  measurementOverlayGroup.visible =
    spatialModel.viewMode === '2d' && layerVisibility.boundaries && activeEditorTool === 'measure'
  candidateLine.visible = layerVisibility.lowConfidence && !isImmersiveSplat
  confirmedLine.visible = layerVisibility.boundaries && !isImmersiveSplat
  for (const corner of cornerMeshes) {
    corner.visible = layerVisibility.boundaries && !isImmersiveSplat
  }
  selectionLine.visible =
    layerVisibility.boundaries &&
    !isImmersiveSplat &&
    spatialModel.selected?.objectId === spatialModel.room.objectId
  wallGroup.visible =
    layerVisibility.boundaries &&
    (spatialModel.viewMode === '3d' || isHybridOverlay) &&
    !isImmersiveSplat
}

function localizedLayerLabel(layer: CandidateLayer): string {
  return {
    furniture: 'Furniture',
    fixtures: 'Fixtures',
    boundaries: 'Boundaries',
    lowConfidence: 'Low confidence',
  }[layer]
}

function cloneConfirmedPoints(): THREE.Vector3[] {
  return confirmedPoints.map((point) => point.clone())
}

function pushGeometryUndoState(): void {
  geometryUndoStack.push(cloneConfirmedPoints())
  if (geometryUndoStack.length > 24) {
    geometryUndoStack.shift()
  }
  geometryRedoStack.length = 0
  updateGeometryUndoRedoControls()
}

function restoreGeometryHistory(direction: 'undo' | 'redo'): void {
  const sourceStack = direction === 'undo' ? geometryUndoStack : geometryRedoStack
  const targetStack = direction === 'undo' ? geometryRedoStack : geometryUndoStack
  const nextPoints = sourceStack.pop()
  if (!nextPoints) {
    updateGeometryUndoRedoControls()
    return
  }
  targetStack.push(cloneConfirmedPoints())
  confirmedPoints = nextPoints.map((point) => point.clone())
  updateConfirmedGeometry(
    direction === 'undo'
      ? 'Reverted the previous geometry edit.'
      : 'Reapplied the geometry edit.',
  )
}

function updateGeometryUndoRedoControls(): void {
  undoGeometryButtonElement.disabled = geometryUndoStack.length === 0
  redoGeometryButtonElement.disabled = geometryRedoStack.length === 0
  topUndoButtonElement.disabled = geometryUndoStack.length === 0
  topRedoButtonElement.disabled = geometryRedoStack.length === 0
}

function orthogonalizedOutlinePoints(): THREE.Vector3[] {
  const xs = confirmedPoints.map((point) => point.x)
  const zs = confirmedPoints.map((point) => point.z)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minZ = Math.min(...zs)
  const maxZ = Math.max(...zs)
  return [
    new THREE.Vector3(minX, 0.02, minZ),
    new THREE.Vector3(maxX, 0.02, minZ),
    new THREE.Vector3(maxX, 0.02, maxZ),
    new THREE.Vector3(minX, 0.02, maxZ),
  ]
}

function updateOutlineValidityPanel(): void {
  const validity = outlineValidity()
  const stateClass =
    validity.state === 'valid'
      ? 'confirmed'
      : validity.state === 'calibrating'
        ? 'measurement'
        : 'error'
  outlineValidityStateElement.className = `state-pill ${stateClass}`
  outlineValidityStateElement.textContent = validity.label
  outlineSummaryElement.textContent = validity.detail
  confirmOutlineButtonElement.disabled = validity.state === 'invalid'
  updateGeometryUndoRedoControls()
}

function outlineValidity(): OutlineValidity {
  const area = polygonAreaSquareMeters()
  const coordinateSpace = String(confirmedGeometryPayload().coordinateSpace)
  const pointSummary = `${confirmedPoints.length} points · ${area.toFixed(1)} m² · ${coordinateSpace}`
  if (confirmedPoints.length < 3) {
    return {
      state: 'invalid',
      label: 'invalid polygon',
      detail: `${pointSummary} · at least three points required`,
      areaSquareMeters: area,
    }
  }
  if (outlineHasSelfIntersection()) {
    return {
      state: 'invalid',
      label: 'invalid polygon',
      detail: `${pointSummary} · self-intersection`,
      areaSquareMeters: area,
    }
  }
  if (area < 0.1) {
    return {
      state: 'calibrating',
      label: 'calibrating',
      detail: `${pointSummary} · area too small`,
      areaSquareMeters: area,
    }
  }
  return {
    state: 'valid',
    label: 'valid polygon',
    detail: pointSummary,
    areaSquareMeters: area,
  }
}

function polygonAreaSquareMeters(): number {
  if (confirmedPoints.length < 3) {
    return 0
  }
  const points = confirmedPoints.map(scenePointToMetric)
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    sum += current.x * next.y - next.x * current.y
  }
  return Math.abs(sum / 2)
}

function outlineHasSelfIntersection(): boolean {
  if (confirmedPoints.length < 4) {
    return false
  }
  for (let first = 0; first < confirmedPoints.length; first += 1) {
    const firstNext = (first + 1) % confirmedPoints.length
    for (let second = first + 1; second < confirmedPoints.length; second += 1) {
      const secondNext = (second + 1) % confirmedPoints.length
      const adjacent =
        first === second ||
        firstNext === second ||
        secondNext === first
      if (adjacent) {
        continue
      }
      if (
        segmentsIntersect(
          confirmedPoints[first],
          confirmedPoints[firstNext],
          confirmedPoints[second],
          confirmedPoints[secondNext],
        )
      ) {
        return true
      }
    }
  }
  return false
}

function segmentsIntersect(
  aStart: THREE.Vector3,
  aEnd: THREE.Vector3,
  bStart: THREE.Vector3,
  bEnd: THREE.Vector3,
): boolean {
  const d1 = orientation(aStart, aEnd, bStart)
  const d2 = orientation(aStart, aEnd, bEnd)
  const d3 = orientation(bStart, bEnd, aStart)
  const d4 = orientation(bStart, bEnd, aEnd)
  return d1 * d2 < 0 && d3 * d4 < 0
}

function orientation(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
}

function syncCornerHandleStyles(): void {
  for (const [index, corner] of cornerMeshes.entries()) {
    corner.scale.setScalar(index === activeCornerIndex ? 1.55 : 1)
  }
}

function syncCanvasToggleButtons(): void {
  for (const button of canvasToggleButtonElements) {
    const key = button.dataset.canvasToggle
    if (key !== 'grid' && key !== 'snap') {
      continue
    }
    const active = canvasToggleState[key]
    button.setAttribute('aria-pressed', String(active))
    button.classList.toggle('is-active', active)
  }
  app.querySelector('.viewport')?.classList.toggle('is-grid-hidden', !canvasToggleState.grid)
}

function updateScaleCalibrationPanel(): void {
  if (confirmedPoints.length < 2) {
    referenceLineListElement.innerHTML = ''
    scaleStateElement.className = 'state-pill error'
    scaleStateElement.textContent = 'invalid length'
    scaleRatioElement.textContent = 'n/a'
    scaleErrorElement.textContent = 'n/a'
    scaleRecalculateNoticeElement.hidden = false
    return
  }
  if (selectedReferenceEdgeIndex >= confirmedPoints.length) {
    selectedReferenceEdgeIndex = 0
  }
  renderReferenceLineButtons()
  const knownLength = Number.parseFloat(knownWallLengthInputElement.value)
  const edge = selectedReferenceEdge()
  const pixelLength = referencePixelLength(edge)
  const currentMeters = referenceMetricLength(edge)
  if (!Number.isFinite(knownLength) || knownLength <= 0 || knownLength > 50) {
    scaleStateElement.className = 'state-pill error'
    scaleStateElement.textContent = 'invalid length'
    scaleRatioElement.textContent = 'n/a'
    scaleErrorElement.textContent = 'n/a'
    scaleRecalculateNoticeElement.hidden = false
    scaleStatusElement.textContent = 'Enter a wall length between 0.10 m and 50.00 m.'
    return
  }
  const pixelsPerMeter = pixelLength / knownLength
  const errorPercent =
    currentMeters > 0 ? (Math.abs(currentMeters - knownLength) / knownLength) * 100 : 0
  scaleRatioElement.textContent = `${Math.round(pixelsPerMeter)} px/m`
  scaleErrorElement.textContent = `±${errorPercent.toFixed(1)}%`
  scaleStateElement.className = scaleNeedsRecalculation
    ? 'state-pill warning'
    : 'state-pill measurement'
  scaleStateElement.textContent = scaleNeedsRecalculation
    ? 'recalculate'
    : 'reference selected'
  scaleRecalculateNoticeElement.hidden = !scaleNeedsRecalculation
  if (!scaleNeedsRecalculation) {
    scaleStatusElement.textContent = `Reference wall ${selectedReferenceEdgeIndex + 1} maps ${Math.round(
        pixelLength,
      )} px to ${knownLength.toFixed(2)} m.`
  }
}

function renderReferenceLineButtons(): void {
  referenceLineListElement.innerHTML = confirmedPoints
    .map((_, index) => {
      const selected = index === selectedReferenceEdgeIndex
      const next = (index + 1) % confirmedPoints.length
      const label = `Wall ${index + 1}-${next + 1}`
      return `<button type="button" data-reference-edge="${index}" aria-pressed="${selected}" class="${
        selected ? 'is-active' : ''
      }">${label}</button>`
    })
    .join('')
}

function selectedReferenceEdge(): { start: THREE.Vector3; end: THREE.Vector3 } {
  const start = confirmedPoints[selectedReferenceEdgeIndex]
  const end = confirmedPoints[(selectedReferenceEdgeIndex + 1) % confirmedPoints.length]
  return { start, end }
}

function referencePixelLength(edge: { start: THREE.Vector3; end: THREE.Vector3 }): number {
  const start = scenePointToImage(edge.start)
  const end = scenePointToImage(edge.end)
  return Math.hypot(end.x - start.x, end.y - start.y)
}

function referenceMetricLength(edge: { start: THREE.Vector3; end: THREE.Vector3 }): number {
  const start = scenePointToMetric(edge.start)
  const end = scenePointToMetric(edge.end)
  return Math.hypot(end.x - start.x, end.y - start.y)
}

function updateFloorPlanReviewPanel(): void {
  const bounds = roomBounds(spatialModel)
  const coordinateSpace = spatialModel.room.floorPlan.metricGeometry.coordinateSpace
  const lowConfidenceCandidates = spatialModel.candidateObjects.filter(
    (candidate) => typeof candidate.confidenceScore === 'number' && candidate.confidenceScore < 0.7,
  )
  const lowConfidenceFixtures = spatialModel.structuralFixtures.filter(
    (fixture) => typeof fixture.confidenceScore === 'number' && fixture.confidenceScore < 0.7,
  )
  const warnings = [
    ...lowConfidenceCandidates.map((candidate) =>
      `${candidate.category} confidence ${Math.round((candidate.confidenceScore ?? 0) * 100)}%`,
    ),
    ...lowConfidenceFixtures.map((fixture) =>
      `${fixture.category} fixture confidence ${Math.round((fixture.confidenceScore ?? 0) * 100)}%`,
    ),
  ]
  const placement = placementWarning(spatialModel)
  if (placement) {
    warnings.push(placement)
  }
  if (scaleNeedsRecalculation) {
    warnings.push('Scale should be recalculated after outline edits.')
  }

  reviewRoomSizeElement.textContent = `${bounds.widthMeters.toFixed(2)} x ${bounds.depthMeters.toFixed(2)} m`
  reviewCoordinateSpaceElement.textContent = coordinateSpace
  const hasMetricPlan = coordinateSpace === 'meters' && confirmedPoints.length >= 3
  floorPlanStateElement.className = hasMetricPlan
    ? warnings.length > 0
      ? 'state-pill warning'
      : 'state-pill confirmed'
    : 'state-pill error'
  floorPlanStateElement.textContent = hasMetricPlan
    ? warnings.length > 0
      ? 'warning'
      : 'metric ready'
    : 'artifact missing'
  floorWarningRailElement.innerHTML =
    warnings.length === 0
      ? warningRailRowMarkup('confirmed', 'No blocking warnings.')
      : warnings.map((warning) => warningRailRowMarkup('warning', warning)).join('')
  floorArtifactGridElement.innerHTML = floorPlanArtifactRows()
}

function warningRailRowMarkup(state: 'confirmed' | 'warning' | 'error', message: string): string {
  const label = state === 'confirmed' ? 'ready' : state === 'warning' ? 'warning' : 'missing'
  return `<div class="warning-row" role="listitem"><span class="state-pill ${state}">${label}</span><span>${escapeHtml(message)}</span></div>`
}

function floorPlanArtifactRows(): string {
  const artifacts = [
    {
      label: 'overlay',
      ready: latestCandidateGeometry !== null || confirmedPoints.length >= 3,
      detail: 'candidate and confirmed outline',
    },
    {
      label: 'mask',
      ready: latestCandidateGeometry !== null,
      detail: 'OpenCV segmentation artifact',
    },
    {
      label: 'depth.json',
      ready: (captureSessionForSceneUnderstanding?.images ?? []).some(
        (image) => (image.depthArtifactRefs ?? []).length > 0 || image.cameraPose?.depthEstimateMeters,
      ),
      detail: 'ARCore depth metadata',
    },
  ]
  return artifacts
    .map((artifact) => {
      const state = artifact.ready ? 'confirmed' : 'error'
      const label = artifact.ready ? 'ready' : 'missing'
      return `<div class="artifact-row"><strong>${escapeHtml(artifact.label)}</strong><span>${escapeHtml(
        artifact.detail,
      )}</span><span class="state-pill ${state}">${label}</span></div>`
    })
    .join('')
}

function updateEditorStatusBar(): void {
  const area = polygonAreaSquareMeters()
  const warning = placementWarning(spatialModel)
  const saveState = saveStateDisplay()
  editorSaveStateElement.className = `state-pill ${saveState.className}`
  editorSaveStateElement.textContent = saveState.label
  layoutValidityElement.className = warning ? 'state-pill warning' : 'state-pill confirmed'
  layoutValidityElement.textContent = warning
    ? 'warning layout'
    : 'valid layout'
  layoutCountsElement.textContent = `${spatialModel.furniture.length} objects · ${spatialModel.structuralFixtures.length} fixtures`
  layoutAreaElement.textContent = `${area.toFixed(1)} m²`
}

function saveStateDisplay(): { className: string; label: string } {
  if (persistenceStateValue === 'saving') {
    return { className: 'save', label: 'saving' }
  }
  if (persistenceStateValue === 'exportFailed') {
    return { className: 'error', label: 'export failed' }
  }
  if (spatialModel.hasUnsavedChanges) {
    return { className: 'warning', label: 'unsaved' }
  }
  return { className: 'confirmed', label: 'saved' }
}

function saveLayoutFromEditor(): void {
  if (layoutAutosaveTimer !== undefined) {
    window.clearTimeout(layoutAutosaveTimer)
    layoutAutosaveTimer = undefined
  }
  persistenceStateValue = 'saving'
  updateEditorStatusBar()
  updatePersistencePanel()
  sceneStatusElement.textContent = 'Saving layout draft.'
  window.setTimeout(() => {
    spatialModel = { ...spatialModel, hasUnsavedChanges: false }
    persistenceStateValue = 'saved'
    updateSpatialStatus()
    sceneStatusElement.textContent = 'Layout saved and ready to reload.'
    postToParent({
      type: 'roomforge.layout.saved',
      version: BRIDGE_VERSION,
      payload: {
        ...spatialModelPayload(),
        layout: layoutExportPayload(),
      },
    })
  }, 180)
}

function prepareLayoutExport(): void {
  const warning = placementWarning(spatialModel)
  persistenceStateValue = warning ? 'exportFailed' : 'saved'
  updateEditorStatusBar()
  updatePersistencePanel()
  sceneStatusElement.textContent = warning
    ? 'Export preview has placement warnings. Resolve them before downloading JSON.'
    : 'Layout JSON export preview is ready.'
  postToParent({
    type: 'roomforge.layout.exportPreviewed',
    version: BRIDGE_VERSION,
    payload: layoutExportPayload(),
  })
}

function updatePersistencePanel(): void {
  const saveState = saveStateDisplay()
  persistenceStateElement.className = `state-pill ${saveState.className}`
  persistenceStateElement.textContent = saveState.label
  saveBoardElement.innerHTML = saveBoardMarkup()
  layoutExportPreviewElement.textContent = JSON.stringify(layoutExportPayload(), null, 2)
  for (const button of layoutLoadSourceButtonElements) {
    const active = button.dataset.loadSource === selectedLoadSource
    button.setAttribute('aria-pressed', String(active))
    button.classList.toggle('is-active', active)
  }
  const warning = placementWarning(spatialModel)
  const roundTripClass = warning || spatialModel.hasUnsavedChanges ? 'warning' : 'confirmed'
  const roundTripLabel = warning
    ? 'review'
    : spatialModel.hasUnsavedChanges
      ? 'draft'
      : 'verified'
  const roundTripMessage = warning
    ? 'Round-trip preview includes placement warnings.'
    : spatialModel.hasUnsavedChanges
      ? 'Local draft differs from the last saved cloud layout.'
      : 'Save, load, and export fields match.'
  roundTripNoticeElement.innerHTML = `<span class="state-pill ${roundTripClass}">${roundTripLabel}</span><span>${escapeHtml(
    roundTripMessage,
  )}</span>`
}

function saveBoardMarkup(): string {
  const saveState = saveStateDisplay()
  const warning = placementWarning(spatialModel)
  const cloudLabel = spatialModel.hasUnsavedChanges ? 'previous cloud layout' : 'cloud layout'
  return [
    {
      chipClass: saveState.className,
      chipLabel: saveState.label,
      title: cloudLabel,
      detail: `${spatialModel.furniture.length} objects · ${spatialModel.coordinateSpace} · ${spatialModel.viewMode.toUpperCase()}`,
    },
    {
      chipClass: spatialModel.hasUnsavedChanges ? 'warning' : 'confirmed',
      chipLabel: spatialModel.hasUnsavedChanges ? 'local draft' : 'synced',
      title: 'local draft',
      detail: warning ?? 'No placement warnings.',
    },
    {
      chipClass: persistenceStateValue === 'exportFailed' ? 'error' : 'measurement',
      chipLabel: persistenceStateValue === 'exportFailed' ? 'export failed' : 'export',
      title: 'layout-export.json',
      detail: 'room, furniture, camera, meta',
    },
  ]
    .map(
      (item) => `<div>
        <span class="state-pill ${item.chipClass}">${item.chipLabel}</span>
        <b>${escapeHtml(item.title)}</b>
        <span>${escapeHtml(item.detail)}</span>
      </div>`,
    )
    .join('')
}

function layoutExportPayload(): Record<string, unknown> {
  const bounds = roomBounds(spatialModel)
  return {
    export_format: 'roomforge_layout_json',
    export_version: 1,
    coordinate_space: spatialModel.coordinateSpace,
    unit: spatialModel.unit,
    scene_id: spatialModel.sceneId,
    room: {
      room_id: spatialModel.room.objectId,
      width_m: Number(bounds.widthMeters.toFixed(2)),
      depth_m: Number(bounds.depthMeters.toFixed(2)),
      height_m: spatialModel.room.heightMeters,
      floor_plan: spatialModel.room.floorPlan,
    },
    furniture_objects: spatialModel.furniture.map((item) => ({
      furniture_id: item.objectId,
      category: item.category,
      asset_id: item.assetId ?? furnitureSizePriorForCategory(item.category).assetId,
      candidate_id: item.candidateId,
      label: item.label,
      position_m: {
        x: Number(item.position.x.toFixed(2)),
        y: 0,
        z: Number(item.position.y.toFixed(2)),
      },
      size_m: {
        x: Number(item.size.widthMeters.toFixed(2)),
        y: Number(item.size.heightMeters.toFixed(2)),
        z: Number(item.size.depthMeters.toFixed(2)),
      },
      rotation_deg: item.rotationDegrees,
      flip_x: item.flipX === true,
      flip_y: item.flipY === true,
      locked: item.locked === true,
      source: item.source ?? 'catalog',
    })),
    structural_fixture_objects: spatialModel.structuralFixtures.map((item) => {
      const size = item.size ?? structuralFixtureSizePriorForCategory(item.category).size
      const position = item.position ?? { x: size.x / 2, y: Math.max(size.y / 2, 0.5), z: 0 }
      return {
        fixture_id: item.fixtureId,
        category: item.category,
        asset_id: structuralFixtureSizePriorForCategory(item.category).assetId,
        candidate_id: item.candidateId,
        label: item.label,
        wall_id: item.wallId,
        position_m: {
          x: Number(position.x.toFixed(2)),
          y: Number(position.y.toFixed(2)),
          z: Number(position.z.toFixed(2)),
        },
        size_m: {
          x: Number(size.x.toFixed(2)),
          y: Number(size.y.toFixed(2)),
          z: Number(size.z.toFixed(2)),
        },
        rotation_deg: item.rotationDegrees,
        locked: item.locked === true,
      }
    }),
    editor_scene: {
      view_mode: spatialModel.viewMode,
      selected: spatialModel.selected,
      has_unsaved_changes: spatialModel.hasUnsavedChanges,
      room: spatialModel.room,
      furniture: spatialModel.furniture,
      structural_fixtures: spatialModel.structuralFixtures,
    },
    meta: {
      review_required: placementWarning(spatialModel) !== null,
      selected_load_source: selectedLoadSource,
    },
  }
}

function localizedLoadSourceMessage(source: LoadSource): string {
  if (source === 'draft') {
    return 'Local draft selected for load preview.'
  }
  if (source === 'export') {
    return 'Previous export selected for load preview.'
  }
  return 'Latest cloud layout selected for load preview.'
}

function updateCursorCoordinates(event: PointerEvent): void {
  setPointerFromEvent(event)
  raycaster.setFromCamera(pointer, camera)
  const target = new THREE.Vector3()
  if (!raycaster.ray.intersectPlane(dragPlane, target)) {
    return
  }
  const metric = scenePointToMetric(target)
  cursorCoordsElement.textContent = `x ${metric.x.toFixed(2)} · y ${metric.y.toFixed(2)}`
}

function rebuildWalls(): void {
  for (const child of [...wallGroup.children]) {
    wallGroup.remove(child)
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose()
    }
  }

  const height = spatialModel.room.heightMeters
  for (let index = 0; index < confirmedPoints.length; index += 1) {
    const start = confirmedPoints[index]
    const end = confirmedPoints[(index + 1) % confirmedPoints.length]
    const dx = end.x - start.x
    const dz = end.z - start.z
    const length = Math.hypot(dx, dz)
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(length, height), wallMaterial)
    wall.position.set(start.x + dx / 2, height / 2, start.z + dz / 2)
    wall.rotation.y = -Math.atan2(dz, dx)
    wall.userData.objectId = spatialModel.room.objectId
    wallGroup.add(wall)
  }
}

function syncConfirmedGeometryMeshes(): void {
  const closedPoints = [...confirmedPoints, confirmedPoints[0]]
  confirmedLine.geometry.dispose()
  confirmedLine.geometry = new THREE.BufferGeometry().setFromPoints(closedPoints)

  selectionLine.geometry.dispose()
  selectionLine.geometry = new THREE.BufferGeometry().setFromPoints(
    closedPoints.map((point) => point.clone().setY(0.09)),
  )

  while (cornerMeshes.length < confirmedPoints.length) {
    const corner = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 16), cornerMaterial)
    room.add(corner)
    cornerMeshes.push(corner)
  }
  while (cornerMeshes.length > confirmedPoints.length) {
    const corner = cornerMeshes.pop()
    if (corner) {
      room.remove(corner)
      corner.geometry.dispose()
    }
  }
  for (const [index, point] of confirmedPoints.entries()) {
    cornerMeshes[index].position.copy(point)
  }
  syncCornerHandleStyles()
  applyLayerVisibility()
}

function rebuildStructuralFixtures(): void {
  for (const child of [...fixtureGroup.children]) {
    fixtureGroup.remove(child)
    disposeObject3D(child)
  }
  fixtureMeshes.clear()
  fixtureOutlineObjects.length = 0

  for (const fixture of spatialModel.structuralFixtures) {
    const isSelected =
      spatialModel.selected?.objectType === 'fixture' &&
      spatialModel.selected.objectId === fixture.fixtureId
    const size = fixture.size ?? { x: 0.8, y: 1, z: 0.1 }
    const height = spatialModel.viewMode === '2d' ? 0.07 : Math.max(size.y, 0.2)
    const depth = spatialModel.viewMode === '2d' ? 0.08 : Math.max(size.z, 0.06)
    const asset = createRoomObjectAssetGroup({
      assetId: fixture.category === 'door' ? 'fixture.door.standard' : 'fixture.window.standard',
      category: fixture.category,
      dimensions: { x: Math.max(size.x, 0.2), y: height, z: depth },
    })
    const position = fixtureScenePosition(fixture, height)
    asset.position.copy(position)
    asset.rotation.y = fixtureWallRotation(fixture.wallId)
    tagSelectableObject(asset, fixture.fixtureId, 'fixture')
    setObjectOpacity(
      asset,
      fixture.confidenceScore !== undefined && fixture.confidenceScore < 0.7 ? 0.58 : 0.9,
    )
    fixtureGroup.add(asset)
    fixtureMeshes.set(fixture.fixtureId, asset)

    if (isSelected) {
      const geometry = new THREE.BoxGeometry(Math.max(size.x, 0.2), height, depth)
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), furnitureSelectionMaterial)
      outline.position.copy(position).setY(position.y + height / 2)
      outline.rotation.copy(asset.rotation)
      outline.scale.setScalar(1.06)
      outline.userData.objectId = fixture.fixtureId
      outline.userData.objectType = 'fixture-outline'
      fixtureGroup.add(outline)
      fixtureOutlineObjects.push(outline)
    }
  }
}

function disposeObject3D(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Line) {
      child.geometry.dispose()
    }
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments || child instanceof THREE.Line) {
      const meshMaterial = child.material
      if (Array.isArray(meshMaterial)) {
        meshMaterial.forEach(disposeOwnedMaterial)
      } else {
        disposeOwnedMaterial(meshMaterial)
      }
    }
    if (child instanceof THREE.Sprite) {
      const spriteMaterial = child.material
      spriteMaterial.map?.dispose()
      spriteMaterial.dispose()
    }
  })
}

function disposeOwnedMaterial(material: THREE.Material): void {
  if (
    material === outlineMaterial ||
    material === selectionMaterial ||
    material === furnitureSelectionMaterial ||
    material === wallMaterial ||
    material === cornerMaterial ||
    material === candidateMaterial
  ) {
    return
  }
  material.dispose()
}

function tagSelectableObject(object: THREE.Object3D, objectId: string, objectType: string): void {
  object.userData = { ...object.userData, objectId, objectType }
  object.traverse((child) => {
    child.userData = { ...child.userData, objectId, objectType }
  })
}

function setObjectOpacity(object: THREE.Object3D, opacity: number): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || child.name === 'furniture.contactShadow') {
      return
    }
    const materials = Array.isArray(child.material) ? child.material : [child.material]
    for (const material of materials) {
      material.opacity = Math.min(material.opacity, opacity)
      material.transparent = material.opacity < 1 || material.transparent
    }
  })
}

function createFurniturePlanSymbol(item: FurnitureObject, isSelected: boolean): THREE.Group {
  const width = Math.max(item.size.widthMeters, 0.2)
  const depth = Math.max(item.size.depthMeters, 0.2)
  const group = new THREE.Group()
  group.userData.objectType = 'furniture-plan-symbol'

  addPlanBox(group, {
    name: 'footprint',
    width,
    depth,
    y: 0.04,
    color: item.color ?? '#9ab3d1',
    opacity: isSelected ? 0.98 : 0.9,
  })

  const accent = isSelected ? '#0ea5e9' : '#f4f1ea'
  if (item.category === 'bed') {
    addPlanBox(group, { name: 'mattress', width: width * 0.86, depth: depth * 0.66, z: depth * 0.08, y: 0.08, color: '#f8fafc', opacity: 0.94 })
    addPlanBox(group, { name: 'pillow-left', width: width * 0.32, depth: depth * 0.16, x: -width * 0.2, z: -depth * 0.31, y: 0.12, color: '#e5e7eb', opacity: 0.96 })
    addPlanBox(group, { name: 'pillow-right', width: width * 0.32, depth: depth * 0.16, x: width * 0.2, z: -depth * 0.31, y: 0.12, color: '#e5e7eb', opacity: 0.96 })
  } else if (item.category === 'desk' || item.category === 'table') {
    addPlanBox(group, { name: 'top', width: width * 0.9, depth: depth * 0.82, y: 0.08, color: '#c48a50', opacity: 0.92 })
    addPlanBox(group, { name: 'edge', width: width * 0.72, depth: 0.045, z: -depth * 0.34, y: 0.12, color: '#5f3b22', opacity: 0.8 })
  } else if (item.category === 'chair') {
    addPlanBox(group, { name: 'seat', width: width * 0.72, depth: depth * 0.58, z: depth * 0.08, y: 0.08, color: '#8b6f52', opacity: 0.9 })
    addPlanBox(group, { name: 'back', width: width * 0.78, depth: depth * 0.12, z: -depth * 0.34, y: 0.12, color: '#4f3f33', opacity: 0.9 })
  } else if (item.category === 'wardrobe' || item.category === 'cabinet' || item.category === 'dresser' || item.category === 'nightstand') {
    const rows = item.category === 'nightstand' ? 2 : 3
    for (let index = 1; index < rows; index += 1) {
      addPlanBox(group, {
        name: `drawer-${index}`,
        width: width * 0.86,
        depth: 0.035,
        z: -depth / 2 + (depth / rows) * index,
        y: 0.1,
        color: '#38291e',
        opacity: 0.72,
      })
    }
  } else if (item.category === 'sofa') {
    addPlanBox(group, { name: 'seat', width: width * 0.78, depth: depth * 0.62, z: depth * 0.08, y: 0.08, color: '#6b7280', opacity: 0.92 })
    addPlanBox(group, { name: 'back', width, depth: depth * 0.16, z: -depth * 0.42, y: 0.12, color: '#374151', opacity: 0.92 })
    addPlanBox(group, { name: 'left-arm', width: width * 0.1, depth: depth * 0.72, x: -width * 0.44, z: depth * 0.02, y: 0.12, color: '#4b5563', opacity: 0.92 })
    addPlanBox(group, { name: 'right-arm', width: width * 0.1, depth: depth * 0.72, x: width * 0.44, z: depth * 0.02, y: 0.12, color: '#4b5563', opacity: 0.92 })
  } else if (item.category === 'shelf') {
    for (let index = 1; index < 4; index += 1) {
      addPlanBox(group, {
        name: `shelf-${index}`,
        width: width * 0.92,
        depth: 0.035,
        z: -depth / 2 + (depth / 4) * index,
        y: 0.1,
        color: '#3f2e1c',
        opacity: 0.76,
      })
    }
  }

  addPlanOutline(group, width, depth, isSelected ? '#0ea5e9' : accent)
  if (activeEditorTool === 'measure' || isSelected) {
    const labelText =
      activeEditorTool === 'measure'
        ? `${localizedFurnitureLabel(item)} · ${width.toFixed(2)} x ${depth.toFixed(2)} m`
        : localizedFurnitureLabel(item)
    const label = createPlanTextSprite(labelText, {
      background: isSelected ? 'rgba(14, 165, 233, 0.92)' : 'rgba(17, 24, 39, 0.82)',
      color: '#ffffff',
      fontSize: activeEditorTool === 'measure' ? 40 : 44,
    })
    label.position.set(0, 0.22, Math.max(depth / 2 + 0.16, 0.32))
    scalePlanTextSprite(label, 0.24, Math.max(1.2, width + 0.8))
    group.add(label)
  }

  return group
}

function addPlanBox(
  group: THREE.Group,
  options: {
    name: string
    width: number
    depth: number
    x?: number
    z?: number
    y?: number
    color: THREE.ColorRepresentation
    opacity: number
  },
): void {
  const geometry = new THREE.BoxGeometry(Math.max(options.width, 0.02), 0.035, Math.max(options.depth, 0.02))
  const material = new THREE.MeshBasicMaterial({
    color: options.color,
    transparent: true,
    opacity: options.opacity,
    depthWrite: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = options.name
  mesh.position.set(options.x ?? 0, options.y ?? 0.05, options.z ?? 0)
  group.add(mesh)
}

function addPlanOutline(group: THREE.Group, width: number, depth: number, color: THREE.ColorRepresentation): void {
  const geometry = new THREE.BoxGeometry(Math.max(width, 0.02), 0.042, Math.max(depth, 0.02))
  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color }),
  )
  outline.position.y = 0.086
  group.add(outline)
}

function rebuildFurniture(): void {
  for (const child of [...furnitureGroup.children]) {
    furnitureGroup.remove(child)
    disposeObject3D(child)
  }
  furnitureMeshes.clear()
  furnitureOutlineObjects.length = 0
  furnitureRotateHandleObjects.length = 0

  const isImmersiveSplat =
    spatialModel.reconstructionMode === 'splat_immersive' &&
    spatialModel.viewMode !== '2d' &&
    !splitViewActive

  if (spatialModel.segmentedSplatObjects.length > 0) {
    const updatedSegments = spatialModel.segmentedSplatObjects.map((seg) => {
      const linked = spatialModel.furniture.find((f) => f.objectId === seg.objectId)
      if (!linked) {
        return { ...seg, fallbackMode: 'hidden' as const }
      }
      const mapped = metricPointToScene(linked.position.x, linked.position.y, seg.originalCenterMeters.y)
      return {
        ...seg,
        currentPositionMeters: { x: mapped.x, y: mapped.y, z: mapped.z },
        rotationDegrees: linked.rotationDegrees,
      }
    })
    spatialModel = { ...spatialModel, segmentedSplatObjects: updatedSegments }
    splatManager.updateSegmentedObjects(updatedSegments)
  }

  for (const item of spatialModel.furniture) {
    const segmentedMatch = spatialModel.segmentedSplatObjects.find((seg) => seg.objectId === item.objectId)
    if (isImmersiveSplat && segmentedMatch && segmentedMatch.fallbackMode === 'real_splat') {
      continue
    }
    const isSelected =
      spatialModel.selected?.objectType === 'furniture' &&
      spatialModel.selected.objectId === item.objectId
    const height = Math.max(item.size.heightMeters, 0.2)
    const is2dPlan = spatialModel.viewMode === '2d' && !splitViewActive
    const asset = is2dPlan
      ? createFurniturePlanSymbol(item, isSelected)
      : createRoomObjectAssetGroup({
          assetId: item.assetId,
          category: item.category,
          styleVariantId: item.styleVariantId,
          dimensions: {
            x: item.size.widthMeters,
            y: height,
            z: item.size.depthMeters,
          },
        })
    const position = metricPointToScene(item.position.x, item.position.y, is2dPlan ? 0.03 : 0)
    asset.position.copy(position)
    asset.rotation.y = THREE.MathUtils.degToRad(item.rotationDegrees)
    asset.scale.set(item.flipX ? -1 : 1, 1, item.flipY ? -1 : 1)
    tagSelectableObject(asset, item.objectId, 'furniture')
    setObjectOpacity(asset, is2dPlan ? 0.94 : 1.0)
    furnitureGroup.add(asset)
    furnitureMeshes.set(item.objectId, asset)

    if (!is2dPlan && item.modelUrl) {
      const glbDimensions = { x: item.size.widthMeters, y: height, z: item.size.depthMeters }
      void loadGlbFurnitureModel(item.modelUrl, glbDimensions)
        .then((glbGroup) => {
          if (!mounted || !furnitureGroup.children.includes(asset)) {
            disposeObject3D(glbGroup)
            return
          }
          glbGroup.position.copy(asset.position)
          glbGroup.rotation.copy(asset.rotation)
          glbGroup.scale.copy(asset.scale)
          tagSelectableObject(glbGroup, item.objectId, 'furniture')
          furnitureGroup.remove(asset)
          disposeObject3D(asset)
          furnitureGroup.add(glbGroup)
          furnitureMeshes.set(item.objectId, glbGroup)
        })
        .catch(() => {
          // Keep procedural PBR fallback model if custom GLB fails to load
        })
    }

    if (isSelected && spatialModel.viewMode !== 'walkthrough') {
      const tokens = selectionVisualTokens({ selected: true })
      const geometry = new THREE.BoxGeometry(item.size.widthMeters, height, item.size.depthMeters)
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), furnitureSelectionMaterial)
      outline.position.copy(position).setY(position.y + height / 2)
      outline.rotation.copy(asset.rotation)
      outline.scale.setScalar(tokens.scale)
      outline.userData.objectId = item.objectId
      outline.userData.objectType = tokens.marker
      furnitureGroup.add(outline)
      furnitureOutlineObjects.push(outline)

      if (canDirectManipulateFurniture()) {
        const handle = createFurnitureRotationHandle(item, position)
        handle.rotation.copy(asset.rotation)
        furnitureGroup.add(handle)
      }
    }
  }
}

function createFurnitureRotationHandle(item: FurnitureObject, position: THREE.Vector3): THREE.Group {
  const width = Math.max(item.size.widthMeters, 0.2)
  const depth = Math.max(item.size.depthMeters, 0.2)
  const handleOffset = Math.max(0.42, Math.min(0.7, depth * 0.34))
  const group = new THREE.Group()
  group.position.copy(position).setY(0.24)
  group.userData.objectId = item.objectId
  group.userData.objectType = 'furniture-rotate-handle'

  const stem = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, -depth / 2),
      new THREE.Vector3(0, 0, -depth / 2 - handleOffset),
    ]),
    new THREE.LineBasicMaterial({ color: 0x0ea5e9 }),
  )
  stem.userData.objectId = item.objectId
  stem.userData.objectType = 'furniture-rotate-handle'
  group.add(stem)

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.11, 0.17, 32),
    new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
    }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.set(0, 0.01, -depth / 2 - handleOffset)
  ring.userData.objectId = item.objectId
  ring.userData.objectType = 'furniture-rotate-handle'
  group.add(ring)
  furnitureRotateHandleObjects.push(ring)

  const knob = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
  )
  knob.position.copy(ring.position).setY(0.04)
  knob.userData.objectId = item.objectId
  knob.userData.objectType = 'furniture-rotate-handle'
  group.add(knob)
  furnitureRotateHandleObjects.push(knob)

  const gripLabel = createPlanTextSprite('rotate', {
    background: 'rgba(14, 165, 233, 0.92)',
    color: '#ffffff',
    fontSize: 38,
  })
  gripLabel.position.set(0, 0.18, -depth / 2 - handleOffset - 0.26)
  scalePlanTextSprite(gripLabel, 0.2, Math.max(0.85, width * 0.7))
  group.add(gripLabel)

  return group
}

function rebuildPlanMeasurementOverlay(): void {
  for (const child of [...measurementOverlayGroup.children]) {
    measurementOverlayGroup.remove(child)
    disposeObject3D(child)
  }

  if (spatialModel.viewMode !== '2d' || splitViewActive || activeEditorTool !== 'measure') {
    measurementOverlayGroup.visible = false
    return
  }

  const bounds = roomBounds(spatialModel)
  const width = Math.max(bounds.widthMeters, 0.1)
  const depth = Math.max(bounds.depthMeters, 0.1)
  const offset = Math.max(0.42, Math.min(width, depth) * 0.14)
  const y = 0.2

  addPlanWallStrips(width, depth)
  addDimensionLine({
    label: `${width.toFixed(2)} m`,
    start: { x: 0, y: -offset },
    end: { x: width, y: -offset },
    labelAt: { x: width / 2, y: -offset - 0.18 },
    height: y,
  })
  addDimensionLine({
    label: `${width.toFixed(2)} m`,
    start: { x: 0, y: depth + offset },
    end: { x: width, y: depth + offset },
    labelAt: { x: width / 2, y: depth + offset + 0.18 },
    height: y,
  })
  addDimensionLine({
    label: `${depth.toFixed(2)} m`,
    start: { x: -offset, y: 0 },
    end: { x: -offset, y: depth },
    labelAt: { x: -offset - 0.24, y: depth / 2 },
    height: y,
  })
  addDimensionLine({
    label: `${depth.toFixed(2)} m`,
    start: { x: width + offset, y: 0 },
    end: { x: width + offset, y: depth },
    labelAt: { x: width + offset + 0.24, y: depth / 2 },
    height: y,
  })

  const areaLabel = createPlanTextSprite(
    `${'Area'} ${polygonAreaSquareMeters().toFixed(1)} m² · ${spatialModel.furniture.length} ${'objects'}`,
    {
      background: 'rgba(255, 255, 255, 0.9)',
      color: '#111827',
      fontSize: 42,
    },
  )
  areaLabel.position.copy(metricPointToScene(width / 2, depth / 2, 0.24))
  scalePlanTextSprite(areaLabel, 0.28, Math.max(2.1, width * 0.72))
  measurementOverlayGroup.add(areaLabel)
  addActiveMeasurementLine()
  measurementOverlayGroup.visible = true
}

function addPlanWallStrips(width: number, depth: number): void {
  const thickness = 0.08
  addPlanMetricRect({ x: width / 2, y: -thickness / 2, width: width + thickness * 2, depth: thickness })
  addPlanMetricRect({ x: width / 2, y: depth + thickness / 2, width: width + thickness * 2, depth: thickness })
  addPlanMetricRect({ x: -thickness / 2, y: depth / 2, width: thickness, depth: depth })
  addPlanMetricRect({ x: width + thickness / 2, y: depth / 2, width: thickness, depth: depth })
}

function addPlanMetricRect(options: { x: number; y: number; width: number; depth: number }): void {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(options.width, 0.045, options.depth),
    new THREE.MeshBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.96, depthWrite: false }),
  )
  mesh.position.copy(metricPointToScene(options.x, options.y, 0.16))
  measurementOverlayGroup.add(mesh)
}

function addDimensionLine(options: {
  label: string
  start: { x: number; y: number }
  end: { x: number; y: number }
  labelAt: { x: number; y: number }
  height: number
}): void {
  const start = metricPointToScene(options.start.x, options.start.y, options.height)
  const end = metricPointToScene(options.end.x, options.end.y, options.height)
  const direction = end.clone().sub(start).setY(0).normalize()
  const perpendicular = new THREE.Vector3(-direction.z, 0, direction.x)
  const arrowLength = 0.12
  const arrowWidth = 0.06
  const points = [
    start,
    end,
    start,
    start.clone().add(direction.clone().multiplyScalar(arrowLength)).add(perpendicular.clone().multiplyScalar(arrowWidth)),
    start,
    start.clone().add(direction.clone().multiplyScalar(arrowLength)).add(perpendicular.clone().multiplyScalar(-arrowWidth)),
    end,
    end.clone().add(direction.clone().multiplyScalar(-arrowLength)).add(perpendicular.clone().multiplyScalar(arrowWidth)),
    end,
    end.clone().add(direction.clone().multiplyScalar(-arrowLength)).add(perpendicular.clone().multiplyScalar(-arrowWidth)),
  ]
  const line = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: 0x111827 }),
  )
  measurementOverlayGroup.add(line)

  const label = createPlanTextSprite(options.label, {
    background: 'rgba(255, 255, 255, 0.92)',
    color: '#111827',
    fontSize: 56,
  })
  label.position.copy(metricPointToScene(options.labelAt.x, options.labelAt.y, options.height + 0.04))
  scalePlanTextSprite(label, 0.3, 1.45)
  measurementOverlayGroup.add(label)
}

function addActiveMeasurementLine(): void {
  const activeSegment =
    measurementStartPoint && measurementPreviewPoint
      ? { start: measurementStartPoint, end: measurementPreviewPoint }
      : measurementSegment
  if (!activeSegment) {
    return
  }
  const distance = measurementDistance(activeSegment)
  if (distance < 0.01) {
    return
  }
  addMeasurementSegmentLine(activeSegment, `${distance.toFixed(2)} m`)
}

function addMeasurementSegmentLine(segment: MeasurementSegment, labelText: string): void {
  const start = metricPointToScene(segment.start.x, segment.start.y, 0.34)
  const end = metricPointToScene(segment.end.x, segment.end.y, 0.34)
  const direction = end.clone().sub(start).setY(0)
  if (direction.length() < 0.001) {
    return
  }
  direction.normalize()
  const perpendicular = new THREE.Vector3(-direction.z, 0, direction.x)
  const points = [
    start,
    end,
    start,
    start.clone().add(perpendicular.clone().multiplyScalar(0.08)),
    start,
    start.clone().add(perpendicular.clone().multiplyScalar(-0.08)),
    end,
    end.clone().add(perpendicular.clone().multiplyScalar(0.08)),
    end,
    end.clone().add(perpendicular.clone().multiplyScalar(-0.08)),
  ]
  const line = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: 0x0ea5e9 }),
  )
  measurementOverlayGroup.add(line)

  const midpoint = {
    x: (segment.start.x + segment.end.x) / 2,
    y: (segment.start.y + segment.end.y) / 2,
  }
  const label = createPlanTextSprite(labelText, {
    background: 'rgba(14, 165, 233, 0.94)',
    color: '#ffffff',
    fontSize: 56,
  })
  label.position.copy(
    metricPointToScene(
      midpoint.x + perpendicular.x * 0.18,
      midpoint.y + perpendicular.z * 0.18,
      0.42,
    ),
  )
  scalePlanTextSprite(label, 0.3, 1.55)
  measurementOverlayGroup.add(label)
}

function handleMeasurementPointerDown(event: PointerEvent): void {
  const point = measurementPointFromCanvasEvent(event)
  if (!point) {
    measurementStatusElement.textContent = 'Click a room or furniture boundary to start measuring.'
    return
  }

  if (!measurementStartPoint) {
    measurementStartPoint = point
    measurementPreviewPoint = null
    measurementSegment = null
    measurementStatusElement.textContent = `Measurement start: ${point.label}. Click another boundary.`
    rebuildPlanMeasurementOverlay()
    return
  }

  measurementSegment = {
    start: measurementStartPoint,
    end: point,
  }
  measurementStatusElement.textContent = `Measured ${measurementDistance(measurementSegment).toFixed(2)} m between ${measurementStartPoint.label} and ${point.label}.`
  measurementStartPoint = null
  measurementPreviewPoint = null
  rebuildPlanMeasurementOverlay()
}

function updateMeasurementPreview(event: PointerEvent): void {
  const point = measurementPointFromCanvasEvent(event, true)
  if (!point) {
    return
  }
  measurementPreviewPoint = point
  rebuildPlanMeasurementOverlay()
}

function measurementPointFromCanvasEvent(event: MouseEvent | PointerEvent | DragEvent, allowFreePoint = false): MeasurementPoint | null {
  const metricPoint = metricPointFromCanvasEvent(event)
  if (!metricPoint) {
    return null
  }
  const boundaryPoint = closestMeasurementBoundaryPoint(metricPoint)
  if (boundaryPoint) {
    return boundaryPoint
  }
  return allowFreePoint
    ? {
        ...metricPoint,
        label: 'preview point',
        sourceType: 'free',
        sourceId: 'measurement-preview',
      }
    : null
}

function closestMeasurementBoundaryPoint(point: { x: number; y: number }): MeasurementPoint | null {
  let closest:
    | {
        point: { x: number; y: number }
        distance: number
        segment: MeasurementBoundarySegment
      }
    | null = null

  for (const segment of measurementBoundarySegments()) {
    const projected = closestPointOnMetricSegment(point, segment.start, segment.end)
    const distance = Math.hypot(projected.x - point.x, projected.y - point.y)
    if (!closest || distance < closest.distance) {
      closest = { point: projected, distance, segment }
    }
  }

  if (!closest || closest.distance > 0.28) {
    return null
  }

  return {
    x: Number(closest.point.x.toFixed(2)),
    y: Number(closest.point.y.toFixed(2)),
    label: closest.segment.label,
    sourceType: closest.segment.sourceType,
    sourceId: closest.segment.sourceId,
  }
}

function measurementBoundarySegments(): MeasurementBoundarySegment[] {
  const roomPoints = spatialModel.room.floorPlan.metricGeometry.points
  const roomSegments = roomPoints.map((point, index) => {
    const next = roomPoints[(index + 1) % roomPoints.length]
    return {
      start: point,
      end: next,
      label: `room edge ${index + 1}`,
      sourceType: 'room' as const,
      sourceId: spatialModel.room.objectId,
    }
  })

  const furnitureSegments = spatialModel.furniture.flatMap((item) => {
    const corners = furnitureFootprintCorners(item)
    return corners.map((point, index) => ({
      start: point,
      end: corners[(index + 1) % corners.length],
      label: `${localizedFurnitureLabel(item)} edge ${index + 1}`,
      sourceType: 'furniture' as const,
      sourceId: item.objectId,
    }))
  })

  return [...roomSegments, ...furnitureSegments]
}

function furnitureFootprintCorners(item: FurnitureObject): Array<{ x: number; y: number }> {
  return furnitureFootprintCornersAt(item, item.position)
}

function closestPointOnMetricSegment(
  point: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
): { x: number; y: number } {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared <= 0.0001) {
    return start
  }
  const amount = clampNumber(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1)
  return {
    x: start.x + dx * amount,
    y: start.y + dy * amount,
  }
}

function measurementDistance(segment: MeasurementSegment): number {
  return Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y)
}

function createPlanTextSprite(
  text: string,
  options: { background: string; color: string; fontSize: number },
): THREE.Sprite {
  const canvas = document.createElement('canvas')
  const measureCanvas = document.createElement('canvas')
  const measureContext = measureCanvas.getContext('2d')
  if (!measureContext) {
    throw new Error('Could not create plan label canvas context.')
  }
  const font = `700 ${options.fontSize}px Inter, system-ui, sans-serif`
  measureContext.font = font
  canvas.width = Math.ceil(clampNumber(measureContext.measureText(text).width + 88, 220, 720))
  canvas.height = 128
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Could not create plan label canvas context.')
  }
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = options.background
  roundRect(context, 12, 20, canvas.width - 24, canvas.height - 40, 14)
  context.fill()
  context.fillStyle = options.color
  context.font = font
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 56)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  })
  const sprite = new THREE.Sprite(material)
  sprite.userData.objectType = 'plan-label'
  sprite.userData.aspectRatio = canvas.width / canvas.height
  return sprite
}

function scalePlanTextSprite(sprite: THREE.Sprite, height: number, maxWidth = Number.POSITIVE_INFINITY): void {
  const aspectRatio = typeof sprite.userData.aspectRatio === 'number' ? sprite.userData.aspectRatio : 4
  sprite.scale.set(Math.min(maxWidth, height * aspectRatio), height, 1)
}

function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  context.beginPath()
  context.moveTo(x + radius, y)
  context.lineTo(x + width - radius, y)
  context.quadraticCurveTo(x + width, y, x + width, y + radius)
  context.lineTo(x + width, y + height - radius)
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height)
  context.lineTo(x + radius, y + height)
  context.quadraticCurveTo(x, y + height, x, y + height - radius)
  context.lineTo(x, y + radius)
  context.quadraticCurveTo(x, y, x + radius, y)
  context.closePath()
}

function updateCaptureSessionStatus(): void {
  if (!captureSessionForSceneUnderstanding) {
    captureSessionStatusElement.textContent = 'No capture session images'
    return
  }
  const roleCount = captureSessionForSceneUnderstanding.availableRoles.length
  if (roleCount === 0) {
    captureSessionStatusElement.textContent = 'No capture session images'
    return
  }
  captureSessionStatusElement.textContent = captureRoleSummary(captureSessionForSceneUnderstanding)
}

function updateSpatialStatus(): void {
  spatialStatusElement.textContent = localizedSpatialSummary(spatialModel)
  sceneStatusElement.textContent = localizedSpatialSummary(spatialModel)
  inspectorStatusElement.textContent = inspectorSummary(spatialModel)
  measurementStatusElement.textContent = measurementSummary(spatialModel)
  updatePlanHint()
  updateCandidateTray()
  const warning = placementWarning(spatialModel)
  placementStatusElement.hidden = warning === null
  placementStatusElement.textContent = warning ?? ''
  placementSummaryElement.textContent = warning ?? 'All objects inside room bounds'
  view2dButtonElement.setAttribute('aria-pressed', String(spatialModel.viewMode === '2d' && !splitViewActive))
  view3dButtonElement.setAttribute('aria-pressed', String(spatialModel.viewMode === '3d' && !splitViewActive))
  viewSplitButtonElement.setAttribute('aria-pressed', String(splitViewActive))
  viewWalkthroughButtonElement.setAttribute('aria-pressed', String(spatialModel.viewMode === 'walkthrough' && !splitViewActive))
  view2dButtonElement.classList.toggle('is-active', spatialModel.viewMode === '2d' && !splitViewActive)
  view3dButtonElement.classList.toggle('is-active', spatialModel.viewMode === '3d' && !splitViewActive)
  viewSplitButtonElement.classList.toggle('is-active', splitViewActive)
  viewWalkthroughButtonElement.classList.toggle('is-active', spatialModel.viewMode === 'walkthrough' && !splitViewActive)
  if (walkthroughHudElement) {
    walkthroughHudElement.hidden = spatialModel.viewMode !== 'walkthrough'
  }
  for (const button of reconstructionModeButtons) {
    const active = button.dataset.reconstructionMode === spatialModel.reconstructionMode
    button.setAttribute('aria-pressed', String(active))
    button.classList.toggle('is-active', active)
  }
  applyLayerVisibility()
  updateOutlineValidityPanel()
  updateScaleCalibrationPanel()
  updateFloorPlanReviewPanel()
  updateEditorStatusBar()
  updatePersistencePanel()
  const furnitureSelected = spatialModel.selected?.objectType === 'furniture'
  const fixtureSelected = spatialModel.selected?.objectType === 'fixture'
  const selected = selectedFurniture()
  const fixture = selectedFixture()
  furnitureCountElement.textContent = `${spatialModel.furniture.length} ${
    spatialModel.furniture.length === 1 ? 'object' : 'objects'
  }`
  furnitureCatalogStatusElement.textContent =
    spatialModel.furniture.length === 0
      ? 'Catalog presets are available. Add one to start layout planning.'
      : 'Select an object in the viewport or add another preset.'
  selectionStateElement.textContent = selected
    ? selected.locked
      ? 'Locked'
      : 'Selected'
    : fixture
      ? 'Fixture'
    : 'Room'
  selectionStateElement.className = selected
    ? selected.locked
      ? 'state-pill warning'
      : 'state-pill selected'
    : fixture
      ? 'state-pill measurement'
      : 'state-pill confirmed'
  updateFurnitureInspector(selected, fixture, warning)
  for (const button of furnitureEditButtons) {
    const action = button.dataset.furnitureEdit
    const locked = selected?.locked === true
    button.disabled =
      !furnitureSelected || (locked && action !== 'toggle-lock' && action !== 'delete')
    if (action === 'toggle-lock') {
      button.textContent = locked ? 'Unlock object' : 'Lock object'
    }
  }
  for (const button of fixtureEditButtonElements) {
    button.disabled = !fixtureSelected
  }
}

function updateFurnitureInspector(
  selected: FurnitureObject | null,
  fixture: StructuralFixtureObject | null,
  warning: string | null,
): void {
  furnitureObjectListElement.innerHTML = furnitureObjectListMarkup()
  updateTransformControls(selected, fixture)
  updateSelectedObjectOverlay(selected, fixture)

  if (selected) {
    selectedObjectTitleElement.textContent = localizedFurnitureLabel(selected)
    selectedObjectSourceElement.textContent = selectedFurnitureSourceLabel(selected)
  } else if (fixture) {
    selectedObjectTitleElement.textContent = localizedFixtureLabel(fixture)
    selectedObjectSourceElement.textContent = 'structural fixture'
  } else {
    selectedObjectTitleElement.textContent = 'Room shell'
    selectedObjectSourceElement.textContent = 'meters coordinate space'
  }

  const selectedOutside = selected ? furnitureOutsideRoom(selected, roomBounds(spatialModel)) : false
  const warningMessage = selectedOutside
    ? `${selected?.label ?? 'Object'} is outside room bounds. Move or resize it before saving.`
    : warning
  const stateClass = warningMessage ? 'collision' : 'confirmed'
  const stateLabel = warningMessage ? 'collision' : 'clear'
  furniturePlacementWarningElement.innerHTML = `<span class="state-pill ${stateClass}">${stateLabel}</span><span>${escapeHtml(
    warningMessage ?? 'All objects inside room bounds',
  )}</span>`
}

function updateSelectedObjectOverlay(
  selected: FurnitureObject | null,
  fixture: StructuralFixtureObject | null,
): void {
  const panelVisible = selected !== null || fixture !== null
  const toolbarVisible = selected !== null && spatialModel.viewMode === '2d' && !splitViewActive
  selectedFurniturePanelElement.hidden = !panelVisible
  selectedFurnitureToolbarElement.hidden = !toolbarVisible
  selectedFurniturePanelElement.dataset.objectType = selected ? 'furniture' : fixture ? 'fixture' : 'none'
  if (!panelVisible) {
    selectedFurniturePreviewElement.className = 'selected-furniture-preview'
    selectedFurniturePreviewElement.style.removeProperty('--preview-color')
    selectedFurniturePreviewElement.style.removeProperty('--preview-rotation')
    return
  }

  if (selected) {
    selectedFurniturePanelTitleElement.textContent = `${localizedFurnitureLabel(selected)} - ${selected.category}`
    selectedFurniturePanelSourceElement.textContent = selectedFurnitureSourceLabel(selected)
    selectedFurniturePanelDimensionsElement.textContent = furnitureDimensionsCentimeters(selected)
    selectedFurniturePreviewElement.className = `selected-furniture-preview selected-furniture-preview--${selected.category}`
    selectedFurniturePreviewElement.style.setProperty('--preview-color', selected.color)
    selectedFurniturePreviewElement.style.setProperty('--preview-rotation', `${selected.rotationDegrees}deg`)
    selectedFurniturePreviewElement.classList.toggle('is-flipped-x', selected.flipX === true)
    selectedFurniturePreviewElement.classList.toggle('is-flipped-y', selected.flipY === true)
  } else if (fixture) {
    selectedFurniturePanelTitleElement.textContent = `${localizedFixtureLabel(fixture)} - ${fixture.category}`
    selectedFurniturePanelSourceElement.textContent = selectedFixtureSourceLabel(fixture)
    selectedFurniturePanelDimensionsElement.textContent = fixtureDimensionsCentimeters(fixture)
    selectedFurniturePreviewElement.className = `selected-furniture-preview selected-furniture-preview--fixture selected-furniture-preview--${fixture.category}`
    selectedFurniturePreviewElement.style.setProperty('--preview-color', fixturePreviewColor(fixture))
    selectedFurniturePreviewElement.style.setProperty('--preview-rotation', `${fixture.rotationDegrees}deg`)
    selectedFurniturePreviewElement.classList.remove('is-flipped-x', 'is-flipped-y')
  }
  updateSelectedFurnitureOverlayPosition()
}

function updateSelectedFurnitureOverlayPosition(): void {
  const selected = selectedFurniture()
  if (!selected || selectedFurnitureToolbarElement.hidden || spatialModel.viewMode !== '2d' || splitViewActive) {
    return
  }
  const rect = viewportElement.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) {
    return
  }
  const anchor = metricPointToScene(selected.position.x, selected.position.y, 0.38)
  anchor.project(camera)
  const x = (anchor.x * 0.5 + 0.5) * rect.width
  const y = (-anchor.y * 0.5 + 0.5) * rect.height
  const clampedX = clampNumber(x, 178, Math.max(178, rect.width - 178))
  const clampedY = clampNumber(y - 36, 96, Math.max(96, rect.height - 32))
  selectedFurnitureToolbarElement.style.left = `${clampedX}px`
  selectedFurnitureToolbarElement.style.top = `${clampedY}px`
}

function furnitureDimensionsCentimeters(item: FurnitureObject): string {
  const width = Math.round(item.size.widthMeters * 100)
  const depth = Math.round(item.size.depthMeters * 100)
  const height = Math.round(item.size.heightMeters * 100)
  return `${width}cm x ${depth}cm x ${height}cm`
}

function fixtureDimensionsCentimeters(item: StructuralFixtureObject): string {
  const size = item.size ?? structuralFixtureSizePriorForCategory(item.category).size
  const width = Math.round(size.x * 100)
  const depth = Math.round(size.z * 100)
  const height = Math.round(size.y * 100)
  return `${width}cm x ${depth}cm x ${height}cm`
}

function furnitureObjectListMarkup(): string {
  if (spatialModel.furniture.length === 0) {
    return `<p class="object-list-empty">${'No furniture proxies placed yet.'}</p>`
  }

  const bounds = roomBounds(spatialModel)
  return spatialModel.furniture
    .map((item) => {
      const selected = spatialModel.selected?.objectId === item.objectId
      const state = furnitureObjectState(item, selected, bounds)
      return `<button class="object-chip${selected ? ' is-selected' : ''}${
        state.className === 'collision' ? ' is-collision' : ''
      }" type="button" role="listitem" data-furniture-select="${escapeAttribute(item.objectId)}">
        <strong>${escapeHtml(localizedFurnitureLabel(item))}</strong>
        <span class="state-pill ${state.className}">${state.label}</span>
        <small>${item.size.widthMeters.toFixed(2)} x ${item.size.depthMeters.toFixed(
          2,
        )} m · ${escapeHtml(item.assetId ?? furnitureSizePriorForCategory(item.category).assetId)} · x ${item.position.x.toFixed(
          2,
        )} · y ${item.position.y.toFixed(2)}</small>
      </button>`
    })
    .join('')
}

function selectedFurnitureSourceLabel(item: FurnitureObject): string {
  const assetId = item.assetId ?? furnitureSizePriorForCategory(item.category).assetId
  const source = item.source === 'cv_candidate'
    ? 'CV candidate model'
    : 'catalog model'
  return `${source} · ${assetId}`
}

function selectedFixtureSourceLabel(item: StructuralFixtureObject): string {
  const assetId = structuralFixtureSizePriorForCategory(item.category).assetId
  return `${'structural fixture'} · ${item.wallId} · ${assetId}`
}

function fixturePreviewColor(item: StructuralFixtureObject): string {
  if (item.category === 'window') return '#60a5fa'
  if (item.category === 'door') return '#a16207'
  return '#94a3b8'
}

function furnitureObjectState(
  item: FurnitureObject,
  selected: boolean,
  bounds: ReturnType<typeof roomBounds>,
): { className: string; label: string } {
  if (furnitureOutsideRoom(item, bounds)) {
    return { className: 'collision', label: 'collision' }
  }
  if (selected) {
    return { className: 'selected', label: 'selected' }
  }
  if (item.source === 'cv_candidate') {
    return { className: 'candidate', label: 'candidate' }
  }
  return { className: 'confirmed', label: 'confirmed' }
}

function updateTransformControls(
  selected: FurnitureObject | null,
  fixture: StructuralFixtureObject | null,
): void {
  if (!selected && !fixture) {
    transformXReadoutElement.textContent = '--'
    transformYReadoutElement.textContent = '--'
    transformRotationReadoutElement.textContent = '--'
    transformSizeReadoutElement.textContent = '--'
    for (const input of transformInputElements) {
      input.disabled = true
    }
    for (const output of transformOutputElements) {
      output.textContent = '--'
    }
    for (const input of selectedSizeInputElements) {
      input.disabled = true
      input.value = ''
    }
    for (const output of selectedSizeOutputElements) {
      output.textContent = '--'
    }
    return
  }

  const bounds = roomBounds(spatialModel)
  if (fixture && !selected) {
    const size = fixture.size ?? structuralFixtureSizePriorForCategory(fixture.category).size
    const position = fixture.position ?? { x: size.x / 2, y: Math.max(size.y / 2, 0.5), z: 0 }
    const wallLength = fixture.wallId === 'right-wall' || fixture.wallId === 'left-wall'
      ? bounds.depthMeters
      : bounds.widthMeters
    transformXReadoutElement.textContent = `${position.x.toFixed(2)} m`
    transformYReadoutElement.textContent = `${position.y.toFixed(2)} m`
    transformRotationReadoutElement.textContent = `${fixture.rotationDegrees.toFixed(0)} deg`
    transformSizeReadoutElement.textContent = `${size.x.toFixed(2)} x ${size.z.toFixed(2)} x ${size.y.toFixed(2)} m`
    setTransformControl('position-x', position.x, 0, Math.max(wallLength, 0.2), true)
    setTransformControl('position-y', position.y, 0, Math.max(spatialModel.room.heightMeters, 0.2), true)
    setTransformControl('rotation', fixture.rotationDegrees, 0, 345, true)
    setTransformControl('width', size.x, 0.2, Math.max(wallLength, 0.2), false)
    setTransformControl('depth', size.z, 0.05, 0.5, false)
    setTransformControl('height', size.y, 0.2, Math.max(spatialModel.room.heightMeters, 0.2), false)
    setSelectedSizeControl('width', size.x, 0.2, Math.max(wallLength, 0.2), false)
    setSelectedSizeControl('depth', size.z, 0.05, 0.5, false)
    setSelectedSizeControl('height', size.y, 0.2, Math.max(spatialModel.room.heightMeters, 0.2), false)
    return
  }

  if (!selected) {
    return
  }

  transformXReadoutElement.textContent = `${selected.position.x.toFixed(2)} m`
  transformYReadoutElement.textContent = `${selected.position.y.toFixed(2)} m`
  transformRotationReadoutElement.textContent = `${selected.rotationDegrees.toFixed(0)} deg`
  transformSizeReadoutElement.textContent = `${selected.size.widthMeters.toFixed(
    2,
  )} x ${selected.size.depthMeters.toFixed(2)} x ${selected.size.heightMeters.toFixed(2)} m`
  const positionXMin = Math.min(-bounds.widthMeters, selected.position.x - bounds.widthMeters)
  const positionXMax = Math.max(bounds.widthMeters * 2, selected.position.x + bounds.widthMeters)
  const positionYMin = Math.min(-bounds.depthMeters, selected.position.y - bounds.depthMeters)
  const positionYMax = Math.max(bounds.depthMeters * 2, selected.position.y + bounds.depthMeters)
  setTransformControl('position-x', selected.position.x, positionXMin, positionXMax, false)
  setTransformControl('position-y', selected.position.y, positionYMin, positionYMax, false)
  setTransformControl('rotation', selected.rotationDegrees, 0, 345, false)
  setTransformControl('width', selected.size.widthMeters, 0.2, Math.max(bounds.widthMeters, 0.2), false)
  setTransformControl('depth', selected.size.depthMeters, 0.2, Math.max(bounds.depthMeters, 0.2), false)
  setTransformControl('height', selected.size.heightMeters, 0.2, Math.max(spatialModel.room.heightMeters, 0.2), false)
  setSelectedSizeControl('width', selected.size.widthMeters, 0.2, Math.max(bounds.widthMeters, 0.2), selected.locked === true)
  setSelectedSizeControl('depth', selected.size.depthMeters, 0.2, Math.max(bounds.depthMeters, 0.2), selected.locked === true)
  setSelectedSizeControl('height', selected.size.heightMeters, 0.2, Math.max(spatialModel.room.heightMeters, 0.2), selected.locked === true)
}

function setTransformControl(
  field: TransformField,
  value: number,
  min: number,
  max: number,
  disabled: boolean,
): void {
  const inputs = transformInputElements.filter((item) => item.dataset.transformField === field)
  const outputs = transformOutputElements.filter((item) => item.dataset.transformOutput === field)
  for (const input of inputs) {
    input.disabled = disabled
    input.min = String(min)
    input.max = String(max)
    input.value = String(value)
  }
  for (const output of outputs) {
    output.textContent = field === 'rotation' ? `${Math.round(value)} deg` : `${value.toFixed(2)} m`
  }
}

function setSelectedSizeControl(
  field: Extract<TransformField, 'width' | 'depth' | 'height'>,
  value: number,
  min: number,
  max: number,
  disabled: boolean,
): void {
  const inputs = selectedSizeInputElements.filter((item) => item.dataset.selectedSizeField === field)
  const outputs = selectedSizeOutputElements.filter((item) => item.dataset.selectedSizeOutput === field)
  for (const input of inputs) {
    input.disabled = disabled
    input.min = String(min)
    input.max = String(max)
    input.value = value.toFixed(2)
  }
  for (const output of outputs) {
    output.textContent = `${value.toFixed(2)} m`
  }
}

function updateCandidateTray(): void {
  const items = candidateTrayItems(spatialModel)
  const activeCount = items.filter((item) => !item.rejected).length
  const coverage = currentSceneCoverage()
  candidateTrayCountElement.textContent = `${items.length} draft ${items.length === 1 ? 'item' : 'items'}`
  if (items.length === 0) {
    candidateTrayStatusElement.textContent = 'No auto-placement draft loaded.'
    candidateTrayListElement.innerHTML = ''
    return
  }
  const needsReviewCount = items.filter((item) => item.lowConfidence && !item.rejected).length
  const guidance = localizedCoverageGuidance(coverage)
  candidateTrayStatusElement.textContent = `${activeCount} auto-placed draft items; ${needsReviewCount} need review. ${guidance}`
  candidateTrayListElement.innerHTML = items.map(candidateTrayItemMarkup).join('')
}

function currentSceneCoverage(): SceneCoverageSummary {
  return computeSceneCoverage({
    availableRoles: captureSessionForSceneUnderstanding?.availableRoles ?? [],
    images: captureSessionForSceneUnderstanding?.images ?? [],
    candidateObjects: spatialModel.candidateObjects,
    structuralFixtures: spatialModel.structuralFixtures,
  })
}

function localizedCoverageGuidance(summary: SceneCoverageSummary): string {
  return coverageGuidanceText(summary)
}

function candidateTrayItemMarkup(item: ReturnType<typeof candidateTrayItems>[number]): string {
  const stateClass = item.placed
    ? ' confirmed'
    : item.rejected || item.lowConfidence
      ? ' warning'
      : ' candidate'
  const cardStateClass = item.placed
    ? ' is-accepted'
    : item.lowConfidence
      ? ' is-low-confidence'
      : ''
  const disabled = item.rejected ? ' disabled' : ''
  const placeDisabled = item.rejected || item.placed ? ' disabled' : ''
  const placeText = item.placed ? 'Placed' : 'Add to draft'
  const rejectText = item.rejected ? 'Rejected' : 'Reject'
  return `
    <article class="candidate-card${item.rejected ? ' is-rejected' : ''}${cardStateClass}" role="listitem" data-candidate-id="${escapeAttribute(
      item.candidateId,
    )}">
      <div class="candidate-card-header">
        <strong>${escapeHtml(item.label)}</strong>
        <span class="state-pill${stateClass}">${escapeHtml(localizedCandidateState(item.reviewLabel))}</span>
      </div>
      <dl class="candidate-meta">
        <div>
          <dt>${'Confidence'}</dt>
          <dd>${escapeHtml(item.confidenceLabel)}</dd>
        </div>
        <div>
          <dt>${'Source'}</dt>
          <dd>${escapeHtml(item.sourceLabel)}</dd>
        </div>
      </dl>
      <label class="candidate-category-field">
        <span>${'Category'}</span>
        <select data-candidate-category data-candidate-id="${escapeAttribute(item.candidateId)}"${disabled}>
          ${candidateCategoryOptions
            .map(
              (category) =>
                `<option value="${escapeAttribute(category)}"${category === item.category ? ' selected' : ''}>${escapeHtml(
                  category,
                )}</option>`,
            )
            .join('')}
        </select>
      </label>
      <div class="candidate-card-actions">
        <button type="button" data-candidate-action="reject" data-candidate-id="${escapeAttribute(
          item.candidateId,
        )}"${disabled}>${rejectText}</button>
        <button type="button" data-candidate-action="place" data-candidate-id="${escapeAttribute(
          item.candidateId,
        )}"${placeDisabled}>${placeText}</button>
      </div>
    </article>
  `
}

function placeCandidate(candidateId: string): void {
  const nextModel = placeCandidateInModel(spatialModel, candidateId)
  if (nextModel === spatialModel) {
    return
  }
  spatialModel = nextModel
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  geometryStatusElement.textContent = 'Candidate placed as an editable furniture object.'
  updateSpatialStatus()
  emitSceneState('roomforge.candidate.placed')
}

function placeFixtureCandidate(candidateId: string): void {
  const nextModel = placeFixtureCandidateInModel(spatialModel, candidateId)
  if (nextModel === spatialModel) {
    return
  }
  spatialModel = nextModel
  rebuildStructuralFixtures()
  geometryStatusElement.textContent = 'Candidate placed as an editable structural fixture.'
  updateSpatialStatus()
  emitSceneState('roomforge.fixture.placed')
}

function rejectCandidate(candidateId: string): void {
  const nextModel = rejectCandidateInModel(spatialModel, candidateId)
  if (nextModel === spatialModel) {
    return
  }
  spatialModel = nextModel
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  geometryStatusElement.textContent = 'Candidate rejected and removed from placed CV objects.'
  updateSpatialStatus()
  emitSceneState('roomforge.candidate.updated')
}

function updateCandidateCategory(candidateId: string, category: string): void {
  const nextModel = updateCandidateCategoryInModel({
    model: spatialModel,
    candidateId,
    category,
  })
  if (nextModel === spatialModel) {
    return
  }
  spatialModel = recalculateCandidatePlacements(nextModel)
  geometryStatusElement.textContent = `Candidate category changed to ${category}; suggested size and asset were recalculated.`
  updateSpatialStatus()
  emitSceneState('roomforge.candidate.updated')
}

function localizedCandidateState(label: string): string {
  return label
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function escapeAttribute(value: string): string {
  return escapeHtml(value)
}

function localizedSpatialSummary(model: SpatialModel): string {
  const bounds = roomBounds(model)
  const selected =
    model.selected?.objectType === 'furniture'
      ? selectedFurniture()?.label ?? model.selected.objectId
      : model.selected?.objectType === 'fixture'
        ? selectedFixture()?.label ?? model.selected.objectId
      : 'room shell'
  const saveState = model.hasUnsavedChanges ? 'Unsaved changes' : 'Saved'
  const furnitureCount = `${model.furniture.length} furniture`

  return `${model.viewMode.toUpperCase()} | ${bounds.widthMeters.toFixed(2)} m x ${bounds.depthMeters.toFixed(
      2,
    )} m | ${furnitureCount} | selected ${selected} | ${saveState}`
}

function emitSceneState(type: string, requestId?: string): void {
  postToParent({
    type,
    version: BRIDGE_VERSION,
    requestId,
    payload: spatialModelPayload(),
  })
  scheduleLayoutAutosave()
}

function scheduleLayoutAutosave(): void {
  if (!spatialModel.hasUnsavedChanges) {
    return
  }
  if (layoutAutosaveTimer !== undefined) {
    window.clearTimeout(layoutAutosaveTimer)
  }
  layoutAutosaveTimer = window.setTimeout(() => {
    layoutAutosaveTimer = undefined
    if (spatialModel.hasUnsavedChanges) {
      saveLayoutFromEditor()
    }
  }, 650)
}

function spatialModelPayload(): Record<string, unknown> {
  return {
    sceneId: spatialModel.sceneId,
    coordinateSpace: spatialModel.coordinateSpace,
    unit: spatialModel.unit,
    viewMode: spatialModel.viewMode,
    reconstructionMode: spatialModel.reconstructionMode,
    ...(spatialModel.splatAssetUrl ? { splatAssetUrl: spatialModel.splatAssetUrl } : {}),
    ...(spatialModel.shellSplatAssetUrl ? { shellSplatAssetUrl: spatialModel.shellSplatAssetUrl } : {}),
    splatCalibrationTransform: spatialModel.splatCalibrationTransform,
    ...(spatialModel.segmentedSplatObjects.length > 0
      ? { segmentedSplatObjects: spatialModel.segmentedSplatObjects }
      : {}),
    splitViewActive,
    layerVisibility: { ...layerVisibility },
    canvasToggleState: { ...canvasToggleState },
    selected: spatialModel.selected,
    hasUnsavedChanges: spatialModel.hasUnsavedChanges,
    scale: spatialModel.scale,
    room: spatialModel.room,
    furniture: spatialModel.furniture,
    candidateObjects: spatialModel.candidateObjects,
    placedObjects: spatialModel.placedObjects,
    confirmedObjects: spatialModel.confirmedObjects,
    structuralFixtures: spatialModel.structuralFixtures,
  }
}

function addFurniture(category: FurnitureCategory, position?: { x: number; y: number }): void {
  furnitureIdCounter += 1
  const defaults = furnitureDefaults({
    category,
    id: `furniture-${category}-${Date.now()}-${furnitureIdCounter}`,
    model: spatialModel,
  })
  const chosenVariantId = selectedStyleVariants.get(category)
  const chosenVariant = findStyleVariant(chosenVariantId)
  const customGlbUrl = customGlbUrlInput?.value.trim()
  const styledDefaults = chosenVariant
    ? {
        ...defaults,
        assetId: chosenVariant.assetId,
        styleVariantId: chosenVariant.variantId,
        label: chosenVariant.styleName,
        color: chosenVariant.primaryColor,
        size: { ...chosenVariant.defaultDimensionsMeters },
        ...(customGlbUrl ? { modelUrl: customGlbUrl } : chosenVariant.modelUrl ? { modelUrl: chosenVariant.modelUrl } : {}),
      }
    : {
        ...defaults,
        ...(customGlbUrl ? { modelUrl: customGlbUrl } : {}),
      }
  const item = position
    ? {
        ...styledDefaults,
        position: snappedFurniturePosition(styledDefaults, position),
      }
    : styledDefaults
  spatialModel = addFurnitureToModel(spatialModel, item)
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  updateSpatialStatus()
  geometryStatusElement.textContent = position
    ? `Placed ${item.label} at x ${item.position.x.toFixed(2)} m, y ${item.position.y.toFixed(2)} m.`
    : `Added ${item.label} to the measured room.`
  updatePlanHint()
  emitSceneState('roomforge.selection.changed')
}

function addStructuralFixture(category: 'window' | 'door'): void {
  fixtureIdCounter += 1
  const prior = structuralFixtureSizePriorForCategory(category)
  const fixtureId = `fixture-${category}-${Date.now()}-${fixtureIdCounter}`
  const wallId = 'front-wall'
  const bounds = roomBounds(spatialModel)
  const verticalCenter = category === 'window'
    ? Math.min(Math.max(prior.size.y / 2 + 0.8, 1.1), Math.max(spatialModel.room.heightMeters - prior.size.y / 2, 1.1))
    : prior.size.y / 2
  const fixture: StructuralFixtureObject = {
    fixtureId,
    category,
    wallId,
    label: prior.label,
    position: {
      x: clampFixtureOffsetForWall(bounds.widthMeters / 2, { wallId, size: prior.size }, spatialModel),
      y: Number(verticalCenter.toFixed(2)),
      z: 0,
    },
    size: { ...prior.size },
    rotationDegrees: 0,
    locked: false,
  }
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    selected: { objectId: fixture.fixtureId, objectType: 'fixture' },
    structuralFixtures: [...spatialModel.structuralFixtures, fixture],
  }
  rebuildStructuralFixtures()
  updateSpatialStatus()
  geometryStatusElement.textContent = `Added ${prior.label} to the front wall. Drag it along the wall to reposition it.`
  updatePlanHint()
  emitSceneState('roomforge.fixture.placed')
}

function draggedFurnitureCategory(dataTransfer: DataTransfer | null): FurnitureCategory | null {
  const raw =
    dataTransfer?.getData('application/x-roomforge-furniture-category') ||
    dataTransfer?.getData('text/plain')
  return isFurnitureCategory(raw) ? raw : null
}

function hasDraggedFurnitureCategory(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) {
    return false
  }
  const types = Array.from(dataTransfer.types)
  return types.includes('application/x-roomforge-furniture-category') || types.includes('text/plain')
}

function canDirectManipulateFurniture(): boolean {
  return spatialModel.viewMode === '2d' && !splitViewActive && activeEditorTool !== 'measure'
}

function canDirectManipulateFixture(): boolean {
  return spatialModel.viewMode === '2d' && !splitViewActive && activeEditorTool !== 'measure'
}

function metricPointFromCanvasEvent(event: MouseEvent | PointerEvent | DragEvent): { x: number; y: number } | null {
  setPointerFromEvent(event)
  raycaster.setFromCamera(pointer, camera)
  const target = new THREE.Vector3()
  if (!raycaster.ray.intersectPlane(dragPlane, target)) {
    return null
  }
  return scenePointToMetric(target)
}

function startFurnitureDrag(event: PointerEvent, objectId: unknown): void {
  if (!canDirectManipulateFurniture() || typeof objectId !== 'string') {
    return
  }
  const selected = spatialModel.furniture.find((item) => item.objectId === objectId)
  const metricPoint = metricPointFromCanvasEvent(event)
  if (!selected || selected.locked || !metricPoint) {
    if (selected?.locked) {
      geometryStatusElement.textContent = `${selected.label} is locked. Unlock it before dragging.`
    }
    return
  }
  activeFurnitureDrag = {
    pointerId: event.pointerId,
    objectId,
    offset: {
      x: selected.position.x - metricPoint.x,
      y: selected.position.y - metricPoint.y,
    },
  }
  viewportElement.classList.add('is-dragging-furniture')
  editorCanvas.setPointerCapture(event.pointerId)
  planHintElement.textContent = 'Dragging furniture on the 2D floor plan.'
}

function startFurnitureRotation(event: PointerEvent, objectId: unknown): void {
  if (!canDirectManipulateFurniture() || typeof objectId !== 'string') {
    return
  }
  const selected = spatialModel.furniture.find((item) => item.objectId === objectId)
  const metricPoint = metricPointFromCanvasEvent(event)
  if (!selected || selected.locked || !metricPoint) {
    if (selected?.locked) {
      geometryStatusElement.textContent = `${selected.label} is locked. Unlock it before rotating.`
    }
    return
  }
  activeFurnitureRotation = {
    pointerId: event.pointerId,
    objectId,
    center: selected.position,
    startAngleDegrees: angleDegreesBetweenPoints(selected.position, metricPoint),
    initialRotationDegrees: selected.rotationDegrees,
  }
  viewportElement.classList.add('is-rotating-furniture')
  editorCanvas.setPointerCapture(event.pointerId)
  planHintElement.textContent = 'Dragging the rotation handle.'
}

function updateFurnitureRotation(event: PointerEvent): void {
  if (!activeFurnitureRotation) {
    return
  }
  const selected = spatialModel.furniture.find((item) => item.objectId === activeFurnitureRotation?.objectId)
  const metricPoint = metricPointFromCanvasEvent(event)
  if (!selected || !metricPoint) {
    return
  }
  const angle = angleDegreesBetweenPoints(activeFurnitureRotation.center, metricPoint)
  const delta = signedPlanAngleDeltaDegrees(activeFurnitureRotation.startAngleDegrees, angle)
  const snappedRotation = snappedRotationDegrees(
    activeFurnitureRotation.initialRotationDegrees - delta,
  )
  if (Math.abs(snappedRotation - selected.rotationDegrees) < 0.5) {
    return
  }
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    furniture: spatialModel.furniture.map((item) =>
      item.objectId === selected.objectId ? { ...item, rotationDegrees: snappedRotation } : item,
    ),
  }
  rebuildFurniture()
  updateSpatialStatus()
}

function finishFurnitureRotation(event: PointerEvent): void {
  const selected = activeFurnitureRotation
    ? spatialModel.furniture.find((item) => item.objectId === activeFurnitureRotation?.objectId)
    : null
  if (editorCanvas.hasPointerCapture(event.pointerId)) {
    editorCanvas.releasePointerCapture(event.pointerId)
  }
  activeFurnitureRotation = null
  viewportElement.classList.remove('is-rotating-furniture')
  if (selected) {
    geometryStatusElement.textContent = `Rotated ${selected.label} to ${selected.rotationDegrees.toFixed(0)} degrees.`
  }
  updatePlanHint()
  updateSpatialStatus()
  emitSceneState('roomforge.scene.updated')
}

function cancelFurnitureRotation(event: PointerEvent): void {
  if (editorCanvas.hasPointerCapture(event.pointerId)) {
    editorCanvas.releasePointerCapture(event.pointerId)
  }
  activeFurnitureRotation = null
  viewportElement.classList.remove('is-rotating-furniture')
  updatePlanHint()
}

function angleDegreesBetweenPoints(center: { x: number; y: number }, point: { x: number; y: number }): number {
  return THREE.MathUtils.radToDeg(Math.atan2(point.y - center.y, point.x - center.x))
}

function snappedRotationDegrees(value: number): number {
  return snappedRotationDegreesForPlan(value, canvasToggleState.snap)
}

function updateFurnitureDrag(event: PointerEvent): void {
  if (!activeFurnitureDrag) {
    return
  }
  const selected = spatialModel.furniture.find((item) => item.objectId === activeFurnitureDrag?.objectId)
  const metricPoint = metricPointFromCanvasEvent(event)
  if (!selected || !metricPoint) {
    return
  }
  const nextPosition = snappedFurniturePosition(selected, {
    x: metricPoint.x + activeFurnitureDrag.offset.x,
    y: metricPoint.y + activeFurnitureDrag.offset.y,
  })
  if (
    Math.abs(nextPosition.x - selected.position.x) < 0.001 &&
    Math.abs(nextPosition.y - selected.position.y) < 0.001
  ) {
    return
  }
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    furniture: spatialModel.furniture.map((item) =>
      item.objectId === selected.objectId ? { ...item, position: nextPosition } : item,
    ),
  }
  rebuildFurniture()
  updateSpatialStatus()
}

function finishFurnitureDrag(event: PointerEvent): void {
  const selected = activeFurnitureDrag
    ? spatialModel.furniture.find((item) => item.objectId === activeFurnitureDrag?.objectId)
    : null
  if (editorCanvas.hasPointerCapture(event.pointerId)) {
    editorCanvas.releasePointerCapture(event.pointerId)
  }
  activeFurnitureDrag = null
  viewportElement.classList.remove('is-dragging-furniture')
  if (selected) {
    geometryStatusElement.textContent = `Moved ${selected.label} to x ${selected.position.x.toFixed(2)} m, y ${selected.position.y.toFixed(2)} m.`
  }
  updatePlanHint()
  updateSpatialStatus()
  emitSceneState('roomforge.scene.updated')
}

function cancelFurnitureDrag(event: PointerEvent): void {
  if (editorCanvas.hasPointerCapture(event.pointerId)) {
    editorCanvas.releasePointerCapture(event.pointerId)
  }
  activeFurnitureDrag = null
  viewportElement.classList.remove('is-dragging-furniture')
  updatePlanHint()
}

function startFixtureDrag(event: PointerEvent, fixtureId: unknown): void {
  if (!canDirectManipulateFixture() || typeof fixtureId !== 'string') {
    return
  }
  const selected = spatialModel.structuralFixtures.find((item) => item.fixtureId === fixtureId)
  if (!selected || selected.locked) {
    return
  }
  activeFixtureDrag = {
    pointerId: event.pointerId,
    fixtureId,
  }
  viewportElement.classList.add('is-dragging-fixture')
  editorCanvas.setPointerCapture(event.pointerId)
  planHintElement.textContent = 'Dragging the selected window or door along its wall.'
}

function updateFixtureDrag(event: PointerEvent): void {
  if (!activeFixtureDrag) {
    return
  }
  const selected = spatialModel.structuralFixtures.find((item) => item.fixtureId === activeFixtureDrag?.fixtureId)
  const metricPoint = metricPointFromCanvasEvent(event)
  if (!selected || !metricPoint) {
    return
  }
  const offset = fixtureOffsetFromMetricPoint(selected.wallId, metricPoint)
  const nextOffset = clampFixtureOffsetForWall(offset, selected, spatialModel)
  const currentOffset = selected.position?.x ?? 0
  if (Math.abs(nextOffset - currentOffset) < 0.001) {
    return
  }
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    structuralFixtures: spatialModel.structuralFixtures.map((item) =>
      item.fixtureId === selected.fixtureId
        ? { ...item, position: { ...(item.position ?? { x: 0, y: 1, z: 0 }), x: nextOffset } }
        : item,
    ),
  }
  rebuildStructuralFixtures()
  updateSpatialStatus()
}

function finishFixtureDrag(event: PointerEvent): void {
  const selected = activeFixtureDrag
    ? spatialModel.structuralFixtures.find((item) => item.fixtureId === activeFixtureDrag?.fixtureId)
    : null
  if (editorCanvas.hasPointerCapture(event.pointerId)) {
    editorCanvas.releasePointerCapture(event.pointerId)
  }
  activeFixtureDrag = null
  viewportElement.classList.remove('is-dragging-fixture')
  if (selected) {
    geometryStatusElement.textContent = `Moved ${selected.label ?? selected.category} on ${selected.wallId}.`
  }
  updatePlanHint()
  updateSpatialStatus()
  emitSceneState('roomforge.fixture.updated')
}

function cancelFixtureDrag(event: PointerEvent): void {
  if (editorCanvas.hasPointerCapture(event.pointerId)) {
    editorCanvas.releasePointerCapture(event.pointerId)
  }
  activeFixtureDrag = null
  viewportElement.classList.remove('is-dragging-fixture')
  updatePlanHint()
}

function snappedFurniturePosition(
  item: Pick<FurnitureObject, 'size' | 'rotationDegrees'>,
  position: { x: number; y: number },
): { x: number; y: number } {
  return furnitureMagneticSnapPosition({
    item,
    position,
    bounds: roomBounds(spatialModel),
    snapEnabled: canvasToggleState.snap,
  })
}

function selectFurniture(objectId: unknown): void {
  if (typeof objectId !== 'string') {
    return
  }
  const nextModel = selectFurnitureInModel(spatialModel, objectId)
  if (nextModel === spatialModel) {
    return
  }
  spatialModel = nextModel
  rebuildFurniture()
  updateSpatialStatus()
  emitSceneState('roomforge.selection.changed')
}

function selectRoom(): void {
  spatialModel = {
    ...spatialModel,
    selected: { objectId: spatialModel.room.objectId, objectType: 'room' },
  }
  rebuildFurniture()
  rebuildStructuralFixtures()
  updateSpatialStatus()
  emitSceneState('roomforge.selection.changed')
}

function selectFixture(objectId: unknown): void {
  if (typeof objectId !== 'string') {
    return
  }
  const nextModel = selectFixtureInModel(spatialModel, objectId)
  if (nextModel === spatialModel) {
    return
  }
  spatialModel = nextModel
  rebuildStructuralFixtures()
  updateSpatialStatus()
  emitSceneState('roomforge.selection.changed')
}

function editSelectedFurniture(action: FurnitureEditAction): void {
  const startedAt = performance.now()
  const result = editSelectedFurnitureInModel(spatialModel, action)
  const selected = result.selected
  if (!selected) {
    return
  }
  if (result.blockedByLock) {
    geometryStatusElement.textContent = `${selected.label} is locked. Unlock it before editing.`
    updateSpatialStatus()
    return
  }
  if (!result.changed) {
    return
  }

  spatialModel = result.model
  if (action === 'toggle-lock') {
    geometryStatusElement.textContent = selected.locked
      ? `${selected.label} unlocked.`
      : `${selected.label} locked.`
  } else if (result.deleted) {
    spatialModel = selected.candidateId
      ? releaseCandidatePlacementInModel(spatialModel, selected.candidateId)
      : spatialModel
    geometryStatusElement.textContent = `Deleted ${selected.label}.`
  } else {
    const elapsed = performance.now() - startedAt
    geometryStatusElement.textContent = `Updated ${selected.label} in ${elapsed.toFixed(1)} ms.`
  }
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  updateSpatialStatus()
  emitSceneState('roomforge.scene.updated')
}

function updateSelectedFurnitureTransform(field: TransformField, value: number): void {
  const selected = selectedFurniture()
  if (!selected) {
    updateSelectedFixtureTransform(field, value)
    return
  }
  if (!Number.isFinite(value)) {
    return
  }
  if (selected.locked) {
    geometryStatusElement.textContent = `${selected.label} is locked. Unlock it before editing.`
    updateSpatialStatus()
    return
  }

  const bounds = roomBounds(spatialModel)
  const nextItem = transformFurnitureObject(selected, field, value, bounds)
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    furniture: spatialModel.furniture.map((item) =>
      item.objectId === selected.objectId ? nextItem : item,
    ),
  }
  rebuildFurniture()
  rebuildPlanMeasurementOverlay()
  geometryStatusElement.textContent = `Updated ${selected.label} transform.`
  updateSpatialStatus()
  emitSceneState('roomforge.scene.updated')
}

function updateSelectedFixtureTransform(field: TransformField, value: number): void {
  const selected = selectedFixture()
  if (!selected || !Number.isFinite(value)) {
    return
  }
  if (selected.locked) {
    geometryStatusElement.textContent = `${selected.label ?? selected.category} is locked. Unlock it before editing.`
    updateSpatialStatus()
    return
  }

  const nextItem = transformFixtureObject(selected, field, value)
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    structuralFixtures: spatialModel.structuralFixtures.map((item) =>
      item.fixtureId === selected.fixtureId ? nextItem : item,
    ),
  }
  rebuildStructuralFixtures()
  rebuildPlanMeasurementOverlay()
  geometryStatusElement.textContent = `Updated ${selected.label ?? selected.category} size.`
  updateSpatialStatus()
  emitSceneState('roomforge.fixture.updated')
}

function transformFurnitureObject(
  item: FurnitureObject,
  field: TransformField,
  value: number,
  bounds: ReturnType<typeof roomBounds>,
): FurnitureObject {
  if (field === 'position-x') {
    const position = snappedFurniturePosition(item, { ...item.position, x: value })
    return {
      ...item,
      position,
    }
  }
  if (field === 'position-y') {
    const position = snappedFurniturePosition(item, { ...item.position, y: value })
    return {
      ...item,
      position,
    }
  }
  if (field === 'rotation') {
    return { ...item, rotationDegrees: Math.round(clampNumber(value, 0, 345)) }
  }
  if (field === 'width') {
    return {
      ...item,
      size: {
        ...item.size,
        widthMeters: Number(clampNumber(value, 0.2, Math.max(bounds.widthMeters, 0.2)).toFixed(2)),
      },
    }
  }
  if (field === 'depth') {
    return {
      ...item,
      size: {
        ...item.size,
        depthMeters: Number(clampNumber(value, 0.2, Math.max(bounds.depthMeters, 0.2)).toFixed(2)),
      },
    }
  }
  return {
    ...item,
    size: {
      ...item.size,
      heightMeters: Number(clampNumber(value, 0.2, Math.max(spatialModel.room.heightMeters, 0.2)).toFixed(2)),
    },
  }
}

function transformFixtureObject(
  item: StructuralFixtureObject,
  field: TransformField,
  value: number,
): StructuralFixtureObject {
  const prior = structuralFixtureSizePriorForCategory(item.category)
  const size = item.size ?? prior.size
  const position = item.position ?? { x: size.x / 2, y: Math.max(size.y / 2, 0.5), z: 0 }
  const bounds = roomBounds(spatialModel)
  const wallLength = item.wallId === 'right-wall' || item.wallId === 'left-wall'
    ? bounds.depthMeters
    : bounds.widthMeters
  const nextSize = { ...size }

  if (field === 'width') {
    nextSize.x = Number(clampNumber(value, 0.2, Math.max(wallLength, 0.2)).toFixed(2))
  } else if (field === 'depth') {
    nextSize.z = Number(clampNumber(value, 0.05, 0.5).toFixed(2))
  } else if (field === 'height') {
    nextSize.y = Number(clampNumber(value, 0.2, Math.max(spatialModel.room.heightMeters, 0.2)).toFixed(2))
  } else {
    return item
  }

  const nextItem = {
    ...item,
    size: nextSize,
    position: {
      ...position,
      x: clampFixtureOffsetForWall(position.x, { ...item, size: nextSize }, spatialModel),
      y: Number(Math.max(position.y, nextSize.y / 2).toFixed(2)),
    },
  }
  return nextItem
}

function editSelectedFixture(action: FixtureEditAction): void {
  const result = editSelectedFixtureInModel(spatialModel, action)
  const selected = result.selected
  if (!selected || !result.changed) {
    return
  }
  spatialModel = result.model
  if (result.deleted && selected.candidateId) {
    spatialModel = releaseCandidatePlacementInModel(spatialModel, selected.candidateId)
  }
  rebuildStructuralFixtures()
  geometryStatusElement.textContent = result.deleted
    ? `Deleted ${selected.label ?? selected.category}.`
    : `Updated ${selected.label ?? selected.category}.`
  updateSpatialStatus()
  emitSceneState('roomforge.fixture.updated')
}

function confirmSelectedObject(confirmedByUid?: string): void {
  const result = confirmSelectedObjectInModel({ model: spatialModel, confirmedByUid })
  if (!result.changed) {
    return
  }
  spatialModel = result.model
  updateSpatialStatus()
  emitSceneState('roomforge.confirmation.confirmed')
}

function confirmAllPlacedObjects(confirmedByUid?: string): void {
  const result = confirmAllPlacedObjectsInModel({ model: spatialModel, confirmedByUid })
  if (!result.changed) {
    return
  }
  spatialModel = result.model
  updateSpatialStatus()
  emitSceneState('roomforge.confirmation.confirmed')
}

function selectedFurniture(): FurnitureObject | null {
  return selectedFurnitureFromModel(spatialModel)
}

function selectedFixture(): StructuralFixtureObject | null {
  return selectedFixtureFromModel(spatialModel)
}

function localizedFurnitureLabel(item: FurnitureObject): string {
  return item.label
}

function localizedFixtureLabel(item: StructuralFixtureObject): string {
  return item.label ?? item.category
}

function applyCameraAction(action: CameraAction): void {
  if (spatialModel.viewMode !== '3d') {
    walkthroughController.disable()
    camera.fov = 42
    camera.near = 0.1
    camera.updateProjectionMatrix()
    spatialModel = { ...spatialModel, viewMode: '3d' }
    applyLayerVisibility()
    updateSpatialStatus()
  }
  queueCameraSnapshot(cameraSnapshotFor(action), cameraLabelFor(action), true)
}

function cameraSnapshotFor(action: CameraAction): CameraSnapshot {
  return cameraSnapshotForRoom({
    action,
    bounds: roomBounds(spatialModel),
    roomHeightMeters: spatialModel.room.heightMeters,
    fovDegrees: camera.fov,
    labels: {
      reset: 'Reset camera preset',
      fit: 'Fit-to-room camera preset',
      top: 'Top camera preset',
      front: 'Front camera preset',
      corner: 'Corner camera preset',
      eye: 'Eye-level camera preset',
    },
  })
}

function queueCameraSnapshot(snapshot: CameraSnapshot, status: string, animate: boolean): void {
  const reducedMotion = reducedMotionMedia.matches
  cameraStatusElement.textContent = reducedMotion
    ? `${status}; ${'reduced motion'}`
    : `${status}; ${'camera moving'}`
  if (!shouldAnimateCamera({ reducedMotion, animate })) {
    applyCameraSnapshot(snapshot)
    emitCameraChanged()
    return
  }
  cameraTransition = {
    from: currentCameraSnapshot('Current camera'),
    to: snapshot,
    startedAt: performance.now(),
    durationMs: 180,
  }
}

function updateCameraTransition(): void {
  if (!cameraTransition) {
    return
  }
  const elapsed = performance.now() - cameraTransition.startedAt
  const progress = Math.min(elapsed / cameraTransition.durationMs, 1)
  const eased = 1 - (1 - progress) ** 3
  camera.position.lerpVectors(cameraTransition.from.position, cameraTransition.to.position, eased)
  camera.up.lerpVectors(cameraTransition.from.up, cameraTransition.to.up, eased).normalize()
  cameraTarget.lerpVectors(cameraTransition.from.target, cameraTransition.to.target, eased)
  camera.lookAt(cameraTarget)
  camera.updateProjectionMatrix()
  if (progress >= 1) {
    const label = cameraTransition.to.label
    cameraTransition = null
    cameraStatusElement.textContent = label
    emitCameraChanged()
  }
}

function applyCameraSnapshot(snapshot: CameraSnapshot): void {
  camera.position.copy(snapshot.position)
  camera.up.copy(snapshot.up)
  cameraTarget.copy(snapshot.target)
  camera.lookAt(cameraTarget)
  camera.updateProjectionMatrix()
  cameraStatusElement.textContent = snapshot.label
}

function currentCameraSnapshot(label: string): CameraSnapshot {
  return {
    position: camera.position.clone(),
    target: cameraTarget.clone(),
    up: camera.up.clone(),
    label,
  }
}

function orbitCamera(deltaX: number, deltaY: number): void {
  const offset = camera.position.clone().sub(cameraTarget)
  const spherical = new THREE.Spherical().setFromVector3(offset)
  spherical.theta -= deltaX * 0.006
  spherical.phi = THREE.MathUtils.clamp(spherical.phi - deltaY * 0.006, 0.18, Math.PI - 0.18)
  camera.position.copy(new THREE.Vector3().setFromSpherical(spherical).add(cameraTarget))
  camera.up.set(0, 1, 0)
  camera.lookAt(cameraTarget)
  camera.updateProjectionMatrix()
}

function panCamera(deltaX: number, deltaY: number): void {
  const distance = Math.max(camera.position.distanceTo(cameraTarget), 1)
  const amount = distance * 0.0015
  const forward = new THREE.Vector3()
  camera.getWorldDirection(forward)
  const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize()
  const up = camera.up.clone().normalize()
  const offset = right.multiplyScalar(-deltaX * amount).add(up.multiplyScalar(deltaY * amount))
  camera.position.add(offset)
  cameraTarget.add(offset)
  camera.lookAt(cameraTarget)
  camera.updateProjectionMatrix()
}

function zoomCamera(deltaY: number): void {
  const offset = camera.position.clone().sub(cameraTarget)
  const scale = THREE.MathUtils.clamp(1 + deltaY * 0.001, 0.72, 1.32)
  const nextDistance = THREE.MathUtils.clamp(offset.length() * scale, 0.8, 30)
  camera.position.copy(cameraTarget.clone().add(offset.normalize().multiplyScalar(nextDistance)))
  camera.lookAt(cameraTarget)
  camera.updateProjectionMatrix()
}

function zoomCanvas(action: 'in' | 'out'): void {
  zoomCamera(action === 'in' ? -260 : 260)
  cameraStatusElement.textContent =
    action === 'in'
      ? 'Zoomed canvas in'
      : 'Zoomed canvas out'
  emitCameraChanged()
}

function emitCameraChanged(): void {
  postToParent({
    type: 'roomforge.camera.changed',
    version: BRIDGE_VERSION,
    payload: {
      cameraPose: cameraPosePayload(),
      reducedMotion: reducedMotionMedia.matches,
    },
  })
}

function cameraPosePayload(): Record<string, unknown> {
  return {
    position: vectorPayload(camera.position),
    target: vectorPayload(cameraTarget),
    up: vectorPayload(camera.up),
  }
}

function vectorPayload(vector: THREE.Vector3): Record<string, number> {
  return {
    x: Number(vector.x.toFixed(3)),
    y: Number(vector.y.toFixed(3)),
    z: Number(vector.z.toFixed(3)),
  }
}

function cameraLabelFor(action: CameraAction): string {
  if (action === 'fit') {
    return 'Fit-to-room'
  }
  const labels: Record<CameraAction, string> = {
    reset: 'Reset view',
    fit: 'Fit-to-room',
    top: 'Top view',
    front: 'Front view',
    corner: 'Corner view',
    eye: 'Eye-level view',
  }
  return labels[action]
}

function metricPointToScene(x: number, y: number, height = 0): THREE.Vector3 {
  const bounds = roomBounds(spatialModel)
  return new THREE.Vector3(x - bounds.centerX, height, y - bounds.centerY)
}

function fixtureScenePosition(fixture: StructuralFixtureObject, height: number): THREE.Vector3 {
  const bounds = roomBounds(spatialModel)
  const size = fixture.size ?? { x: 0.8, y: 1, z: 0.1 }
  const position = fixture.position ?? { x: bounds.centerX, y: size.y / 2, z: 0 }
  const wallPoint = fixtureWallMetricPoint(fixture.wallId, position.x, bounds)
  const y = spatialModel.viewMode === '2d' ? 0.11 : Math.max(position.y - height / 2, 0.02)
  return metricPointToScene(wallPoint.x, wallPoint.y, y)
}

function fixtureWallMetricPoint(
  wallId: string,
  offset: number,
  bounds: { widthMeters: number; depthMeters: number },
): { x: number; y: number } {
  if (wallId === 'right-wall') {
    return { x: bounds.widthMeters, y: clampNumber(offset, 0, bounds.depthMeters) }
  }
  if (wallId === 'back-wall') {
    return { x: clampNumber(bounds.widthMeters - offset, 0, bounds.widthMeters), y: bounds.depthMeters }
  }
  if (wallId === 'left-wall') {
    return { x: 0, y: clampNumber(bounds.depthMeters - offset, 0, bounds.depthMeters) }
  }
  return { x: clampNumber(offset, 0, bounds.widthMeters), y: 0 }
}

function fixtureOffsetFromMetricPoint(wallId: string, point: { x: number; y: number }): number {
  const bounds = roomBounds(spatialModel)
  if (wallId === 'right-wall') {
    return point.y
  }
  if (wallId === 'back-wall') {
    return bounds.widthMeters - point.x
  }
  if (wallId === 'left-wall') {
    return bounds.depthMeters - point.y
  }
  return point.x
}

function fixtureWallRotation(wallId: string): number {
  if (wallId === 'right-wall' || wallId === 'left-wall') {
    return Math.PI / 2
  }
  return 0
}

function scenePointToMetric(point: THREE.Vector3): { x: number; y: number } {
  const bounds = roomBounds(spatialModel)
  return {
    x: Number((point.x + bounds.centerX).toFixed(3)),
    y: Number((point.z + bounds.centerY).toFixed(3)),
  }
}

function requestCandidateExtraction(): void {
  if (!sourceImageForExtraction?.dataUrl) {
    const payload = noSourceImagePayload()
    applyCandidateExtraction(payload)
    postToParent({
      type: 'roomforge.opencv.candidatesExtracted',
      version: BRIDGE_VERSION,
      requestId: `opencv-candidate-extract-${Date.now()}`,
      payload,
    })
    postCandidateQualityWarning()
    return
  }

  const activeWorker = ensureOpenCvWorker()
  if (!runtimeReady) {
    opencvStatusElement.textContent = 'Loading OpenCV.js runtime'
    return
  }

  activeWorker.postMessage({
    type: 'roomforge.opencv.extractCandidates',
    version: BRIDGE_VERSION,
    requestId: `opencv-candidate-extract-${Date.now()}`,
    payload: {
      sourceImage: sourceImageForExtraction ?? {},
    },
  } satisfies BridgeMessage)
  opencvStatusElement.textContent = 'Extracting OpenCV candidates'
}

function noSourceImagePayload(): Record<string, unknown> {
  return {
    sourceImageId: sourceImageForExtraction?.sourceImageId,
    coordinateSpace: 'image_pixels',
    confidence: 0,
    qualityStatus: 'failed',
    reasonCode: 'no_source_image',
    reasonMessage: 'Source image bytes are only available in the current browser session.',
    algorithm: 'opencv-js-canny-hough-v1',
    candidateGeometry: {
      image: {
        widthPx: sourceImageForExtraction?.widthPx,
        heightPx: sourceImageForExtraction?.heightPx,
      },
      candidateEdges: [],
      candidateLines: [],
      candidateCorners: [],
      boundaryHints: [],
      candidateSets: [],
      overlayStyle: {
        candidate: 'dashed-low-opacity-purple',
        confirmed: 'solid-blue-with-handles',
      },
    },
  }
}

function applyCandidateExtraction(payload: Record<string, unknown>): void {
  const geometry = recordFromUnknown(payload.candidateGeometry)
  latestCandidateGeometry = geometry
  latestCandidateQualityStatus = stringFromUnknown(payload.qualityStatus) ?? 'review_required'
  latestCandidateReasonCode = stringFromUnknown(payload.reasonCode) ?? null
  latestCandidateReasonMessage = stringFromUnknown(payload.reasonMessage) ?? null

  const confidence = numberFromUnknown(payload.confidence, 0)
  const boundaryPoints = candidateBoundaryPoints(geometry)
  candidateCountElement.textContent =
    boundaryPoints.length >= 3 ? '1 set' : '0 sets'
  candidateConfidenceElement.textContent = confidence.toFixed(2)

  if (boundaryPoints.length >= 3) {
    updateCandidateLineFromImagePoints(boundaryPoints, geometry)
    geometryStatusElement.textContent =
      latestCandidateQualityStatus === 'success'
        ? 'OpenCV candidate outline extracted.'
        : 'OpenCV candidate outline needs review.'
  } else {
    geometryStatusElement.textContent = 'OpenCV could not form a candidate outline.'
  }

  opencvStatusElement.textContent =
    latestCandidateQualityStatus === 'failed'
      ? 'Candidate extraction failed'
      : latestCandidateQualityStatus === 'success'
        ? 'Candidate extraction complete'
        : 'Candidate extraction needs review'
}

function postCandidateQualityWarning(): void {
  if (latestCandidateQualityStatus === 'success') {
    return
  }
  postToParent({
    type: 'roomforge.reconstruction.qualityWarning',
    version: BRIDGE_VERSION,
    payload: {
      status: latestCandidateQualityStatus,
      label:
        latestCandidateQualityStatus === 'failed'
          ? 'Failed'
          : 'Needs review',
      reasonCode: latestCandidateReasonCode,
      reasonMessage:
        latestCandidateReasonMessage ??
        'Candidate geometry should be reviewed before save or export.',
      recoveryActions: ['manual_outline', 'corner_correction', 'reupload'],
    },
  })
}

function candidateGeometry(): Record<string, unknown> {
  if (latestCandidateGeometry !== null) {
    return latestCandidateGeometry
  }
  const widthPx = sourceImageForExtraction?.widthPx ?? 1600
  const heightPx = sourceImageForExtraction?.heightPx ?? 1200
  return {
    image: {
      widthPx,
      heightPx,
    },
    candidateSets: [
      {
        id: 'candidate-1',
        kind: 'room_boundary',
        coordinateSpace: 'image_pixels',
        points: [
          { x: widthPx * 0.075, y: heightPx * 0.2 },
          { x: widthPx * 0.8875, y: heightPx * 0.183 },
          { x: widthPx * 0.925, y: heightPx * 0.817 },
          { x: widthPx * 0.1125, y: heightPx * 0.85 },
        ],
      },
    ],
    overlayStyle: {
      candidate: 'dashed-low-opacity-purple',
      confirmed: 'solid-blue-with-handles',
    },
  }
}

function sourceImageFromPayload(payload: Record<string, unknown>): SourceImageForExtraction | null {
  const direct = recordFromUnknown(payload.sourceImage)
  const scene = recordFromUnknown(payload.scene)
  const fromScene = recordFromUnknown(scene.sourceImage)
  const sourceImage = Object.keys(direct).length > 0 ? direct : fromScene
  const dataUrl = stringFromUnknown(sourceImage.dataUrl)
  const sourceImageId = stringFromUnknown(sourceImage.sourceImageId)
  const widthPx = positiveNumberFromUnknown(sourceImage.widthPx)
  const heightPx = positiveNumberFromUnknown(sourceImage.heightPx)
  const contentType = stringFromUnknown(sourceImage.contentType)
  if (!dataUrl && !sourceImageId && !widthPx && !heightPx && !contentType) {
    return null
  }
  return {
    dataUrl,
    sourceImageId,
    widthPx,
    heightPx,
    contentType,
  }
}

function sceneUnderstandingPayloadFromBridgePayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  const direct = recordFromUnknown(payload.sceneUnderstandingResult)
  const scene = recordFromUnknown(payload.scene)
  const fromScene = recordFromUnknown(scene.sceneUnderstandingResult)
  const result = Object.keys(direct).length > 0 ? direct : fromScene
  const hasResult =
    Object.keys(result).length > 0 &&
    (
      listFromUnknown(result.candidateObjects).length > 0 ||
      listFromUnknown(result.placedObjects).length > 0 ||
      listFromUnknown(result.confirmedObjects).length > 0 ||
      listFromUnknown(result.structuralFixtures).length > 0
    )

  return hasResult ? result : null
}

function openCvCandidatePayloadFromBridgePayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  const direct = recordFromUnknown(payload.opencvResult)
  const scene = recordFromUnknown(payload.scene)
  const fromScene = recordFromUnknown(scene.opencvResult)
  const result = Object.keys(direct).length > 0 ? direct : fromScene
  const geometry = recordFromUnknown(result.candidateGeometry)
  if (Object.keys(result).length === 0 || Object.keys(geometry).length === 0) {
    return null
  }

  return {
    sourceImageId: stringFromUnknown(result.sourceImageId),
    coordinateSpace: 'image_pixels',
    confidence: numberFromUnknown(result.confidence, 0),
    qualityStatus: stringFromUnknown(result.qualityStatus) ?? 'review_required',
    reasonCode: stringFromUnknown(result.reasonCode),
    reasonMessage: stringFromUnknown(result.reasonMessage),
    algorithm: stringFromUnknown(result.algorithm) ?? 'opencv-js-canny-hough-v1',
    openCvVersion: stringFromUnknown(result.openCvVersion),
    candidateGeometry: geometry,
  }
}

function updateCandidateLineFromImagePoints(
  imagePoints: Array<{ x: number; y: number }>,
  geometry: Record<string, unknown>,
): void {
  const image = candidateImageMetadata(geometry)
  const nextPoints = imagePoints.map((point) =>
    imagePointToScene(point, image.widthPx, image.heightPx),
  )
  if (nextPoints.length < 3) {
    return
  }
  const firstPoint = nextPoints[0]
  const lastPoint = nextPoints[nextPoints.length - 1]
  candidatePoints =
    firstPoint.distanceTo(lastPoint) < 0.001 ? nextPoints : [...nextPoints, firstPoint.clone()]
  candidateLine.geometry.dispose()
  candidateLine.geometry = new THREE.BufferGeometry().setFromPoints(candidatePoints)
  candidateLine.computeLineDistances()
}

function candidateBoundaryPoints(geometry: Record<string, unknown>): Array<{ x: number; y: number }> {
  const candidateSets = listFromUnknown(geometry.candidateSets)
  const firstSet = recordFromUnknown(candidateSets[0])
  const candidateSetPoints = pointsFromUnknown(firstSet.points)
  if (candidateSetPoints.length >= 3) {
    return candidateSetPoints
  }

  const boundaryHints = listFromUnknown(geometry.boundaryHints)
  const firstBoundary = recordFromUnknown(boundaryHints[0])
  const boundaryPoints = pointsFromUnknown(firstBoundary.points)
  if (boundaryPoints.length >= 3) {
    return boundaryPoints
  }

  return pointsFromUnknown(geometry.candidateCorners)
}

function candidateImageMetadata(geometry: Record<string, unknown>): {
  widthPx: number
  heightPx: number
} {
  const image = recordFromUnknown(geometry.image)
  return {
    widthPx: positiveNumberFromUnknown(image.widthPx) ?? sourceImageForExtraction?.widthPx ?? 1600,
    heightPx: positiveNumberFromUnknown(image.heightPx) ?? sourceImageForExtraction?.heightPx ?? 1200,
  }
}

function imagePointToScene(point: { x: number; y: number }, widthPx: number, heightPx: number): THREE.Vector3 {
  const bounds = roomBounds(spatialModel)
  const metricX = clampNumber(point.x / Math.max(widthPx, 1), 0, 1) * bounds.widthMeters
  const metricY = clampNumber(point.y / Math.max(heightPx, 1), 0, 1) * bounds.depthMeters
  return metricPointToScene(metricX, metricY, 0.06)
}

function scenePointToImage(point: THREE.Vector3): { x: number; y: number } {
  const geometry = candidateGeometry()
  const image = candidateImageMetadata(geometry)
  const bounds = roomBounds(spatialModel)
  const metricPoint = scenePointToMetric(point)
  return {
    x: Math.round(clampNumber(metricPoint.x / Math.max(bounds.widthMeters, 0.001), 0, 1) * image.widthPx),
    y: Math.round(clampNumber(metricPoint.y / Math.max(bounds.depthMeters, 0.001), 0, 1) * image.heightPx),
  }
}

function recordFromUnknown(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function listFromUnknown(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function pointsFromUnknown(value: unknown): Array<{ x: number; y: number }> {
  return listFromUnknown(value)
    .map(recordFromUnknown)
    .map((point) => {
      const x = numberFromUnknown(point.x, Number.NaN)
      const y = numberFromUnknown(point.y, Number.NaN)
      return { x, y }
    })
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
}

function stringFromUnknown(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function numberFromUnknown(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function positiveNumberFromUnknown(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function updateConfirmedGeometry(message: string, emit = true): void {
  scaleNeedsRecalculation = true
  spatialModel = {
    ...spatialModel,
    hasUnsavedChanges: true,
    room: {
      ...spatialModel.room,
      floorPlan: {
        ...spatialModel.room.floorPlan,
        metricGeometry: {
          coordinateSpace: 'meters',
          points: confirmedPoints.map(scenePointToMetric),
        },
      },
    },
  }
  spatialModel = recalculateCandidatePlacements(spatialModel)

  syncConfirmedGeometryMeshes()
  rebuildWalls()
  geometryStatusElement.textContent = message
  updateSpatialStatus()
  if (emit) {
    postToParent({
      type: 'roomforge.geometry.confirmedChanged',
      version: BRIDGE_VERSION,
      payload: confirmedGeometryPayload(),
    })
  }
}

function confirmedGeometryPayload(): Record<string, unknown> {
  return {
    coordinateSpace: 'image_pixels',
    geometryKind: 'room_boundary',
    points: confirmedPoints.map(scenePointToImage),
  }
}

function inspectorSummary(model: SpatialModel): string {
  const bounds = roomBounds(model)
  if (model.selected?.objectType === 'furniture') {
    const item = model.furniture.find((candidate) => candidate.objectId === model.selected?.objectId)
    if (item) {
      return selectedFurnitureSummary(model)
    }
  }
  if (model.selected?.objectType === 'fixture') {
    const fixture = selectedFixtureFromModel(model)
    if (fixture) {
      const review = fixture.confidenceScore !== undefined && fixture.confidenceScore < 0.7
        ? '; Needs review'
        : ''
      return `${selectedFixtureSummary(model)}${review}`
    }
  }
  const selected = model.selected?.objectId ?? 'none'
  return `${selected}; ${bounds.widthMeters.toFixed(2)} m x ${bounds.depthMeters.toFixed(
      2,
    )} m x ${model.room.heightMeters.toFixed(2)} m`
}

function isFurnitureCategory(value: string | undefined): value is FurnitureCategory {
  return (
    value === 'bed' ||
    value === 'desk' ||
    value === 'chair' ||
    value === 'wardrobe' ||
    value === 'dresser' ||
    value === 'nightstand' ||
    value === 'sofa' ||
    value === 'table' ||
    value === 'shelf' ||
    value === 'cabinet' ||
    value === 'human' ||
    value === 'custom'
  )
}

function isCreatableFixtureCategory(value: string | undefined): value is 'window' | 'door' {
  return value === 'window' || value === 'door'
}

function isTransformField(value: string | undefined): value is TransformField {
  return (
    value === 'position-x' ||
    value === 'position-y' ||
    value === 'rotation' ||
    value === 'width' ||
    value === 'depth' ||
    value === 'height'
  )
}

function isLoadSource(value: string | undefined): value is LoadSource {
  return value === 'latest' || value === 'draft' || value === 'export'
}

function updatePlanHint(): void {
  if (spatialModel.viewMode !== '2d' || splitViewActive) {
    planHintElement.textContent = 'Switch to 2D for top-down drag placement.'
    return
  }
  if (activeEditorTool === 'furniture') {
    planHintElement.textContent = 'Drag a furniture candidate from the left panel onto the room.'
    return
  }
  if (activeEditorTool === 'measure') {
    planHintElement.textContent = measurementStartPoint
      ? 'Click a second room or object boundary to complete the measurement.'
      : 'Click a room or furniture boundary, then click another boundary.'
    return
  }
  const selected = selectedFurniture()
  if (selected) {
    planHintElement.textContent = canDirectManipulateFurniture()
        ? `Selected ${selected.label}: drag the object to move it, or drag the rotation handle above it.`
        : `Selected ${selected.label}: switch to 2D select mode to drag or rotate it.`
    return
  }
  planHintElement.textContent = '2D top plan: open the furniture catalog, then click and drag a placed object.'
}

function measurementSummary(model: SpatialModel): string {
  const selected = selectedFurniture()
  return measurementSummaryForModel({
    model,
    selected,
    selectedLabel: selected ? localizedFurnitureLabel(selected) : undefined,
    roomLabel: 'Room',
  }).replace('room', 'room')
}

function placementWarning(model: SpatialModel): string | null {
  return placementWarningForModel({
    model,
    labelFor: localizedFurnitureLabel,
  })
}

function isFurnitureEditAction(value: string | undefined): value is FurnitureEditAction {
  return (
    value === 'move-up' ||
    value === 'move-down' ||
    value === 'move-left' ||
    value === 'move-right' ||
    value === 'rotate-left' ||
    value === 'rotate-right' ||
    value === 'flip-horizontal' ||
    value === 'flip-vertical' ||
    value === 'narrower' ||
    value === 'wider' ||
    value === 'shallower' ||
    value === 'deeper' ||
    value === 'toggle-lock' ||
    value === 'delete'
  )
}

function isFixtureEditAction(value: string | undefined): value is FixtureEditAction {
  return (
    value === 'wall-previous' ||
    value === 'wall-next' ||
    value === 'offset-decrease' ||
    value === 'offset-increase' ||
    value === 'narrower' ||
    value === 'wider' ||
    value === 'shorter' ||
    value === 'taller' ||
    value === 'category-next' ||
    value === 'delete'
  )
}

function setPointerFromEvent(event: MouseEvent | PointerEvent | DragEvent): void {
  const rect = editorCanvas.getBoundingClientRect()
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  pointer.y = -(((event.clientY - rect.top) / rect.height) * 2 - 1)
}


  return {
    dispatch: handleBridgeCommand,
    unmount: () => {
      mounted = false
      for (const cleanup of cleanupCallbacks.splice(0)) {
        cleanup()
      }
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame)
        animationFrame = null
      }
      worker?.terminate()
      sceneUnderstandingWorker?.terminate()
      walkthroughController.dispose()
      void splatManager.dispose()
      renderer.dispose()
      scene.traverse((object: THREE.Object3D) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose()
          const meshMaterial = object.material
          if (Array.isArray(meshMaterial)) {
            meshMaterial.forEach((item) => item.dispose())
          } else {
            meshMaterial.dispose()
          }
        }
      })
      app.replaceChildren()
    },
  }
}

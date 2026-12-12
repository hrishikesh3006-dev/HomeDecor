import {
  Armchair,
  ArrowLeft,
  Ban,
  Box,
  Camera,
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  ExternalLink,
  Grid3X3,
  Layers,
  ListChecks,
  LoaderCircle,
  Lock,
  Maximize2,
  MousePointer2,
  Move,
  PackagePlus,
  PanelRight,
  RefreshCw,
  RotateCcw,
  Ruler,
  ScanLine,
  ShieldCheck,
  SlidersHorizontal,
  Split,
  Square,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'

import {
  type ReconstructionMode,
  type SplatScenePayload,
} from '../../../../packages/spatialContracts.ts'
import { Brand } from '../../components/shell/Brand'
import { ThemeToggle } from '../../components/shell/ThemeToggle'
import { StatePanel } from '../../components/ui/StatePanel'
import { StatusPill } from '../../components/ui/StatusPill'
import { demoProjectId, routes } from '../../lib/routes'
import { useAuth } from '../auth/AuthProvider'
import { pipelineSteps } from '../projects/projectData'
import { useProject, useProjectRoomDimensions } from '../projects/projectRepository'
import { loadProjectSplatScene } from '../reconstruction/gpuWorkerClient'
import {
  EDITOR_BRIDGE_VERSION,
  createEditorInitializeMessage,
  editorFrameSrc,
  type EditorBridgeMessage,
} from './editorBridge'
import {
  persistEditorBridgeEvent,
  type EditorEventPersistenceResult,
} from './editorEventPersistence'
import { EditorRuntimeSurface, type EditorRuntimeDispatch } from './EditorRuntimeSurface'
import {
  candidateReviewCategoryOptions,
  candidateReviewStateFromPayload,
  type CandidateReviewItem,
  type CandidateReviewState,
} from './editorCandidateReview'
import {
  confirmationHandoffStateFromPayload,
  type ConfirmationHandoffItem,
  type ConfirmationHandoffState,
  type ConfirmedObjectItem,
} from './editorConfirmationHandoff'
import {
  maxValueForField,
  placedObjectStateFromPayload,
  placedObjectTransformFields,
  transformValueForItem,
  type PlacedObjectItem,
  type PlacedObjectState,
  type PlacedObjectTransformField,
} from './editorPlacedObjects'
import {
  structuralFixtureStateFromPayload,
  type StructuralFixtureCandidateItem,
  type StructuralFixtureItem,
  type StructuralFixtureState,
} from './editorStructuralFixtures'
import { useLatestOpenCvResultPayload } from './editorOpenCvResults'
import { useLatestSceneUnderstandingResultPayload } from './editorSceneUnderstandingResults'
import { useEditorSourceImagePayload } from './editorSourceImages'

type BridgeState = 'loading' | 'ready' | 'initializing' | 'initialized' | 'error'

type BridgeEventRecord = {
  id: string
  type: string
  receivedAt: string
}

type CvSummary = {
  opencvQuality: string
  sceneQuality: string
  candidateCount: number
  fixtureCount: number
  coverageLabel: string
}

type ViewModeControl = '2d' | '3d' | 'split' | 'walkthrough'

type EditorTool = 'select' | 'move' | 'furniture' | 'measure'

type CandidateLayerKey = 'furniture' | 'fixtures' | 'boundaries' | 'lowConfidence'

type CanvasToggleKey = 'grid' | 'snap'

type LayerState = Record<CandidateLayerKey, boolean>

type CanvasToggleState = Record<CanvasToggleKey, boolean>

type RuntimeSceneSummary = {
  viewMode: ViewModeControl
  selectedLabel: string
  selectedType: string
  furnitureCount: number
  candidateCount: number
  fixtureCount: number
  saveLabel: string
}

const initialCvSummary: CvSummary = {
  opencvQuality: 'Pending',
  sceneQuality: 'Pending',
  candidateCount: 0,
  fixtureCount: 0,
  coverageLabel: 'Waiting for source images',
}

const initialLayerState: LayerState = {
  furniture: true,
  fixtures: true,
  boundaries: true,
  lowConfidence: true,
}

const initialCanvasToggleState: CanvasToggleState = {
  grid: true,
  snap: true,
}

const initialRuntimeSummary: RuntimeSceneSummary = {
  viewMode: '2d',
  selectedLabel: 'Room shell',
  selectedType: 'room',
  furnitureCount: 0,
  candidateCount: 0,
  fixtureCount: 0,
  saveLabel: 'Saved',
}

const initialCandidateReviewState: CandidateReviewState = {
  items: [],
  counts: {
    candidates: 0,
    needsReview: 0,
    placed: 0,
    rejected: 0,
    confirmed: 0,
  },
}

const initialPlacedObjectState: PlacedObjectState = {
  items: [],
  selectedItem: null,
  counts: {
    total: 0,
    cvCandidates: 0,
    catalog: 0,
    locked: 0,
    outsideRoom: 0,
  },
  roomBounds: {
    widthMeters: 4.2,
    depthMeters: 3.6,
  },
}

const initialStructuralFixtureState: StructuralFixtureState = {
  candidates: [],
  fixtures: [],
  selectedFixture: null,
  counts: {
    candidates: 0,
    needsReview: 0,
    placed: 0,
    rejected: 0,
    selected: 0,
  },
}

const initialConfirmationHandoffState: ConfirmationHandoffState = {
  placedItems: [],
  confirmedItems: [],
  selectedItem: null,
  counts: {
    placed: 0,
    confirmed: 0,
    unconfirmed: 0,
    selectedConfirmed: 0,
  },
  canConfirmSelected: false,
  canConfirmAll: false,
}

const toolControls: Array<{ key: EditorTool; label: string; icon: typeof MousePointer2 }> = [
  { key: 'select', label: 'Select', icon: MousePointer2 },
  { key: 'move', label: 'Move', icon: Move },
  { key: 'furniture', label: 'Furniture', icon: Armchair },
  { key: 'measure', label: 'Measure', icon: Ruler },
]

const cameraControls = [
  { action: 'fit', label: 'Fit to room', icon: Maximize2 },
  { action: 'top', label: 'Top', icon: Square },
  { action: 'corner', label: 'Corner', icon: Box },
  { action: 'eye', label: 'Eye level', icon: Camera },
] as const

const layerControls: Array<{ key: CandidateLayerKey; label: string; icon: typeof Layers }> = [
  { key: 'furniture', label: 'Furniture', icon: Armchair },
  { key: 'fixtures', label: 'Fixtures', icon: PackagePlus },
  { key: 'boundaries', label: 'Boundaries', icon: ScanLine },
  { key: 'lowConfidence', label: 'Review candidates', icon: Eye },
]

const furnitureQuickAdds = [
  { category: 'bed', label: 'Bed' },
  { category: 'chair', label: 'Chair' },
  { category: 'wardrobe', label: 'Wardrobe' },
  { category: 'sofa', label: 'Sofa' },
  { category: 'table', label: 'Table' },
  { category: 'shelf', label: 'Shelf' },
  { category: 'custom', label: 'Custom' },
] as const

export function EditorPage() {
  const projectId = useParams().projectId ?? demoProjectId
  const location = useLocation()
  const navigate = useNavigate()
  const auth = useAuth()
  const { project, status, error } = useProject(projectId)
  const runtimeDispatchRef = useRef<EditorRuntimeDispatch | null>(null)
  const lastInitializeKeyRef = useRef<string | null>(null)
  const commandCounterRef = useRef(0)
  const eventCounterRef = useRef(0)
  const [bridgeState, setBridgeState] = useState<BridgeState>('loading')
  const [runtimeReady, setRuntimeReady] = useState(false)
  const [runtimeKey, setRuntimeKey] = useState(0)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  const [initializeMessage, setInitializeMessage] = useState<EditorBridgeMessage | null>(null)
  const [events, setEvents] = useState<BridgeEventRecord[]>([])
  const [viewMode, setViewMode] = useState<ViewModeControl>('2d')
  const [reconstructionMode, setReconstructionMode] = useState<ReconstructionMode>('box_cad')
  const [splatSceneState, setSplatSceneState] = useState<{ status: 'loading' | 'ready'; scene: SplatScenePayload | null }>({
    status: 'loading',
    scene: null,
  })
  const [activeTool, setActiveTool] = useState<EditorTool>('select')
  const [layerState, setLayerState] = useState<LayerState>(initialLayerState)
  const [canvasToggleState, setCanvasToggleState] = useState<CanvasToggleState>(initialCanvasToggleState)
  const [runtimeSummary, setRuntimeSummary] = useState<RuntimeSceneSummary>(initialRuntimeSummary)
  const [candidateReviewState, setCandidateReviewState] = useState<CandidateReviewState>(initialCandidateReviewState)
  const [placedObjectState, setPlacedObjectState] = useState<PlacedObjectState>(initialPlacedObjectState)
  const [structuralFixtureState, setStructuralFixtureState] = useState<StructuralFixtureState>(initialStructuralFixtureState)
  const [confirmationHandoffState, setConfirmationHandoffState] = useState<ConfirmationHandoffState>(initialConfirmationHandoffState)
  const [persistenceState, setPersistenceState] = useState<EditorEventPersistenceResult>({
    status: 'ignored',
    label: 'Waiting for CV events',
  })
  const [cvSummary, setCvSummary] = useState<CvSummary>(initialCvSummary)
  const sourceImageState = useEditorSourceImagePayload(project)
  const openCvResultState = useLatestOpenCvResultPayload(project)
  const sceneUnderstandingResultState = useLatestSceneUnderstandingResultPayload(project)
  const roomDimensionsState = useProjectRoomDimensions(project?.id)

  useEffect(() => {
    if (!project) {
      setSplatSceneState({ status: 'ready', scene: null })
      return
    }
    let active = true
    setSplatSceneState({ status: 'loading', scene: null })
    void loadProjectSplatScene(project.id, auth.isConfigured).then((loaded) => {
      if (!active) return
      setSplatSceneState({ status: 'ready', scene: loaded })
      if (loaded) {
        setReconstructionMode(loaded.reconstructionMode)
        if (loaded.reconstructionMode === 'splat_immersive') {
          setViewMode('walkthrough')
        }
      }
    })
    return () => {
      active = false
    }
  }, [auth.isConfigured, project])

  const standaloneEditorSrc = useMemo(() => editorFrameSrc(projectId), [projectId])

  const sendRuntimeCommand = useCallback((type: string, payload: Record<string, unknown> = {}) => {
    const dispatch = runtimeDispatchRef.current
    if (!dispatch) {
      return false
    }

    commandCounterRef.current += 1
    dispatch({
      type,
      version: EDITOR_BRIDGE_VERSION,
      requestId: `react-editor-command-${projectId}-${commandCounterRef.current}-${Date.now()}`,
      payload,
    })
    return true
  }, [projectId])

  const handleRuntimeMessage = useCallback((message: EditorBridgeMessage) => {
    const eventSequence = eventCounterRef.current + 1
    eventCounterRef.current = eventSequence
    setEvents((current) => [
      {
        id: `${message.type}-${message.requestId ?? 'event'}-${eventSequence}`,
        type: message.type,
        receivedAt: new Date().toLocaleTimeString(),
      },
      ...current,
    ].slice(0, 6))

    if (
      message.type === 'roomforge.scene.initialized' ||
      message.type === 'roomforge.scene.initialize.response'
    ) {
      setBridgeState('initialized')
    }

    if (message.type.endsWith('Failed')) {
      setBridgeState('error')
    }

    const nextCvSummary = cvSummaryFromMessage(message)
    if (nextCvSummary) {
      setCvSummary((current) => ({ ...current, ...nextCvSummary }))
    }

    const nextRuntimeSummary = runtimeSummaryFromPayload(message.payload)
    if (nextRuntimeSummary) {
      setRuntimeSummary(nextRuntimeSummary)
      setViewMode(nextRuntimeSummary.viewMode)
    }

    const nextLayerState = layerStateFromPayload(message.payload)
    if (nextLayerState) {
      setLayerState(nextLayerState)
    }

    const nextCanvasToggleState = canvasToggleStateFromPayload(message.payload)
    if (nextCanvasToggleState) {
      setCanvasToggleState(nextCanvasToggleState)
    }

    const nextCandidateReviewState = candidateReviewStateFromPayload(message.payload)
    if (nextCandidateReviewState) {
      setCandidateReviewState(nextCandidateReviewState)
    }

    const nextPlacedObjectState = placedObjectStateFromPayload(message.payload)
    if (nextPlacedObjectState) {
      setPlacedObjectState(nextPlacedObjectState)
    }

    const nextStructuralFixtureState = structuralFixtureStateFromPayload(message.payload)
    if (nextStructuralFixtureState) {
      setStructuralFixtureState(nextStructuralFixtureState)
    }

    const nextConfirmationHandoffState = confirmationHandoffStateFromPayload(message.payload)
    if (nextConfirmationHandoffState) {
      setConfirmationHandoffState(nextConfirmationHandoffState)
    }

    if (!project) {
      return
    }

    persistEditorBridgeEvent({
      message,
      project,
      ownerUid: auth.status === 'signed-in' ? auth.user.uid : undefined,
      source: sourceImageState.bridgePayload,
    })
      .then((result) => {
        if (result.status !== 'ignored') {
          setPersistenceState(result)
        }
      })
      .catch((error) => {
        setPersistenceState({
          status: 'skipped',
          label: error instanceof Error ? error.message : String(error),
        })
      })
  }, [auth, project, sourceImageState.bridgePayload])

  const handleRuntimeReady = useCallback((dispatch: EditorRuntimeDispatch) => {
    runtimeDispatchRef.current = dispatch
    setRuntimeReady(true)
    setRuntimeError(null)
    setBridgeState('ready')
  }, [])

  const handleRuntimeError = useCallback((error: Error) => {
    runtimeDispatchRef.current = null
    setRuntimeReady(false)
    setRuntimeError(error.message)
    setBridgeState('error')
  }, [])

  const resetRuntime = useCallback(() => {
    setBridgeState('loading')
    setRuntimeReady(false)
    setRuntimeError(null)
    setInitializeMessage(null)
    runtimeDispatchRef.current = null
    lastInitializeKeyRef.current = null
    eventCounterRef.current = 0
    setRuntimeKey((key) => key + 1)
    setEvents([])
    setCvSummary(initialCvSummary)
    setViewMode('2d')
    setActiveTool('select')
    setLayerState(initialLayerState)
    setCanvasToggleState(initialCanvasToggleState)
    setRuntimeSummary(initialRuntimeSummary)
    setCandidateReviewState(initialCandidateReviewState)
    setPlacedObjectState(initialPlacedObjectState)
    setStructuralFixtureState(initialStructuralFixtureState)
    setConfirmationHandoffState(initialConfirmationHandoffState)
  }, [])

  const restartSourceReconstruction = useCallback(() => {
    if (!project) {
      return
    }
    const confirmed = window.confirm(
      'Reconstructing from source images may reset the current editor runtime state. Continue to the source images screen with all 8 saved source image slots filled?',
    )
    if (!confirmed) {
      return
    }
    navigate(`${routes.source(project.id)}?reconstruct=1`)
  }, [navigate, project])

  useEffect(() => {
    if (!project || !runtimeReady || !runtimeDispatchRef.current) {
      return
    }

    if (sourceImageState.status === 'loading') {
      return
    }
    if (openCvResultState.status === 'loading') {
      return
    }
    if (sceneUnderstandingResultState.status === 'loading') {
      return
    }
    if (roomDimensionsState.status === 'loading') {
      return
    }
    if (splatSceneState.status === 'loading') {
      return
    }

    const initializeKey = [
      runtimeKey,
      project.id,
      sourceImageState.status,
      sourceImageState.sourceImageId ?? 'no-source-image',
      openCvResultState.status,
      openCvResultState.resultId ?? 'no-opencv-result',
      sceneUnderstandingResultState.status,
      sceneUnderstandingResultState.resultId ?? 'no-scene-understanding-result',
      roomDimensionsState.status,
      roomDimensionsState.dimensions.widthM,
      roomDimensionsState.dimensions.depthM,
      roomDimensionsState.dimensions.heightM,
      splatSceneState.scene?.splatAssetUrl ?? 'no-splat',
    ].join(':')
    if (lastInitializeKeyRef.current === initializeKey) {
      return
    }
    lastInitializeKeyRef.current = initializeKey

    const message = createEditorInitializeMessage({
      project,
      requestId: `react-editor-init-${project.id}-${Date.now()}`,
      route: `${location.pathname}${location.search}`,
      source: sourceImageState.bridgePayload,
      opencvResult: openCvResultState.bridgePayload,
      sceneUnderstandingResult: sceneUnderstandingResultState.bridgePayload,
      roomDimensions: roomDimensionsState.dimensions,
      ...(splatSceneState.scene
        ? {
            splatAssetUrl: splatSceneState.scene.splatAssetUrl,
            shellSplatAssetUrl: splatSceneState.scene.shellSplatAssetUrl,
            reconstructionMode: splatSceneState.scene.reconstructionMode,
            splatCalibrationTransform: splatSceneState.scene.splatCalibrationTransform,
            segmentedObjects: splatSceneState.scene.segmentedObjects,
          }
        : {}),
    })

    setBridgeState('initializing')
    setInitializeMessage(withDevCandidateReviewFixture(message, location.search))
  }, [
    location.pathname,
    location.search,
    openCvResultState,
    project,
    roomDimensionsState,
    runtimeKey,
    runtimeReady,
    sceneUnderstandingResultState,
    sourceImageState,
    splatSceneState,
  ])

  useEffect(() => {
    if (openCvResultState.status !== 'ready') {
      return
    }
    setCvSummary((current) => ({
      ...current,
      opencvQuality: qualityLabel(openCvResultState.bridgePayload?.qualityStatus),
    }))
  }, [openCvResultState])

  useEffect(() => {
    if (sceneUnderstandingResultState.status !== 'ready') {
      return
    }
    setCvSummary((current) => ({
      ...current,
      sceneQuality: qualityLabel(sceneUnderstandingResultState.bridgePayload?.qualityStatus),
      candidateCount: sceneUnderstandingResultState.bridgePayload?.candidateObjects.length ?? current.candidateCount,
      fixtureCount: sceneUnderstandingResultState.bridgePayload?.structuralFixtures.length ?? current.fixtureCount,
    }))
  }, [sceneUnderstandingResultState])

  if (!project && status === 'loading') {
    return (
      <StatePanel
        eyebrow="Editor"
        title="Loading editor state"
        body="Verifying project ownership and saved editor state."
      />
    )
  }

  if (!project) {
    return (
      <StatePanel
        eyebrow="Editor"
        title="Project not found"
        body={error ?? 'The requested project does not exist or your account does not have access.'}
        action={<Link className="rf-btn rf-btn--primary" to={routes.projects}>Back to projects</Link>}
      />
    )
  }

  const bridgeLabel = bridgeStateLabel(bridgeState)
  const bridgeTone = bridgeStateTone(bridgeState)

  return (
    <main className="editor-page editor-host-page" data-project-id={project.id}>
      <header className="editor-topbar">
        <Brand />
        <nav className="top-crumb editor-crumb" aria-label="Editor breadcrumb">
          <Link to={routes.projects}>Projects</Link>
          <span>/</span>
          <Link to={routes.project(project.id)}>{project.name}</Link>
        </nav>
        <div className="editor-pipeline" aria-label="Project pipeline steps">
          {pipelineSteps.map((step) => (
            <span
              className={`editor-pipeline-step ${step.key === 'editor' ? 'is-active' : 'is-done'}`}
              key={step.key}
            >
              <span>{step.key === 'editor' ? <span className="dot" /> : <ShieldCheck size={12} />}</span>
              {step.label}
            </span>
          ))}
        </div>
        <div className="editor-top-actions">
          <StatusPill label={bridgeLabel} tone={bridgeTone} />
          <ThemeToggle />
          <button className="rf-btn" type="button" onClick={restartSourceReconstruction}>
            <RotateCcw size={16} />
            Reconstruct source images
          </button>
          <Link className="rf-btn" to={routes.project(project.id)}>
            <ArrowLeft size={16} />
            Project
          </Link>
        </div>
      </header>

      <section className="editor-workbench editor-workbench--runtime" aria-label="RoomForge CV editor host">
        <aside className="editor-rail editor-rail--runtime" aria-label="Editor tools">
          {toolControls.map((control) => {
            const Icon = control.icon
            const isActive = activeTool === control.key
            return (
              <button
                aria-label={control.label}
                aria-pressed={isActive}
                className={`editor-tool${isActive ? ' is-active' : ''}`}
                key={control.key}
                title={control.label}
                type="button"
                onClick={() => {
                  setActiveTool(control.key)
                  if (control.key === 'select') {
                    sendRuntimeCommand('roomforge.selection.clear')
                  }
                }}
              >
                <Icon size={18} />
              </button>
            )
          })}
          <span className="editor-rail-rule" />
          <button
            aria-label="Reload runtime"
            className="editor-tool"
            title="Reload runtime"
            type="button"
            onClick={resetRuntime}
          >
            <RefreshCw size={18} />
          </button>
          <a
            aria-label="standalone editor"
            className="editor-tool editor-tool-link"
            href={standaloneEditorSrc}
            rel="noreferrer"
            target="_blank"
            title="standalone editor"
          >
            <ExternalLink size={18} />
          </a>
        </aside>

        <section className="editor-canvas-shell editor-runtime-canvas-shell" aria-label="Editor canvas">
          <div className="editor-toolbar editor-runtime-toolbar">
            <div className="view-segment" aria-label="View mode">
              {(['2d', '3d', 'split', 'walkthrough'] as const).map((mode) => (
                <button
                  className={viewMode === mode ? 'is-active' : ''}
                  disabled={!runtimeReady}
                  key={mode}
                  type="button"
                  onClick={() => {
                    setViewMode(mode)
                    sendRuntimeCommand('roomforge.view.setMode', { viewMode: mode })
                  }}
                >
                  {mode === 'split' ? <Split size={14} /> : null}
                  {mode === 'walkthrough' ? 'WALK' : mode.toUpperCase()}
                </button>
              ))}
            </div>

            <div className="toolbar-rule" />

            <div className="view-segment" aria-label="Reconstruction mode">
              {([
                { id: 'box_cad', label: 'CAD' },
                { id: 'splat_immersive', label: '3DGS' },
                { id: 'hybrid_overlay', label: 'HYBRID' },
              ] as const).map((item) => (
                <button
                  className={reconstructionMode === item.id ? 'is-active' : ''}
                  disabled={!runtimeReady}
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setReconstructionMode(item.id)
                    sendRuntimeCommand('roomforge.splat.setMode', { reconstructionMode: item.id })
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="toolbar-rule" />

            <div className="editor-toolbar-group" aria-label="Camera presets">
              {cameraControls.map((control) => {
                const Icon = control.icon
                return (
                  <button
                    aria-label={control.label}
                    className="editor-icon-button"
                    disabled={!runtimeReady}
                    key={control.action}
                    title={control.label}
                    type="button"
                    onClick={() => {
                      setViewMode('3d')
                      sendRuntimeCommand('roomforge.camera.applyAction', { action: control.action })
                    }}
                  >
                    <Icon size={16} />
                  </button>
                )
              })}
            </div>

            <div className="toolbar-rule" />

            <div className="editor-toolbar-group" aria-label="Canvas options">
              {(['grid', 'snap'] as const).map((key) => (
                <button
                  aria-label={key === 'grid' ? 'Grid' : 'Snap'}
                  aria-pressed={canvasToggleState[key]}
                  className={`editor-icon-button${canvasToggleState[key] ? ' is-active' : ''}`}
                  disabled={!runtimeReady}
                  key={key}
                  title={key === 'grid' ? 'Grid' : 'Snap'}
                  type="button"
                  onClick={() => {
                    const enabled = !canvasToggleState[key]
                    setCanvasToggleState((current) => ({ ...current, [key]: enabled }))
                    sendRuntimeCommand('roomforge.canvas.toggle', { key, enabled })
                  }}
                >
                  {key === 'grid' ? <Grid3X3 size={16} /> : <ScanLine size={16} />}
                </button>
              ))}
            </div>

            <div className="toolbar-rule" />

            <div className="editor-toolbar-group editor-layer-toggle-group" aria-label="Layers">
              {layerControls.map((control) => {
                const Icon = control.icon
                const visible = layerState[control.key]
                return (
                  <button
                    aria-label={control.label}
                    aria-pressed={visible}
                    className={`editor-layer-toggle${visible ? ' is-active' : ''}`}
                    disabled={!runtimeReady}
                    key={control.key}
                    title={control.label}
                    type="button"
                    onClick={() => {
                      const nextVisible = !visible
                      setLayerState((current) => ({ ...current, [control.key]: nextVisible }))
                      sendRuntimeCommand('roomforge.layer.toggle', {
                        layer: control.key,
                        visible: nextVisible,
                      })
                    }}
                  >
                    <Icon size={15} />
                    {visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                )
              })}
            </div>

            <div className="editor-toolbar-spacer" />
            <StatusPill label={bridgeLabel} tone={bridgeTone} />
          </div>

          <div className="editor-host-frame-wrap editor-host-frame-wrap--direct">
            {(bridgeState === 'loading' || bridgeState === 'initializing') && (
              <div className="editor-host-loading" role="status">
                <LoaderCircle size={18} />
                {bridgeState === 'initializing' ? 'Initializing editor runtime' : 'Loading editor runtime'}
              </div>
            )}
            {runtimeError && (
              <div className="editor-host-runtime-error" role="status">
                {runtimeError}
              </div>
            )}
            <EditorRuntimeSurface
              initializeMessage={initializeMessage}
              mountKey={runtimeKey}
              onError={handleRuntimeError}
              onMessage={handleRuntimeMessage}
              onReady={handleRuntimeReady}
            />
          </div>
        </section>

        <aside className="editor-inspector-panel editor-runtime-inspector" aria-label="Editor bridge status">
          <header>
            <PanelRight size={17} />
            <h2>Inspector</h2>
          </header>

          <div className="editor-runtime-inspector-body">
            <nav className="editor-inspector-tabs" aria-label="Inspector panels" role="tablist">
              <button
                aria-controls="editor-inspector-tab-selection"
                aria-selected="true"
                className="is-active"
                id="editor-inspector-tab-control-selection"
                role="tab"
                type="button"
              >
                <MousePointer2 size={15} />
                <span>Selection</span>
              </button>
            </nav>

            <div
              aria-labelledby="editor-inspector-tab-control-selection"
              className="editor-inspector-tab-panel"
              id="editor-inspector-tab-selection"
              role="tabpanel"
            >
              <section>
                <div className="editor-host-section-title">
                  <MousePointer2 size={18} />
                  <h2>Selected item</h2>
                </div>
                <dl className="editor-host-status-list">
                  <div>
                    <dt>Selected</dt>
                    <dd>{runtimeSummary.selectedLabel}</dd>
                  </div>
                  <div>
                    <dt>Type</dt>
                    <dd>{runtimeSummary.selectedType}</dd>
                  </div>
                  <div>
                    <dt>View</dt>
                    <dd>{runtimeSummary.viewMode.toUpperCase()}</dd>
                  </div>
                  <div>
                    <dt>Save state</dt>
                    <dd>{runtimeSummary.saveLabel}</dd>
                  </div>
                </dl>
              </section>

              <section>
                <div className="editor-host-section-title">
                  <Armchair size={18} />
                  <h2>Add furniture</h2>
                </div>
                <div className="editor-inspector-actions">
                  {furnitureQuickAdds.map((item) => (
                    <button
                      className="rf-btn"
                      disabled={!runtimeReady}
                      key={item.category}
                      type="button"
                      onClick={() => {
                        setActiveTool('furniture')
                        sendRuntimeCommand('roomforge.furniture.add', { category: item.category })
                      }}
                    >
                      <Armchair size={15} />
                      {item.label}
                    </button>
                  ))}
                </div>
              </section>

              <section>
                <div className="editor-host-section-title">
                  <SlidersHorizontal size={18} />
                  <h2>Size and rotation</h2>
                </div>
                <SelectedPlacedObjectControls
                  disabled={!runtimeReady}
                  roomBounds={placedObjectState.roomBounds}
                  selected={placedObjectState.selectedItem}
                  onEditAction={(action) =>
                    sendRuntimeCommand('roomforge.furniture.editSelected', { action })}
                  onTransformChange={(field, value) =>
                    sendRuntimeCommand('roomforge.furniture.updateTransform', { field, value })}
                />
              </section>

              <section>
                <div className="editor-host-section-title">
                  <ListChecks size={18} />
                  <h2>Placed furniture</h2>
                </div>
                {placedObjectState.items.length === 0 ? (
                  <p className="editor-host-empty">No placed furniture yet. Add a preset above.</p>
                ) : (
                  <div className="placed-object-list" role="list" aria-label="Placed furniture list">
                    {placedObjectState.items.map((item) => (
                      <PlacedObjectCard
                        disabled={!runtimeReady}
                        item={item}
                        key={item.objectId}
                        onSelect={(objectId) =>
                          sendRuntimeCommand('roomforge.furniture.select', { objectId })}
                      />
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </aside>
      </section>
    </main>
  )
}

function PlacedObjectEditor({
  disabled,
  state,
  onEditAction,
  onSelect,
  onTransformChange,
}: {
  disabled: boolean
  state: PlacedObjectState
  onEditAction: (action: string) => void
  onSelect: (objectId: string) => void
  onTransformChange: (field: PlacedObjectTransformField, value: number) => void
}) {
  const selected = state.selectedItem

  return (
    <section className="placed-object-editor" aria-labelledby="react-placed-object-title">
      <div className="editor-host-section-title">
        <SlidersHorizontal size={18} />
        <h2 id="react-placed-object-title">Editable draft objects</h2>
      </div>

      <div className="placed-object-counts" aria-label="Placed object counts" aria-live="polite">
        <span><strong>{state.counts.total}</strong> placed</span>
        <span><strong>{state.counts.cvCandidates}</strong> CV</span>
        <span><strong>{state.counts.locked}</strong> locked</span>
        <span><strong>{state.counts.outsideRoom}</strong> outside</span>
      </div>

      {state.items.length === 0 ? (
        <p className="editor-host-empty">No auto-placed objects yet. Run conversion or add a preset.</p>
      ) : (
        <div className="placed-object-list" role="list" aria-label="React placed object list">
          {state.items.map((item) => (
            <PlacedObjectCard
              disabled={disabled}
              item={item}
              key={item.objectId}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}

      <SelectedPlacedObjectControls
        disabled={disabled}
        roomBounds={state.roomBounds}
        selected={selected}
        onEditAction={onEditAction}
        onTransformChange={onTransformChange}
      />
    </section>
  )
}

function PlacedObjectCard({
  disabled,
  item,
  onSelect,
}: {
  disabled: boolean
  item: PlacedObjectItem
  onSelect: (objectId: string) => void
}) {
  return (
    <article role="listitem">
      <button
        aria-label={`Select ${item.label}`}
        aria-pressed={item.selected}
        className={`placed-object-card${item.selected ? ' is-selected' : ''}${item.outsideRoom ? ' is-warning' : ''}`}
        data-object-id={item.objectId}
        disabled={disabled}
        type="button"
        onClick={() => onSelect(item.objectId)}
      >
        <span>
          <strong>{item.label}</strong>
          <small>{item.category} · {item.sourceLabel}</small>
        </span>
        <span className="placed-object-card-meta">
          <span className={`state-pill ${item.locked ? 'warning' : 'confirmed'}`}>
            {item.locked ? 'Locked' : 'Editable'}
          </span>
          {item.outsideRoom ? <span className="state-pill warning">Outside</span> : null}
        </span>
      </button>
    </article>
  )
}

function SelectedPlacedObjectControls({
  disabled,
  roomBounds,
  selected,
  onEditAction,
  onTransformChange,
}: {
  disabled: boolean
  roomBounds: PlacedObjectState['roomBounds']
  selected: PlacedObjectItem | null
  onEditAction: (action: string) => void
  onTransformChange: (field: PlacedObjectTransformField, value: number) => void
}) {
  const [pendingSize, setPendingSize] = useState({ width: '', depth: '' })

  useEffect(() => {
    setPendingSize({
      width: selected ? formatInputNumber(selected.widthMeters) : '',
      depth: selected ? formatInputNumber(selected.depthMeters) : '',
    })
  }, [selected?.objectId, selected?.widthMeters, selected?.depthMeters])

  if (!selected) {
    return (
      <div className="placed-object-selection-empty">
        <MousePointer2 size={16} />
        <span>Select an object to edit its metric transform.</span>
      </div>
    )
  }

  const transformDisabled = disabled || !selected.canEdit
  const sizeFields = placedObjectTransformFields.filter((config) =>
    config.field === 'width' || config.field === 'depth' || config.field === 'height')
  const placementFields = placedObjectTransformFields.filter((config) =>
    config.field === 'position-x' || config.field === 'position-y' || config.field === 'rotation')
  const commitPendingSize = (field: 'width' | 'depth') => {
    const nextValue = Number.parseFloat(pendingSize[field])
    if (Number.isFinite(nextValue)) {
      onTransformChange(field, nextValue)
    }
  }
  const resetPendingSize = (field: 'width' | 'depth') => {
    setPendingSize((current) => ({
      ...current,
      [field]: field === 'width' ? formatInputNumber(selected.widthMeters) : formatInputNumber(selected.depthMeters),
    }))
  }

  return (
    <div className="placed-object-transform-panel" data-selected-object-id={selected.objectId}>
      <div className="placed-object-transform-header">
        <div>
          <strong>{selected.label}</strong>
          <span>{selected.coordinateSpace} · {selected.sourceLabel}</span>
        </div>
        <span className={`state-pill ${selected.locked ? 'warning' : 'selected'}`}>
          {selected.locked ? 'Locked' : 'Selected'}
        </span>
      </div>

      <dl className="placed-object-summary-grid" aria-label="Selected placed object summary">
        <div>
          <dt>Position</dt>
          <dd>{formatMeters(selected.positionX)}, {formatMeters(selected.positionY)}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{formatMeters(selected.widthMeters)} x {formatMeters(selected.depthMeters)}</dd>
        </div>
        <div>
          <dt>Height</dt>
          <dd>{formatMeters(selected.heightMeters)}</dd>
        </div>
        <div>
          <dt>Rotation</dt>
          <dd>{selected.rotationDegrees.toFixed(0)} deg</dd>
        </div>
      </dl>

      <div className="placed-object-transform-section">
        <h3>Size</h3>
        <div className="placed-object-transform-grid" aria-label="Selected placed object size">
          {sizeFields.map((config) => {
            const value = transformValueForItem(selected, config.field)
            const max = maxValueForField(config.field, roomBounds) || config.maxFallback
            const enterCommitField = isEnterCommitSizeField(config.field) ? config.field : null
            return (
              <label key={config.field}>
                <span>{config.label}</span>
                <input
                  aria-label={`${selected.label} ${config.label}`}
                  data-selected-size-field={config.field}
                  disabled={transformDisabled}
                  inputMode="decimal"
                  max={max}
                  min={config.min}
                  step={config.step}
                  type="number"
                  value={enterCommitField ? pendingSize[enterCommitField] : formatInputNumber(value)}
                  onBlur={() => {
                    if (enterCommitField) {
                      resetPendingSize(enterCommitField)
                    }
                  }}
                  onChange={(event) => {
                    if (enterCommitField) {
                      const nextDraftValue = event.currentTarget.value
                      setPendingSize((current) => ({
                        ...current,
                        [enterCommitField]: nextDraftValue,
                      }))
                      return
                    }
                    const nextValue = event.currentTarget.valueAsNumber
                    if (Number.isFinite(nextValue)) {
                      onTransformChange(config.field, nextValue)
                    }
                  }}
                  onKeyDown={(event) => {
                    if (enterCommitField && event.key === 'Enter') {
                      commitPendingSize(enterCommitField)
                      event.preventDefault()
                    }
                  }}
                />
                <small>{config.unit}</small>
              </label>
            )
          })}
        </div>
      </div>

      <div className="placed-object-transform-section">
        <h3>Position / Rotation</h3>
        <div className="placed-object-transform-grid" aria-label="Selected placed object position and rotation">
          {placementFields.map((config) => {
          const value = transformValueForItem(selected, config.field)
          const max = maxValueForField(config.field, roomBounds) || config.maxFallback
          return (
            <label key={config.field}>
              <span>{config.label}</span>
              <input
                aria-label={`${selected.label} ${config.label}`}
                disabled={transformDisabled}
                inputMode="decimal"
                max={max}
                min={config.min}
                step={config.step}
                type="number"
                value={formatInputNumber(value)}
                onChange={(event) => {
                  const nextValue = event.currentTarget.valueAsNumber
                  if (Number.isFinite(nextValue)) {
                    onTransformChange(config.field, nextValue)
                  }
                }}
              />
              <small>{config.unit}</small>
            </label>
          )
          })}
        </div>
      </div>

      <div className="placed-object-actions">
        <button
          className="rf-btn"
          disabled={disabled}
          type="button"
          onClick={() => onEditAction('toggle-lock')}
        >
          <Lock size={15} />
          {selected.locked ? 'Unlock' : 'Lock'}
        </button>
        <button
          className="rf-btn"
          disabled={disabled}
          type="button"
          onClick={() => onEditAction('rotate-right')}
        >
          <RotateCcw size={15} />
          Rotate
        </button>
        <button
          className="danger-button"
          disabled={disabled || !selected.canDelete}
          type="button"
          onClick={() => onEditAction('delete')}
        >
          <Trash2 size={15} />
          Delete
        </button>
      </div>
    </div>
  )
}

function formatMeters(value: number): string {
  return `${value.toFixed(2)} m`
}

function isEnterCommitSizeField(field: PlacedObjectTransformField): field is 'width' | 'depth' {
  return field === 'width' || field === 'depth'
}

function formatInputNumber(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : '0'
}

function StructuralFixtureReview({
  disabled,
  mode = 'all',
  state,
  onEditAction,
  onPlaceCandidate,
  onRejectCandidate,
  onSelect,
}: {
  disabled: boolean
  mode?: 'all' | 'candidates' | 'placed'
  state: StructuralFixtureState
  onEditAction: (action: string) => void
  onPlaceCandidate: (candidateId: string) => void
  onRejectCandidate: (candidateId: string) => void
  onSelect: (fixtureId: string) => void
}) {
  const showCandidates = mode !== 'placed'
  const showPlaced = mode !== 'candidates'
  const title =
    mode === 'candidates'
      ? 'Door and window candidates'
      : mode === 'placed'
        ? 'Placed doors and windows'
        : 'Editable doors and windows'

  return (
    <section className="structural-fixture-review" aria-labelledby="react-structural-fixture-title">
      <div className="editor-host-section-title">
        <PackagePlus size={18} />
        <h2 id="react-structural-fixture-title">{title}</h2>
      </div>

      <div className="fixture-review-counts" aria-label="Structural fixture counts" aria-live="polite">
        <span><strong>{state.counts.candidates}</strong> candidates</span>
        <span><strong>{state.counts.needsReview}</strong> Needs review</span>
        <span><strong>{state.counts.placed}</strong> placed</span>
        <span><strong>{state.fixtures.length}</strong> fixtures</span>
      </div>

      {showCandidates && (
        state.candidates.length === 0 ? (
          <p className="editor-host-empty">No door or window candidates to place yet.</p>
        ) : (
          <div className="fixture-candidate-list" role="list" aria-label="Structural fixture candidates">
            {state.candidates.map((candidate) => (
              <StructuralFixtureCandidateCard
                candidate={candidate}
                disabled={disabled}
                key={candidate.candidateId}
                onPlaceCandidate={onPlaceCandidate}
                onRejectCandidate={onRejectCandidate}
              />
            ))}
          </div>
        )
      )}

      {showPlaced && (
        <>
          {state.fixtures.length === 0 ? (
            <p className="editor-host-empty">No placed doors or windows yet.</p>
          ) : (
            <div className="fixture-object-list" role="list" aria-label="Placed structural fixtures">
              {state.fixtures.map((fixture) => (
                <StructuralFixtureCard
                  disabled={disabled}
                  fixture={fixture}
                  key={fixture.fixtureId}
                  onSelect={onSelect}
                />
              ))}
            </div>
          )}

          <SelectedStructuralFixtureControls
            disabled={disabled}
            fixture={state.selectedFixture}
            onEditAction={onEditAction}
          />
        </>
      )}
    </section>
  )
}

function StructuralFixtureCandidateCard({
  candidate,
  disabled,
  onPlaceCandidate,
  onRejectCandidate,
}: {
  candidate: StructuralFixtureCandidateItem
  disabled: boolean
  onPlaceCandidate: (candidateId: string) => void
  onRejectCandidate: (candidateId: string) => void
}) {
  return (
    <article
      className={`fixture-candidate-card${candidate.needsReview ? ' is-review-required' : ''}${candidate.isPlaced ? ' is-placed' : ''}`}
      role="listitem"
    >
      <div className="fixture-card-header">
        <div>
          <strong>{candidate.label}</strong>
          <span>{candidate.category} · {candidate.sourceLabel}</span>
        </div>
        <span className={`state-pill ${candidate.isPlaced ? 'confirmed' : candidate.needsReview ? 'candidate' : 'selected'}`}>
          {candidate.reviewLabel}
        </span>
      </div>
      <dl className="fixture-meta-grid">
        <div>
          <dt>Confidence</dt>
          <dd>{candidate.confidenceLabel}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{candidate.sourceLabel}</dd>
        </div>
      </dl>
      <div className="fixture-review-actions">
        <button
          aria-label={`Reject fixture ${candidate.label}`}
          className="rf-btn"
          disabled={disabled || !candidate.canReject}
          type="button"
          onClick={() => onRejectCandidate(candidate.candidateId)}
        >
          <Ban size={15} />
          Reject
        </button>
        <button
          aria-label={`Place fixture ${candidate.label}`}
          className="rf-btn rf-btn--primary"
          disabled={disabled || !candidate.canPlace}
          type="button"
          onClick={() => onPlaceCandidate(candidate.candidateId)}
        >
          <CheckCircle2 size={15} />
          Add to draft
        </button>
      </div>
    </article>
  )
}

function StructuralFixtureCard({
  disabled,
  fixture,
  onSelect,
}: {
  disabled: boolean
  fixture: StructuralFixtureItem
  onSelect: (fixtureId: string) => void
}) {
  return (
    <article role="listitem">
      <button
        aria-label={`Select fixture ${fixture.label}`}
        aria-pressed={fixture.selected}
        className={`fixture-object-card${fixture.selected ? ' is-selected' : ''}`}
        disabled={disabled}
        type="button"
        onClick={() => onSelect(fixture.fixtureId)}
      >
        <span>
          <strong>{fixture.label}</strong>
          <small>{fixture.category} · {fixture.wallId}</small>
        </span>
        <span className="state-pill selected">{fixture.confidenceLabel}</span>
      </button>
    </article>
  )
}

function SelectedStructuralFixtureControls({
  disabled,
  fixture,
  onEditAction,
}: {
  disabled: boolean
  fixture: StructuralFixtureItem | null
  onEditAction: (action: string) => void
}) {
  if (!fixture) {
    return (
      <div className="fixture-selection-empty">
        <PackagePlus size={16} />
        <span>Select a structural fixture to adjust its wall, category, and size.</span>
      </div>
    )
  }

  const editDisabled = disabled || !fixture.canEdit

  return (
    <div className="fixture-edit-panel" data-selected-fixture-id={fixture.fixtureId}>
      <div className="fixture-card-header">
        <div>
          <strong>{fixture.label}</strong>
          <span>{fixture.wallId} · {fixture.sourceLabel}</span>
        </div>
        <span className={`state-pill ${fixture.locked ? 'warning' : 'selected'}`}>
          {fixture.locked ? 'Locked' : 'Selected'}
        </span>
      </div>

      <dl className="fixture-meta-grid">
        <div>
          <dt>Offset</dt>
          <dd>{formatMeters(fixture.offsetMeters)}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{formatMeters(fixture.widthMeters)} x {formatMeters(fixture.heightMeters)}</dd>
        </div>
        <div>
          <dt>Depth</dt>
          <dd>{formatMeters(fixture.depthMeters)}</dd>
        </div>
        <div>
          <dt>Rotation</dt>
          <dd>{fixture.rotationDegrees.toFixed(0)} deg</dd>
        </div>
      </dl>

      <div className="fixture-action-grid" aria-label="Selected structural fixture actions">
        {fixtureEditActionButtons.map((action) => (
          <button
            aria-label={`${action.label} for ${fixture.label}`}
            className={action.action === 'delete' ? 'danger-button' : 'rf-btn'}
            disabled={disabled || (action.action !== 'delete' && editDisabled)}
            key={action.action}
            type="button"
            onClick={() => onEditAction(action.action)}
          >
            {action.icon === 'trash' ? <Trash2 size={15} /> : <PackagePlus size={15} />}
            {action.label}
          </button>
        ))}
      </div>
    </div>
  )
}

const fixtureEditActionButtons = [
  { action: 'wall-previous', label: 'Prev wall', icon: 'fixture' },
  { action: 'wall-next', label: 'Next wall', icon: 'fixture' },
  { action: 'offset-decrease', label: 'Offset -', icon: 'fixture' },
  { action: 'offset-increase', label: 'Offset +', icon: 'fixture' },
  { action: 'narrower', label: 'Narrower', icon: 'fixture' },
  { action: 'wider', label: 'Wider', icon: 'fixture' },
  { action: 'shorter', label: 'Shorter', icon: 'fixture' },
  { action: 'taller', label: 'Taller', icon: 'fixture' },
  { action: 'category-next', label: 'Category', icon: 'fixture' },
  { action: 'delete', label: 'Delete', icon: 'trash' },
] as const

function ConfirmationHandoffPanel({
  disabled,
  state,
  onConfirmAll,
  onConfirmSelected,
}: {
  disabled: boolean
  state: ConfirmationHandoffState
  onConfirmAll: () => void
  onConfirmSelected: () => void
}) {
  return (
    <section className="confirmation-handoff-panel" aria-labelledby="react-confirmation-handoff-title">
      <div className="editor-host-section-title">
        <ShieldCheck size={18} />
        <h2 id="react-confirmation-handoff-title">Confirmation handoff</h2>
      </div>

      <div className="confirmation-counts" aria-label="Confirmation handoff counts" aria-live="polite">
        <span><strong>{state.counts.placed}</strong> placed</span>
        <span><strong>{state.counts.unconfirmed}</strong> unconfirmed</span>
        <span><strong>{state.counts.confirmed}</strong> confirmed</span>
        <span><strong>{state.counts.selectedConfirmed}</strong> selected done</span>
      </div>

      <div className="confirmation-selected-card">
        {state.selectedItem ? (
          <ConfirmationPlacedItem item={state.selectedItem} />
        ) : (
          <div className="confirmation-empty-selection">
            <MousePointer2 size={16} />
            <span>Select a placed object to confirm.</span>
          </div>
        )}
      </div>

      <div className="confirmation-actions">
        <button
          className="rf-btn"
          disabled={disabled || !state.canConfirmSelected}
          type="button"
          onClick={onConfirmSelected}
        >
          <CheckCircle2 size={15} />
          Confirm selected
        </button>
        <button
          className="rf-btn rf-btn--primary"
          disabled={disabled || !state.canConfirmAll}
          type="button"
          onClick={onConfirmAll}
        >
          <ShieldCheck size={15} />
          Confirm all placed
        </button>
      </div>

      {state.placedItems.length === 0 ? (
        <p className="editor-host-empty">No placed objects to confirm.</p>
      ) : (
        <div className="confirmation-placed-list" role="list" aria-label="Placed confirmation states">
          {state.placedItems.map((item) => (
            <article className="confirmation-placed-row" key={item.objectId} role="listitem">
              <ConfirmationPlacedItem item={item} />
            </article>
          ))}
        </div>
      )}

      {state.confirmedItems.length > 0 ? (
        <div className="confirmation-confirmed-list" role="list" aria-label="Confirmed objects">
          {state.confirmedItems.map((item) => (
            <ConfirmedObjectRow item={item} key={item.objectId} />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function ConfirmationPlacedItem({ item }: { item: ConfirmationHandoffItem }) {
  return (
    <div className={`confirmation-item${item.confirmed ? ' is-confirmed' : ''}${item.selected ? ' is-selected' : ''}`}>
      <div>
        <strong>{item.label}</strong>
        <span>{item.objectType} · {item.category} · {item.sourceLabel}</span>
      </div>
      <span className={`state-pill ${item.confirmed ? 'confirmed' : 'candidate'}`}>
        {item.confirmed ? 'Confirmed' : 'Unconfirmed'}
      </span>
    </div>
  )
}

function ConfirmedObjectRow({ item }: { item: ConfirmedObjectItem }) {
  return (
    <article className="confirmed-object-row" role="listitem">
      <div>
        <strong>{item.label}</strong>
        <span>{item.objectType} · {item.category}</span>
      </div>
      <small>{item.confirmedAtLabel}</small>
    </article>
  )
}

function CandidateReviewTray({
  disabled,
  state,
  onCategoryChange,
  onPlace,
  onReject,
}: {
  disabled: boolean
  state: CandidateReviewState
  onCategoryChange: (candidateId: string, category: string) => void
  onPlace: (candidateId: string) => void
  onReject: (candidateId: string) => void
}) {
  return (
    <section className="candidate-review-tray" aria-labelledby="react-candidate-review-title">
      <div className="editor-host-section-title">
        <ListChecks size={18} />
        <h2 id="react-candidate-review-title">CV draft review</h2>
      </div>

      <div className="candidate-review-counts" aria-label="CV candidate counts" aria-live="polite">
        <span><strong>{state.counts.candidates}</strong> candidates</span>
        <span><strong>{state.counts.needsReview}</strong> Needs review</span>
        <span><strong>{state.counts.placed}</strong> placed</span>
        <span><strong>{state.counts.confirmed}</strong> confirmed</span>
      </div>

      {state.items.length === 0 ? (
        <p className="editor-host-empty">No CV candidates linked to the auto-placement draft yet.</p>
      ) : (
        <div className="candidate-review-list" role="list" aria-label="React CV candidate tray">
          {state.items.map((item) => (
            <CandidateReviewCard
              disabled={disabled}
              item={item}
              key={item.candidateId}
              onCategoryChange={onCategoryChange}
              onPlace={onPlace}
              onReject={onReject}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function CandidateReviewCard({
  disabled,
  item,
  onCategoryChange,
  onPlace,
  onReject,
}: {
  disabled: boolean
  item: CandidateReviewItem
  onCategoryChange: (candidateId: string, category: string) => void
  onPlace: (candidateId: string) => void
  onReject: (candidateId: string) => void
}) {
  return (
    <article
      className={`candidate-review-card ${candidateStateClass(item)}`}
      data-candidate-id={item.candidateId}
      role="listitem"
    >
      <div className="candidate-review-card-header">
        <div>
          <strong>{item.label}</strong>
          <span>{item.objectType} · {item.coordinateSpace}</span>
        </div>
        <span className={`state-pill ${candidateStatePillClass(item)}`}>{item.reviewLabel}</span>
      </div>

      <dl className="candidate-review-meta">
        <div>
          <dt>Confidence</dt>
          <dd>{item.confidenceLabel}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{item.sourceLabel}</dd>
        </div>
        <div>
          <dt>Evidence</dt>
          <dd>{item.evidenceLabel}</dd>
        </div>
      </dl>

      <label className="candidate-review-category">
        <span>Category</span>
        <select
          aria-label={`${item.label} category`}
          disabled={disabled || !item.canChangeCategory}
          value={item.category}
          onChange={(event) => onCategoryChange(item.candidateId, event.target.value)}
        >
          {categoryOptionsFor(item.category).map((category) => (
            <option key={category} value={category}>{category}</option>
          ))}
        </select>
      </label>

      <div className="candidate-review-actions">
        <button
          aria-label={`Reject ${item.label}`}
          className="rf-btn"
          disabled={disabled || !item.canReject}
          type="button"
          onClick={() => onReject(item.candidateId)}
        >
          <Ban size={15} />
          Reject
        </button>
        <button
          aria-label={`Place ${item.label}`}
          className="rf-btn rf-btn--primary"
          disabled={disabled || !item.canPlace}
          type="button"
          onClick={() => onPlace(item.candidateId)}
        >
          <CheckCircle2 size={15} />
          Add to draft
        </button>
      </div>
    </article>
  )
}

function categoryOptionsFor(category: string): string[] {
  const options = [...candidateReviewCategoryOptions]
  return options.includes(category as (typeof candidateReviewCategoryOptions)[number])
    ? options
    : [category, ...options]
}

function candidateStateClass(item: CandidateReviewItem): string {
  if (item.isRejected) return 'is-rejected'
  if (item.isPlaced) return 'is-placed'
  if (item.needsReview) return 'is-review-required'
  return 'is-candidate'
}

function candidateStatePillClass(item: CandidateReviewItem): string {
  if (item.isRejected) return 'warning'
  if (item.isPlaced) return 'confirmed'
  if (item.needsReview) return 'candidate'
  return 'selected'
}

function bridgeStateLabel(state: BridgeState) {
  const labels: Record<BridgeState, string> = {
    loading: 'Runtime loading',
    ready: 'Runtime ready',
    initializing: 'Initializing',
    initialized: 'Runtime initialized',
    error: 'Runtime error',
  }
  return labels[state]
}

function bridgeStateTone(state: BridgeState) {
  if (state === 'initialized') return 'success'
  if (state === 'error') return 'danger'
  if (state === 'loading' || state === 'initializing') return 'accent'
  return 'warning'
}

function sourceImageStatusLabel(state: ReturnType<typeof useEditorSourceImagePayload>) {
  if (state.status === 'ready') return `${state.sourceImageId} loaded`
  if (state.status === 'loading') return 'Loading private source image'
  if (state.status === 'error') return state.error ?? 'Source image load failed'
  return 'No source image bytes available'
}

function withDevCandidateReviewFixture(message: EditorBridgeMessage, search: string): EditorBridgeMessage {
  if (!import.meta.env.DEV || !new URLSearchParams(search).has('candidateFixture')) {
    return message
  }

  const scene = recordValue(message.payload.scene)
  return {
    ...message,
    payload: {
      ...message.payload,
      scene: {
        ...scene,
        candidateObjects: [
          {
            candidateId: 'candidate-bed-dev-fixture',
            objectType: 'furniture',
            category: 'bed',
            label: 'Detected bed',
            sourceImageRole: 'front_wall',
            coordinateSpace: 'image_pixels',
            confidenceScore: 0.52,
            reviewState: 'review_required',
            suggestedAssetId: 'bed.double',
            suggestedPosition: { x: 2.1, y: 0, z: 2.2 },
            suggestedSize: { x: 1.9, y: 0.65, z: 1.45 },
            suggestedRotationDegrees: 0,
          },
          {
            candidateId: 'candidate-chair-dev-fixture',
            objectType: 'furniture',
            category: 'chair',
            sourceEvidence: [
              { candidateId: 'candidate-chair-dev-fixture', sourceImageRole: 'overview' },
              { candidateId: 'candidate-chair-dev-fixture', sourceImageRole: 'right_wall' },
            ],
            coordinateSpace: 'image_pixels',
            confidenceScore: 0.91,
            reviewState: 'new',
            suggestedPosition: { x: 3.1, y: 0, z: 1.8 },
          },
          {
            candidateId: 'candidate-window-dev-fixture',
            objectType: 'structural_fixture',
            category: 'window',
            sourceImageRole: 'left_wall',
            coordinateSpace: 'image_pixels',
            confidenceScore: 0.88,
            reviewState: 'new',
          },
        ],
        placedObjects: [],
        confirmedObjects: [],
      },
    },
  }
}

function runtimeSummaryFromPayload(payload: Record<string, unknown>): RuntimeSceneSummary | null {
  if (!('viewMode' in payload) && !('selected' in payload) && !('furniture' in payload)) {
    return null
  }

  const furniture = listValue(payload.furniture)
  const candidates = listValue(payload.candidateObjects)
  const fixtures = listValue(payload.structuralFixtures)
  const selected = recordValue(payload.selected)
  const selectedObjectId = typeof selected.objectId === 'string' ? selected.objectId : undefined
  const selectedType = typeof selected.objectType === 'string' ? selected.objectType : 'room'
  const selectedLabel = selectedLabelFromPayload({
    selectedObjectId,
    selectedType,
    furniture,
    fixtures,
    room: recordValue(payload.room),
  })
  const viewMode = payload.viewMode === '2d'
    ? '2d'
    : payload.viewMode === 'walkthrough'
      ? 'walkthrough'
      : payload.splitViewActive === true
        ? 'split'
        : '3d'

  return {
    viewMode,
    selectedLabel,
    selectedType,
    furnitureCount: furniture.length,
    candidateCount: candidates.length,
    fixtureCount: fixtures.length,
    saveLabel: payload.hasUnsavedChanges === true ? 'Unsaved changes' : 'Saved',
  }
}

function selectedLabelFromPayload({
  selectedObjectId,
  selectedType,
  furniture,
  fixtures,
  room,
}: {
  selectedObjectId?: string
  selectedType: string
  furniture: unknown[]
  fixtures: unknown[]
  room: Record<string, unknown>
}): string {
  if (selectedType === 'furniture' && selectedObjectId) {
    return labelForRecordList(furniture, selectedObjectId) ?? selectedObjectId
  }
  if (selectedType === 'fixture' && selectedObjectId) {
    return labelForRecordList(fixtures, selectedObjectId) ?? selectedObjectId
  }
  return typeof room.label === 'string' ? room.label : 'Room shell'
}

function labelForRecordList(items: unknown[], objectId: string): string | undefined {
  for (const item of items) {
    const record = recordValue(item)
    if (record.objectId === objectId && typeof record.label === 'string') {
      return record.label
    }
  }
  return undefined
}

function layerStateFromPayload(payload: Record<string, unknown>): LayerState | null {
  const layerVisibility = recordValue(payload.layerVisibility)
  if (Object.keys(layerVisibility).length === 0) {
    return null
  }
  return {
    furniture: booleanWithDefault(layerVisibility.furniture, true),
    fixtures: booleanWithDefault(layerVisibility.fixtures, true),
    boundaries: booleanWithDefault(layerVisibility.boundaries, true),
    lowConfidence: booleanWithDefault(layerVisibility.lowConfidence, true),
  }
}

function canvasToggleStateFromPayload(payload: Record<string, unknown>): CanvasToggleState | null {
  const toggleState = recordValue(payload.canvasToggleState)
  if (Object.keys(toggleState).length === 0) {
    return null
  }
  return {
    grid: booleanWithDefault(toggleState.grid, true),
    snap: booleanWithDefault(toggleState.snap, true),
  }
}

function booleanWithDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function cvSummaryFromMessage(message: { type: string; payload: Record<string, unknown> }): Partial<CvSummary> | null {
  if (message.type === 'roomforge.opencv.candidatesExtracted') {
    return {
      opencvQuality: qualityLabel(message.payload.qualityStatus),
    }
  }

  if (message.type === 'roomforge.sceneUnderstanding.candidatesExtracted') {
    const result = recordValue(message.payload.sceneUnderstandingResult)
    const coverage = recordValue(result.coverage)
    return {
      sceneQuality: qualityLabel(result.qualityStatus),
      candidateCount: listValue(result.candidateObjects).length,
      fixtureCount: listValue(result.structuralFixtures).length,
      coverageLabel: coverageLabel(coverage),
    }
  }

  if (message.type === 'roomforge.sceneUnderstanding.candidatesFailed') {
    return {
      sceneQuality: 'Failed',
      candidateCount: 0,
    }
  }

  return null
}

function qualityLabel(value: unknown): string {
  if (value === 'review_required') return 'Needs review'
  if (value === 'success') return 'Success'
  if (value === 'failed') return 'Failed'
  return 'Pending'
}

function coverageLabel(value: Record<string, unknown>): string {
  const canContinue = typeof value.canContinue === 'boolean' ? value.canContinue : undefined
  const roles = listValue(value.requiredRoles).filter((role): role is string => typeof role === 'string')
  const guidance = listValue(value.guidance).filter((item): item is string => typeof item === 'string')
  if (canContinue === undefined && roles.length === 0 && guidance.length === 0) {
    return 'Coverage pending'
  }
  const state = canContinue ? 'complete' : 'Needs review'
  return `${state} · ${guidance[0] ?? `${roles.length} roles checked`}`
}

function recordValue(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function listValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

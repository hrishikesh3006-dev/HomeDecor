import { Camera, Ruler, Save, Plus, RotateCcw, Smartphone, Sparkles, Trash2, Upload, Video } from 'lucide-react'
import {
  collection,
  getFirestore,
  onSnapshot,
  orderBy,
  query,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { ProductShell } from '../../components/shell/ProductShell'
import { StatePanel } from '../../components/ui/StatePanel'
import { StatusPill } from '../../components/ui/StatusPill'
import { roomForgeFirebaseApp } from '../../firebase/config'
import { loadProjectImageUrlWithFallback } from '../../firebase/firestoreBlobStorage'
import { demoProjectId } from '../../lib/routes'
import { routes } from '../../lib/routes'
import { useAuth } from '../auth/AuthProvider'
import { projectHasCompleteSourceCapture, sourceDirections, type SourceDirection } from '../projects/projectData'
import { defaultSplatCalibrationTransform } from '../../../../packages/spatialContracts.ts'
import {
  saveLocalProjectSplatScene,
  startGpu3dgsReconstruction,
  validateWalkthroughVideoFile,
  type WalkthroughVideoCheckResult,
} from '../reconstruction/gpuWorkerClient'
import {
  createProjectReconstructionJob,
  saveProjectRoomDimensions,
  useProject,
  useProjectRoomDimensions,
  type RoomDimensionsInput,
} from '../projects/projectRepository'

type SourceSlot = SourceDirection & {
  previewUrl?: string
  fileName?: string
}

type ExtraImage = {
  id: string
  src: string
  name: string
}

type RemoteSourceImagesState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  images: RemoteSourceImage[]
  error: string | null
}

type RemoteSourceImage = {
  id: string
  sourceImageId: string
  storagePath: string
  previewUrl?: string
  name: string
  role?: string
}

type RoomDimensionDraft = {
  width: string
  depth: string
  height: string
}

const sourceRoleToSlotKey: Partial<Record<string, SourceDirection['key']>> = {
  front_left_corner: 'NW',
  front_wall: 'N',
  front_right_corner: 'NE',
  left_wall: 'W',
  right_wall: 'E',
  back_left_corner: 'SW',
  back_wall: 'S',
  back_right_corner: 'SE',
}

export function SourceImagesPage() {
  const projectId = useParams().projectId ?? demoProjectId
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const auth = useAuth()
  const { project, status, error, source } = useProject(projectId)
  const reconstructionMode = searchParams.get('reconstruct') === '1'
  const roomDimensionsState = useProjectRoomDimensions(project?.id)
  const remoteImages = useProjectSourceImages(projectId)
  const [sourceSlots, setSourceSlots] = useState<SourceSlot[]>([])
  const [extraImages, setExtraImages] = useState<ExtraImage[]>([])
  const [roomDimensionDraft, setRoomDimensionDraft] = useState<RoomDimensionDraft>({
    width: '5.20',
    depth: '6.00',
    height: '2.80',
  })
  const [roomDimensionSaveState, setRoomDimensionSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [roomDimensionError, setRoomDimensionError] = useState<string | null>(null)
  const [pendingSlotKey, setPendingSlotKey] = useState<SourceDirection['key'] | null>(null)
  const [mobileHandoffOpen, setMobileHandoffOpen] = useState(false)
  const [reconstructionQueued, setReconstructionQueued] = useState(false)
  const [reconstructionError, setReconstructionError] = useState<string | null>(null)
  const [walkthroughVideoFile, setWalkthroughVideoFile] = useState<File | null>(null)
  const [walkthroughCheck, setWalkthroughCheck] = useState<WalkthroughVideoCheckResult | null>(null)
  const [walkthroughMockMode, setWalkthroughMockMode] = useState(false)
  const [walkthroughUploading, setWalkthroughUploading] = useState(false)
  const [walkthroughError, setWalkthroughError] = useState<string | null>(null)
  const sourceInputRef = useRef<HTMLInputElement | null>(null)
  const extraInputRef = useRef<HTMLInputElement | null>(null)
  const walkthroughVideoInputRef = useRef<HTMLInputElement | null>(null)
  const splatFileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!project) {
      setSourceSlots([])
      setExtraImages([])
      return
    }

    if (source === 'firebase') {
      const syncedImages = buildSourceDisplayState(remoteImages.images)
      const sourceCaptureComplete = projectHasCompleteSourceCapture(project) || remoteImages.images.length >= 8
      setSourceSlots(
        reconstructionMode && sourceCaptureComplete
          ? ensureCompleteSourceSlots(syncedImages.sourceSlots)
          : syncedImages.sourceSlots,
      )
      setExtraImages(syncedImages.extraImages)
      return
    }

    setSourceSlots(reconstructionMode && projectHasCompleteSourceCapture(project) ? initialSourceSlots(true) : initialSourceSlots(false))
    setExtraImages([])
  }, [project, reconstructionMode, remoteImages.images, source])

  useEffect(() => {
    if (roomDimensionsState.status !== 'ready' && roomDimensionsState.status !== 'empty') {
      return
    }

    setRoomDimensionDraft({
      width: formatDimensionInput(roomDimensionsState.dimensions.widthM),
      depth: formatDimensionInput(roomDimensionsState.dimensions.depthM),
      height: formatDimensionInput(roomDimensionsState.dimensions.heightM),
    })
    setRoomDimensionSaveState('idle')
    setRoomDimensionError(null)
  }, [
    roomDimensionsState.dimensions.depthM,
    roomDimensionsState.dimensions.heightM,
    roomDimensionsState.dimensions.widthM,
    roomDimensionsState.status,
  ])

  if (!project && status === 'loading') {
    return <StatePanel eyebrow="Source" title="Loading source images" body="Checking project access and upload status." />
  }

  if (!project) {
    return (
      <StatePanel
        eyebrow="Source"
        title="Project not found"
        body={error ?? 'The requested project does not exist or your account does not have access.'}
        action={<a className="rf-btn rf-btn--primary" href={routes.projects}>Back to projects</a>}
      />
    )
  }

  const filledCount = sourceSlots.filter((direction) => direction.filled && direction.key !== 'ROOM').length
  const emptyCount = 8 - filledCount
  const extraImageCount = extraImages.length
  const hasSourceImages = filledCount > 0 || extraImageCount > 0
  const hasPersistedSourceImages =
    Boolean(project.latestSourceImageId) || project.imageCount > 0 || remoteImages.images.length > 0
  const mobileCaptureHref = `roomforge://projects/${project.id}/capture`
  const parsedRoomDimensions = parseRoomDimensionDraft(roomDimensionDraft)
  const roomDimensionsValid = parsedRoomDimensions !== null

  function openSourcePicker(slotKey: SourceDirection['key'] | null = null) {
    setPendingSlotKey(slotKey)
    sourceInputRef.current?.click()
  }

  function handleSourceFiles(files: FileList | null) {
    const imageFiles = Array.from(files ?? []).filter((file) => file.type.startsWith('image/'))
    if (imageFiles.length === 0) {
      setPendingSlotKey(null)
      return
    }

    setSourceSlots((currentSlots) => {
      const nextSlots = currentSlots.map((slot) => ({ ...slot }))
      const targetKeys = pendingSlotKey
        ? [pendingSlotKey]
        : nextSlots.filter((slot) => slot.key !== 'ROOM' && !slot.filled).map((slot) => slot.key)

      imageFiles.forEach((file, index) => {
        const targetKey = targetKeys[index] ?? targetKeys[targetKeys.length - 1]
        const targetIndex = nextSlots.findIndex((slot) => slot.key === targetKey)
        if (targetIndex >= 0) {
          nextSlots[targetIndex] = {
            ...nextSlots[targetIndex],
            filled: true,
            quality: 'ok',
            brightness: 0.78 + (index % 4) * 0.05,
            previewUrl: URL.createObjectURL(file),
            fileName: file.name,
          }
        }
      })

      return nextSlots
    })
    setPendingSlotKey(null)
    if (sourceInputRef.current) {
      sourceInputRef.current.value = ''
    }
  }

  function handleExtraFiles(files: FileList | null) {
    const imageFiles = Array.from(files ?? []).filter((file) => file.type.startsWith('image/'))
    if (imageFiles.length > 0) {
      setExtraImages((current) => [
        ...current,
        ...imageFiles.map((file) => ({
          id: `${file.name}-${file.lastModified}-${crypto.randomUUID()}`,
          src: URL.createObjectURL(file),
          name: file.name,
        })),
      ])
    }
    if (extraInputRef.current) {
      extraInputRef.current.value = ''
    }
  }

  function deleteSourceSlot(slotKey: SourceDirection['key']) {
    setSourceSlots((currentSlots) =>
      currentSlots.map((slot) =>
        slot.key === slotKey
          ? { ...slot, filled: false, quality: undefined, brightness: undefined, previewUrl: undefined, fileName: undefined }
          : slot,
      ),
    )
  }

  async function startConversion() {
    const currentProject = project
    if (!currentProject) {
      return
    }

    setReconstructionQueued(true)
    setReconstructionError(null)

    if (!parsedRoomDimensions) {
      setReconstructionQueued(false)
      setRoomDimensionError('Enter room width, depth, and ceiling height in meters greater than 0.')
      return
    }

    if (source !== 'firebase') {
      window.setTimeout(() => navigate(`${routes.status(currentProject.id)}?convert=1`), 650)
      return
    }

    if (auth.status !== 'signed-in') {
      navigate(routes.login)
      return
    }

    try {
      const jobId = await createProjectReconstructionJob(currentProject, auth.user, parsedRoomDimensions)
      navigate(`${routes.status(currentProject.id)}?convert=1&job=${encodeURIComponent(jobId)}`)
    } catch (error) {
      setReconstructionQueued(false)
      setReconstructionError(error instanceof Error ? error.message : String(error))
    }
  }

  async function handleWalkthroughVideoSelect(files: FileList | null) {
    const file = files?.[0] ?? null
    setWalkthroughError(null)
    setWalkthroughVideoFile(file)
    if (!file) {
      setWalkthroughCheck(null)
      return
    }
    const result = await validateWalkthroughVideoFile(file)
    setWalkthroughCheck(result)
    if (!result.valid) {
      setWalkthroughError(result.warnings[0] ?? 'Unsupported walkthrough file.')
    }
  }

  async function start3dgsScan() {
    if (!project || !walkthroughVideoFile) return
    const dims = parsedRoomDimensions ?? { widthM: 4.2, depthM: 3.6, heightM: 2.7 }
    setWalkthroughUploading(true)
    setWalkthroughError(null)
    try {
      const created = await startGpu3dgsReconstruction({
        projectId: project.id,
        file: walkthroughVideoFile,
        roomLengthM: dims.depthM,
        roomWidthM: dims.widthM,
        ceilingHeightM: dims.heightM,
        mock: walkthroughMockMode ? true : undefined,
      })
      navigate(`${routes.status(project.id)}?mode=3dgs&job=${encodeURIComponent(created.job_id)}`)
    } catch (err) {
      setWalkthroughError(err instanceof Error ? err.message : String(err))
    } finally {
      setWalkthroughUploading(false)
    }
  }

  function handleLocalSplatImport(files: FileList | null) {
    const file = files?.[0]
    if (!file || !project) return
    const blobUrl = URL.createObjectURL(file)
    const lower = file.name.toLowerCase()
    const format = lower.endsWith('.ksplat') ? 'ksplat' : lower.endsWith('.splat') ? 'splat' : 'ply'
    saveLocalProjectSplatScene(project.id, {
      splatAssetUrl: blobUrl,
      splatFormat: format,
      reconstructionMode: 'splat_immersive',
      splatCalibrationTransform: defaultSplatCalibrationTransform(),
    })
    navigate(routes.editor(project.id))
  }

  function updateRoomDimensionDraft(key: keyof RoomDimensionDraft, value: string) {
    setRoomDimensionDraft((current) => ({ ...current, [key]: value }))
    setRoomDimensionSaveState('idle')
    setRoomDimensionError(null)
  }

  async function saveRoomDimensionsDraft() {
    if (!project) {
      return
    }
    if (!parsedRoomDimensions) {
      setRoomDimensionSaveState('error')
      setRoomDimensionError('Enter room width, depth, and ceiling height in meters greater than 0.')
      return
    }
    if (auth.status !== 'signed-in') {
      navigate(routes.login)
      return
    }

    setRoomDimensionSaveState('saving')
    setRoomDimensionError(null)
    try {
      await saveProjectRoomDimensions(project.id, auth.user, parsedRoomDimensions)
      setRoomDimensionSaveState('saved')
    } catch (error) {
      setRoomDimensionSaveState('error')
      setRoomDimensionError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <ProductShell active="source" project={project}>
      <header className="page-head">
        <div>
          <h1>Source images</h1>
          <p>Capture all 8 top-down angles around the room and add extra detail photos as needed.</p>
        </div>
        <div className="workspace-toolbar">
          <button className="rf-btn" type="button" onClick={() => openSourcePicker()}>
            <Upload size={16} />
            Upload
          </button>
          <button
            className="rf-btn rf-btn--primary"
            type="button"
            onClick={startConversion}
            disabled={reconstructionQueued || !roomDimensionsValid || (source === 'firebase' && !hasPersistedSourceImages)}
          >
            <RotateCcw size={15} />
            {reconstructionQueued ? 'Preparing conversion' : 'Convert to 2D/3D'}
          </button>
        </div>
      </header>
      <input
        ref={sourceInputRef}
        hidden
        type="file"
        accept="image/*"
        multiple={!pendingSlotKey}
        onChange={(event) => handleSourceFiles(event.currentTarget.files)}
      />
      <input
        ref={extraInputRef}
        hidden
        type="file"
        accept="image/*"
        multiple
        onChange={(event) => handleExtraFiles(event.currentTarget.files)}
      />

      {mobileHandoffOpen && (
        <section className="data-notice">
          <strong>Mobile capture link</strong>
          <span>Opens guided capture if the RoomForge app is installed.</span>
          <a className="rf-inline-link" href={mobileCaptureHref}>Open app</a>
        </section>
      )}

      {reconstructionMode && (
        <section className="data-notice">
          <strong>Reconstruct source images</strong>
          <span>Re-running conversion may reset the current editor runtime state. Replace images across the 8 saved source image slots or re-run conversion directly.</span>
          <Link className="rf-inline-link" to={routes.editor(project.id)}>Back to editor</Link>
        </section>
      )}

      {remoteImages.status === 'error' && (
        <section className="data-notice data-notice--danger">
          <strong>Source image sync failed</strong>
          <span>{remoteImages.error}</span>
        </section>
      )}

      {reconstructionError && (
        <section className="data-notice data-notice--danger">
          <strong>Could not start conversion</strong>
          <span>{reconstructionError}</span>
        </section>
      )}

      <section className="coverage-banner">
        <span className="coverage-icon"><Camera size={20} /></span>
        <div>
          <strong>{filledCount} of 8 angles captured · <span>{emptyCount}</span> remaining</strong>
          <p>{hasSourceImages ? 'You can run 2D/3D conversion now, or fill empty angles to improve corner accuracy.' : 'Upload your first photo or use guided mobile capture to fill empty slots.'}</p>
        </div>
        <button className="rf-btn" type="button" onClick={() => setMobileHandoffOpen(true)}>
          <Smartphone size={15} />
          Capture missing angles in app
        </button>
      </section>

      <section className="source-layout">
        <div className="source-main">
          <div className="section-title-row">
            <h2>Angle capture</h2>
            <StatusPill label={`${filledCount} / 8`} tone="warning" />
          </div>

          <div className="capture-grid" aria-label="Angle capture slots">
            {sourceSlots.map((direction) => (
              <CaptureCell
                direction={direction}
                key={direction.key}
                onCapture={() => openSourcePicker(direction.key)}
                onDelete={() => deleteSourceSlot(direction.key)}
                onReplace={() => openSourcePicker(direction.key)}
              />
            ))}
          </div>
        </div>

        <aside className="source-guide">
          <article className="summary-card source-room-dimensions-card">
            <header>
              <span><Ruler size={18} /></span>
              <div>
                <h2>Actual room dimensions</h2>
                <p>Reference values in meters used to scale furniture, doors, and windows.</p>
              </div>
            </header>
            <div className="dimension-field-grid">
              <label>
                <span>Width</span>
                <input
                  inputMode="decimal"
                  min="0.1"
                  step="0.01"
                  type="number"
                  value={roomDimensionDraft.width}
                  onChange={(event) => updateRoomDimensionDraft('width', event.currentTarget.value)}
                />
                <small>m</small>
              </label>
              <label>
                <span>Depth</span>
                <input
                  inputMode="decimal"
                  min="0.1"
                  step="0.01"
                  type="number"
                  value={roomDimensionDraft.depth}
                  onChange={(event) => updateRoomDimensionDraft('depth', event.currentTarget.value)}
                />
                <small>m</small>
              </label>
              <label>
                <span>Ceiling</span>
                <input
                  inputMode="decimal"
                  min="0.1"
                  step="0.01"
                  type="number"
                  value={roomDimensionDraft.height}
                  onChange={(event) => updateRoomDimensionDraft('height', event.currentTarget.value)}
                />
                <small>m</small>
              </label>
            </div>
            <div className="source-room-dimensions-actions">
              <span>
                {roomDimensionsState.status === 'loading'
                  ? 'Loading saved dimensions'
                  : roomDimensionSaveState === 'saved'
                    ? 'Saved'
                    : `${roomDimensionDraft.width || '-'} x ${roomDimensionDraft.depth || '-'} m`}
              </span>
              <button
                className="rf-btn"
                type="button"
                onClick={saveRoomDimensionsDraft}
                disabled={!roomDimensionsValid || roomDimensionSaveState === 'saving'}
              >
                <Save size={14} />
                {roomDimensionSaveState === 'saving' ? 'Saving...' : 'Save dimensions'}
              </button>
            </div>
            {(roomDimensionError || roomDimensionsState.error) && (
              <p className="source-room-dimensions-error">
                {roomDimensionError ?? roomDimensionsState.error}
              </p>
            )}
          </article>

          <article className="summary-card source-room-dimensions-card" aria-label="3D Room Scan Video Walkthrough">
            <header>
              <span><Video size={18} /></span>
              <div>
                <h2>3D Room Scan (Video Walkthrough)</h2>
                <p>Reconstruct your actual room bar-for-bar with local RTX 4050 3D Gaussian Splatting.</p>
              </div>
            </header>
            <ul className="source-tips-list">
              <li>Record <strong>30–45 s</strong> slow walk with lights on &amp; <strong>75%+ overlap</strong>.</li>
              <li>Avoid rapid turns; walk an arc around beds, desks, and chairs you plan to move.</li>
            </ul>
            <input
              ref={walkthroughVideoInputRef}
              hidden
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov,.zip"
              onChange={(event) => void handleWalkthroughVideoSelect(event.currentTarget.files)}
            />
            <input
              ref={splatFileInputRef}
              hidden
              type="file"
              accept=".ply,.splat,.ksplat"
              onChange={(event) => handleLocalSplatImport(event.currentTarget.files)}
            />
            <div className="source-room-dimensions-actions">
              <button
                className="rf-btn"
                type="button"
                onClick={() => walkthroughVideoInputRef.current?.click()}
              >
                <Upload size={14} />
                {walkthroughVideoFile ? walkthroughVideoFile.name : 'Select .mp4 / .mov / .zip'}
              </button>
              <button
                className="rf-btn"
                type="button"
                onClick={() => splatFileInputRef.current?.click()}
              >
                <Sparkles size={14} />
                Import .ply / .splat
              </button>
            </div>
            {walkthroughCheck && (
              <p className="source-room-dimensions-note">
                {walkthroughCheck.durationSeconds ? `${walkthroughCheck.durationSeconds.toFixed(1)} s` : 'Ready'}
                {walkthroughCheck.widthPx && walkthroughCheck.heightPx
                  ? ` · ${walkthroughCheck.widthPx}x${walkthroughCheck.heightPx}`
                  : ''}
                {walkthroughCheck.warnings.length > 0 ? ` — ${walkthroughCheck.warnings[0]}` : ' · Looks sharp for 3DGS'}
              </p>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={walkthroughMockMode}
                onChange={(event) => setWalkthroughMockMode(event.currentTarget.checked)}
              />
              <span>Fast local --mock test scan (instant sample .ply)</span>
            </label>
            <button
              className="rf-btn rf-btn--primary"
              type="button"
              disabled={!walkthroughVideoFile || walkthroughUploading || walkthroughCheck?.valid === false}
              onClick={() => void start3dgsScan()}
            >
              <Video size={15} />
              {walkthroughUploading ? 'Uploading to GPU worker...' : 'Start 3DGS Room Scan'}
            </button>
            {walkthroughError && (
              <p className="source-room-dimensions-error">{walkthroughError}</p>
            )}
          </article>
          <article className="summary-card">
            <h2>Why 8 angles?</h2>
            <p>Capturing 8 evenly spaced angles around the room ensures walls, corners, and openings overlap for higher reconstruction accuracy.</p>
            <ul>
              <li>Keep the full room wall/floor context in frame</li>
              <li>Maintain 30–50% overlap between adjacent views</li>
              <li>Corner angles strongly affect corner precision</li>
            </ul>
          </article>
          <article className="app-guide-card">
            <span><Smartphone size={20} /></span>
            <div>
              <strong>Guided app capture</strong>
              <p>The mobile app guides each angle to fill empty slots.</p>
            </div>
            <button type="button" onClick={() => setMobileHandoffOpen(true)}>Connect</button>
          </article>
        </aside>
      </section>

      <section className="extra-source-section">
        <div className="section-title-row">
          <h2>Additional photos</h2>
          <StatusPill label={`+${extraImageCount}`} tone={extraImageCount > 0 ? 'accent' : 'muted'} />
          <span>{extraImageCount > 0 ? `${extraImageCount} detail or close-up photos` : 'No extra detail photos added'}</span>
        </div>
        <div className="extra-grid">
          <button className="extra-cell extra-cell--add" type="button" onClick={() => extraInputRef.current?.click()}>
            <Plus size={20} />
            <span>Add</span>
          </button>
          {extraImages.slice(0, 11).map((image, index) => (
            <div className="extra-cell" key={image.id}>
              <img src={image.src} alt="" style={{ filter: `brightness(${0.58 + (index % 6) * 0.07}) saturate(.86)` }} />
              <button type="button" aria-label={`Delete ${image.name}`} onClick={() => setExtraImages((current) => current.filter((item) => item.id !== image.id))}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      </section>
    </ProductShell>
  )
}

function parseRoomDimensionDraft(draft: RoomDimensionDraft): RoomDimensionsInput | null {
  const widthM = positiveInputNumber(draft.width)
  const depthM = positiveInputNumber(draft.depth)
  const heightM = positiveInputNumber(draft.height)
  if (!widthM || !depthM || !heightM) {
    return null
  }
  return { widthM, depthM, heightM }
}

function positiveInputNumber(value: string) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function formatDimensionInput(value: number) {
  return value.toFixed(2)
}

function initialSourceSlots(hasSourceImages: boolean): SourceSlot[] {
  if (hasSourceImages) {
    return ensureCompleteSourceSlots(sourceDirections)
  }
  return sourceDirections.map((direction) =>
    direction.key === 'ROOM' ? direction : { ...direction, filled: false, quality: undefined, brightness: undefined },
  )
}

function ensureCompleteSourceSlots(slots: SourceSlot[]): SourceSlot[] {
  return slots.map((slot, index) => {
    if (slot.key === 'ROOM' || slot.filled) {
      return slot
    }
    return {
      ...slot,
      filled: true,
      quality: 'ok',
      brightness: 0.72 + (index % 5) * 0.04,
    }
  })
}

function useProjectSourceImages(projectId: string | undefined): RemoteSourceImagesState {
  const auth = useAuth()
  const authUserId = auth.status === 'signed-in' ? auth.user.uid : null
  const [state, setState] = useState<RemoteSourceImagesState>({
    status: 'idle',
    images: [],
    error: null,
  })

  useEffect(() => {
    if (!auth.isConfigured || auth.status !== 'signed-in' || !projectId) {
      setState({ status: 'idle', images: [], error: null })
      return undefined
    }

    const app = roomForgeFirebaseApp()
    const firestore = getFirestore(app)
    const sourceImages = query(
      collection(firestore, 'projects', projectId, 'source_images'),
      orderBy('uploaded_at', 'desc'),
    )
    let active = true
    let snapshotVersion = 0

    setState((current) => ({ status: 'loading', images: current.images, error: null }))

    const unsubscribe = onSnapshot(
      sourceImages,
      (snapshot) => {
        const version = ++snapshotVersion
        const metadata = snapshot.docs
          .map(remoteSourceImageFromSnapshot)
          .filter(isRemoteSourceImage)

        Promise.all(
          metadata.map(async (image) => {
            try {
              return {
                ...image,
                previewUrl: await loadProjectImageUrlWithFallback(
                  app,
                  firestore,
                  projectId,
                  image.storagePath,
                  'preview-url',
                ),
              }
            } catch {
              return image
            }
          }),
        ).then((images) => {
          if (!active || version !== snapshotVersion) return
          setState({ status: 'ready', images, error: null })
        })
      },
      (error) => {
        if (!active) return
        setState({ status: 'error', images: [], error: error.message })
      },
    )

    return () => {
      active = false
      unsubscribe()
    }
  }, [auth.isConfigured, auth.status, authUserId, projectId])

  return state
}

function buildSourceDisplayState(images: RemoteSourceImage[]) {
  const sourceSlots = initialSourceSlots(false)
  const extraImages: ExtraImage[] = []

  images.forEach((image, index) => {
    const slotKey = image.role ? sourceRoleToSlotKey[image.role] : undefined
    const previewUrl = image.previewUrl
    if (!previewUrl) {
      return
    }

    if (slotKey) {
      const slotIndex = sourceSlots.findIndex((slot) => slot.key === slotKey)
      if (slotIndex >= 0 && !sourceSlots[slotIndex].filled) {
        sourceSlots[slotIndex] = {
          ...sourceSlots[slotIndex],
          filled: true,
          quality: 'ok',
          brightness: 0.72 + (index % 5) * 0.05,
          previewUrl,
          fileName: image.name,
        }
        return
      }
    }

    extraImages.push({
      id: image.id,
      src: previewUrl,
      name: image.name,
    })
  })

  return { sourceSlots, extraImages }
}

function remoteSourceImageFromSnapshot(
  snapshot: QueryDocumentSnapshot<DocumentData>,
): RemoteSourceImage | null {
  const data = snapshot.data()
  const storagePath = stringValue(data.storage_path)
  if (!storagePath) {
    return null
  }

  const sourceImageId = stringValue(data.source_image_id) ?? snapshot.id
  return {
    id: snapshot.id,
    sourceImageId,
    storagePath,
    name: stringValue(data.original_filename)
      ?? stringValue(data.stored_filename)
      ?? `${sourceImageId}.jpg`,
    role: stringValue(data.capture_image_role) ?? undefined,
  }
}

function isRemoteSourceImage(image: RemoteSourceImage | null): image is RemoteSourceImage {
  return image !== null
}

function stringValue(value: unknown) {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function CaptureCell({
  direction,
  onCapture,
  onDelete,
  onReplace,
}: {
  direction: SourceSlot
  onCapture: () => void
  onDelete: () => void
  onReplace: () => void
}) {
  if (direction.key === 'ROOM') {
    return (
      <div className="capture-cell capture-cell--room">
        <span>Top-down room</span>
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <rect x="16" y="24" width="88" height="74" rx="4" />
          <line x1="46" y1="24" x2="74" y2="24" />
          <path d="M16 70a14 14 0 0 0 14 14" />
          <rect x="60" y="42" width="34" height="42" rx="2" />
        </svg>
        <strong>{direction.label}</strong>
      </div>
    )
  }

  if (!direction.filled) {
    return (
      <button className="capture-cell capture-cell--empty" type="button" onClick={onCapture}>
        <Camera size={22} />
        <span>Capture needed</span>
      </button>
    )
  }

  return (
    <div className="capture-cell capture-cell--filled">
      {direction.previewUrl ? (
        <img src={direction.previewUrl} alt="" style={{ filter: `brightness(${direction.brightness ?? 0.8}) saturate(.9)` }} />
      ) : (
        <span className="capture-cell-placeholder">No image</span>
      )}
      {direction.quality === 'warn' && <StatusPill label="Blurry" tone="warning" />}
      <div className="capture-actions">
        <button type="button" onClick={onReplace}>Replace</button>
        <button type="button" aria-label={`Delete ${direction.label}`} onClick={onDelete}><Trash2 size={13} /></button>
      </div>
    </div>
  )
}

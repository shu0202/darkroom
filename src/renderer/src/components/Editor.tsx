import { useCallback, useEffect, useRef, useState } from 'react'
import { CAMERA_PROFILES, dcpName, defaultDetail, defaultEffects, defaultParams, MIX_RANGES, sameParams, type CameraProfile, type MixRange, type EditParams } from '../../../shared/edits'
import { applyPreset, type Preset } from '../../../shared/presets'
import type { MediaEntry } from '../../../shared/types'
import { originalThumbUrl, patchUrl, proxyUrl, rawUrl } from '../lib/format'
import ColorGrading from './ColorGrading'
import ColorMixer from './ColorMixer'
import PointColor from './PointColor'
import BorderOverlay from './BorderOverlay'
import CropOverlay from './CropOverlay'
import CurveEditor from './CurveEditor'
import ExportDialog from './ExportDialog'
import Slider from './Slider'
import { Section, SubSection } from './Section'
import NegativePanel from './NegativePanel'
import RollSheet from './RollSheet'
import HistoryPanel, { type Snapshot } from './HistoryPanel'
import PresetPanel from './PresetPanel'
import MasksPanel from './MasksPanel'
import MaskOverlay, { type BrushSettings, type MaskCreate } from './MaskOverlay'
import { defaultAdjust, newId, usesSubject, type Mask, type MaskComponent, type MaskMode } from '../../../shared/masks'
import { fitAspect, flipGeometry, frameSize, outputToSource, rotateGeometry } from '../lib/gl/geometry'
import { autoDenoise, EditPipeline, type Histogram, type RangePreview } from '../lib/gl/pipeline'
import { mixWeights } from '../lib/mixer'
import { autoLight, autoVibrance, autoWhiteBalance, frameSamples, neutralize, type FrameSamples, type WhiteBalance } from '../lib/autoAdjust'
import { setHistoryHandler } from '../lib/history'
import { useEdits, type SaveStatus } from '../lib/useEdits'
import { applyPresetAmount, errorText, usePresets } from '../lib/presets'
import { loadLut, useLuts } from '../lib/luts'
import { loadSubject, subjectUrl, useSubject } from '../lib/subject'
import { loadCameraProfile, useCameraProfiles } from '../lib/cameraProfiles'
import { usePresetThumbs } from '../lib/presetThumbs'
import { isLinear, loadLinear, loadSource, sourceSize, type EditSource } from '../lib/gl/source'
import { usePanZoom } from '../lib/zoom'
import { stockFor } from '../lib/stocks'
import { cssOfScan } from '../lib/negative'
import { apply as applyMatrix, rawColorMatrix } from '../../../shared/rawColor'
import { isConverting, measureLevels, sampleArea, withRoll, type Negative, type RollSettings, type ScanImage } from '../../../shared/negative'

const mod = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'

interface Props {
  file: MediaEntry
  /** The photos around this one (the folder): the frames of a roll */
  files?: MediaEntry[]
  /** Labels of the photo's folder (a film stock label picks the starting film type and profile) */
  labels?: string[]
  onClose(): void
  onSaved(path: string, edited: boolean): void
}

/** Pause after the last change before the histogram is counted again */
const HISTOGRAM_DELAY_MS = 120

const signed = (v: number): string => (v > 0 ? `+${v}` : `${v}`)

/** Crop ratios as width / height, landscape; the swap button makes them portrait. 0 = the photo's own ratio. */
const ASPECTS: { label: string; value: number | null }[] = [
  { label: 'Free', value: null },
  { label: 'Original', value: 0 },
  { label: '1 : 1', value: 1 },
  { label: '5 : 4', value: 5 / 4 },
  { label: '4 : 3', value: 4 / 3 },
  { label: '3 : 2', value: 3 / 2 },
  { label: '16 : 9', value: 16 / 9 }
]

/** Tools in the rail at the right edge, like Lightroom's tool strip */
type Tool = 'develop' | 'edit' | 'crop' | 'masks' | 'presets' | 'history'

const TOOLS: { id: Tool; label: string; key: string; icon: React.ReactNode }[] = [
  {
    id: 'develop',
    label: 'Develop',
    key: 'D',
    icon: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="1.5" />
        <path d="M3 8.5h18M3 15.5h18M6.5 5v3.5M10.5 5v3.5M14.5 5v3.5M18.5 5v3.5M6.5 15.5V19M10.5 15.5V19M14.5 15.5V19M18.5 15.5V19" />
      </>
    )
  },
  {
    id: 'edit',
    label: 'Edit',
    key: 'E',
    icon: (
      <>
        <path d="M4 7h16M4 12h16M4 17h16" />
        <circle cx="9" cy="7" r="2" fill="var(--panel)" />
        <circle cx="15" cy="12" r="2" fill="var(--panel)" />
        <circle cx="8" cy="17" r="2" fill="var(--panel)" />
      </>
    )
  },
  { id: 'crop', label: 'Crop & Rotate', key: 'C', icon: <path d="M7 3v14h14M3 7h14v14" /> },
  {
    id: 'masks',
    label: 'Masks',
    key: '⇧W',
    icon: (
      <>
        <circle cx="10" cy="12" r="6.5" />
        <path d="M14 6.6a6.5 6.5 0 0 1 0 10.8" strokeDasharray="1.6 2" />
        <circle cx="16.5" cy="12" r="4" fill="currentColor" stroke="none" opacity="0.35" />
      </>
    )
  },
  {
    id: 'presets',
    label: 'Presets',
    key: '⇧P',
    icon: (
      <>
        <rect x="8" y="3.5" width="12.5" height="12.5" rx="2" />
        <path d="M16 20.5H5.5a2 2 0 0 1-2-2V8" />
      </>
    )
  },
  {
    id: 'history',
    label: 'History',
    key: '⇧V',
    icon: (
      <>
        <path d="M4.5 9.5A8 8 0 1 1 4 14" />
        <path d="M4 5v4.5h4.5M12 8v4.5l3 2" />
      </>
    )
  }
]

/** Groups the Edit tool holds; a dot on its rail button shows when any of them is changed */
const EDIT_GROUPS = ['profile', 'whiteBalance', 'tone', 'light', 'curves', 'color', 'colorMixer', 'pointColor', 'colorBalance', 'effects', 'detail'] as const

const isTyping = (el: Element | null): boolean =>
  el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type !== 'range' && el.type !== 'checkbox')

export default function Editor({ file, files, labels, onClose, onSaved }: Props): React.JSX.Element {
  const holderRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pipelineRef = useRef<EditPipeline | null>(null)
  const [ready, setReady] = useState(false)
  const [glError, setGlError] = useState<string | null>(null)
  const [compare, setCompare] = useState(false)
  // Color Mixer tab, and the Point Color eyedropper
  const [mixerTab, setMixerTab] = useState<'mixer' | 'point'>('mixer')
  const [picking, setPicking] = useState(false)
  // Targeted adjustment: drag up / down on the photo to change the mixer color under the pointer
  const [targeting, setTargeting] = useState(false)
  const [targetProp, setTargetProp] = useState<'hue' | 'saturation' | 'luminance'>('saturation')
  const [mixerFocus, setMixerFocus] = useState<MixRange | null>(null)
  const [mixerRange, setMixerRange] = useState<MixRange>('red')
  // ⌥-drag range preview: ⌥ held while a Mixer or Point Color slider is dragged
  const [altDown, setAltDown] = useState(false)
  const [sliderDrag, setSliderDrag] = useState<'mixer' | 'point' | null>(null)
  const [pointIndex, setPointIndex] = useState(0)
  // White Balance eyedropper, and the last Auto white balance (so the dropdown can show "Auto")
  const [wbPicking, setWbPicking] = useState(false)
  const autoWb = useRef<(WhiteBalance & { path: string }) | null>(null)
  const [tool, setTool] = useState<Tool>('edit')
  // Masks tool: the selected mask and component, what a drag on the photo draws, the overlay and the brush
  const [maskSel, setMaskSel] = useState<string | null>(null)
  const [maskComp, setMaskComp] = useState<string | null>(null)
  const [maskCreate, setMaskCreate] = useState<MaskCreate | null>(null)
  const [maskOverlay, setMaskOverlay] = useState(false)
  // A new Subject shows its overlay by itself, until the next change of the masks
  const autoOverlay = useRef(false)
  const [subjectBusy, setSubjectBusy] = useState(false)
  const [subjectNote, setSubjectNote] = useState<string | null>(null)
  const [brush, setBrush] = useState<BrushSettings>({ size: 0.05, feather: 50, flow: 100 })
  // Develop tool: the scan at a small size (film base and levels are measured on it), the film base
  // eyedropper, the plain-scan view, the folder's roll settings and the roll sheet
  const [scan, setScan] = useState<ScanImage | null>(null)
  const [basePicking, setBasePicking] = useState(false)
  const [pickNote, setPickNote] = useState<string | null>(null)
  const [loupe, setLoupe] = useState<{ x: number; y: number; color: [number, number, number]; even: boolean } | null>(null)
  const [showScan, setShowScan] = useState(false)
  const [roll, setRoll] = useState<RollSettings | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const loupeRef = useRef<HTMLCanvasElement>(null)
  const cropping = tool === 'crop'
  const [exporting, setExporting] = useState(false)
  // The preset under the pointer in the Presets panel: the photo shows it until the pointer leaves
  const [hoverPreset, setHoverPreset] = useState<Preset | null>(null)
  const presets = usePresets()
  // The preset applied last, with the edits from before it, so its Amount can still change
  const [applied, setApplied] = useState<{ preset: Preset; base: EditParams; amount: number; result: EditParams } | null>(null)
  const [sourceImg, setSourceImg] = useState<EditSource | null>(null)
  const luts = useLuts()
  const [lutMessage, setLutMessage] = useState<string | null>(null)
  // Changes when the photo's LUT has loaded, so the canvas draws again with it
  const [lutReady, setLutReady] = useState<string | null>(null)
  // RAW files: the embedded JPEG shows first, then the full LibRaw decode replaces it
  const [rawState, setRawState] = useState<'loading' | 'ready' | 'error' | null>(null)
  const [srcSize, setSrcSize] = useState<[number, number]>([1, 1])
  const [histogram, setHistogram] = useState<Histogram | null>(null)
  // Snapshots live for this editing session only; they are not saved to the sidecar
  const [snapshots, setSnapshots] = useState<Snapshot[]>([])
  const snapshotCount = useRef(0)
  // Elements a section can float over and dock back into; state, so sections re-render once they exist
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const edits = useEdits(file.path, (edited) => onSaved(file.path, edited))
  const { params, set, commit, undo, redo, flush } = edits
  // The newest edits, for work that ends later (Auto noise reduction waits for a full-size decode)
  const paramsRef = useRef(params)
  paramsRef.current = params
  const pathRef = useRef(file.path)
  pathRef.current = file.path
  const [denoiseBusy, setDenoiseBusy] = useState(false)
  const [denoiseError, setDenoiseError] = useState<string | null>(null)
  const src = proxyUrl(file)
  const dir = file.path.slice(0, Math.max(file.path.lastIndexOf('/'), file.path.lastIndexOf('\\')))
  const stock = stockFor(labels)
  const rawSrc = file.kind === 'raw' ? rawUrl(file) : null
  const zoom = usePanZoom(holderRef, canvasRef, file.path)

  useEffect(() => window.api.onZoom(zoom.command), [zoom.command])

  // The canvas is created here, not in JSX, so each pipeline owns a fresh WebGL context
  useEffect(() => {
    const holder = holderRef.current!
    const canvas = document.createElement('canvas')
    canvas.className = 'edit-canvas'
    holder.appendChild(canvas)
    canvasRef.current = canvas
    let pipeline: EditPipeline | null = null
    let alive = true
    try {
      pipeline = new EditPipeline(canvas)
      pipelineRef.current = pipeline
    } catch (err) {
      setGlError(err instanceof Error ? err.message : String(err))
    }
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = src
    img
      .decode()
      .then(() => {
        if (!alive || !pipeline) return
        pipeline.setSource(img)
        setSourceImg(img)
        setSrcSize([img.naturalWidth, img.naturalHeight])
        setReady(true)
      })
      .catch(() => alive && setGlError('This photo cannot be loaded into the editor.'))

    // The full RAW decode (16-bit linear) takes a moment; it replaces the embedded JPEG when ready
    const abort = new AbortController()
    if (rawSrc) {
      setRawState('loading')
      // After the JPEG (so the JPEG never replaces it); a RAW with no usable JPEG still opens
      Promise.all([loadLinear(rawSrc, abort.signal), img.decode().catch(() => undefined)])
        .then(([linear]) => {
          if (!alive || !pipeline) return
          pipeline.setSource(linear)
          setSourceImg(linear)
          setSrcSize(sourceSize(linear))
          setGlError(null)
          setReady(true)
          setRawState('ready')
        })
        .catch((err: unknown) => {
          if (!alive) return
          console.error('RAW decode failed:', err)
          setRawState('error')
        })
    } else {
      setRawState(null)
    }
    return () => {
      alive = false
      abort.abort()
      setReady(false)
      setSourceImg(null)
      pipelineRef.current = null
      pipeline?.dispose()
      canvas.remove()
      canvasRef.current = null
    }
  }, [src, rawSrc])

  // The canvas is not in JSX, so the zoom transform and cursor state are applied here
  const { transform, transition } = zoom.style
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.style.transform = transform ?? ''
    canvas.style.transition = transition ?? ''
    canvas.classList.toggle('zoomed', zoom.zoomed)
    canvas.classList.toggle('panning', zoom.panning)
  }, [transform, transition, zoom.zoomed, zoom.panning, ready])

  const preview: RangePreview | null =
    altDown && sliderDrag === 'mixer'
      ? { kind: 'mixer', index: MIX_RANGES.indexOf(mixerRange) }
      : altDown && sliderDrag === 'point' && params.pointColor.points.length
        ? { kind: 'point', index: Math.min(pointIndex, params.pointColor.points.length - 1) }
        : null

  // ⌥ is tracked on its own, so the preview follows the key while a slider is held
  useEffect(() => {
    const key = (e: KeyboardEvent): void => setAltDown(e.altKey)
    const up = (): void => setSliderDrag(null)
    const reset = (): void => {
      setAltDown(false)
      setSliderDrag(null)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    window.addEventListener('pointerup', up)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('blur', reset)
    }
  }, [])

  // The plain scan shows while the film base is picked, and while the Negative button is on
  const scanView = isConverting(params.negative) && (basePicking || showScan)

  // The presets the panel shows (open groups, search); only those get thumbnails
  const [shownPresets, setShownPresets] = useState<Preset[]>([])
  // The photo's subject mask, loaded once the edits or a shown preset use it
  const subject = useSubject(
    subjectUrl(src),
    usesSubject(params.masks) || (tool === 'presets' && shownPresets.some((p) => usesSubject(p.params.masks)))
  )

  // Coalesce renders to one per frame
  const frame = useRef<number | null>(null)
  useEffect(() => {
    if (!ready) return
    pipelineRef.current?.setSubject(subject?.image ?? null)
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    // Show Overlay: the selected mask in red (both renders below draw the canvas, so both get it)
    const overlayMask = tool === 'masks' && maskOverlay && !compare ? maskSel : null
    // "Before" keeps the crop, so the two views line up
    const shown = compare
      ? { ...defaultParams(), geometry: params.geometry }
      : hoverPreset && tool === 'presets'
        ? applyPreset(params, hoverPreset)
        : scanView
          ? { ...params, negative: { ...params.negative, type: 'none' as const } }
          : params
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      pipelineRef.current?.render(shown, { fullFrame: cropping, preview: compare ? null : preview, maskOverlay: overlayMask })
    })
    // The histogram needs a GPU read-back, so it follows the edits a moment later, not every frame
    if (compare) return
    // This render also draws the canvas, so it draws what is shown (a hovered preset too); the
    // curve editor's histogram keeps following the photo's own edits only
    const t = window.setTimeout(() => {
      const h = pipelineRef.current?.render(shown, { histogramAfter: 'tone', fullFrame: cropping, preview, maskOverlay: overlayMask })
      if (h && shown === params) setHistogram(h)
    }, HISTOGRAM_DELAY_MS)
    return () => clearTimeout(t)
  }, [params, compare, ready, cropping, preview, hoverPreset, tool, sourceImg, lutReady, scanView, maskOverlay, maskSel, subject])

  // The scan at a small size, for the Develop tool; RAW files wait for the full decode (the
  // embedded JPEG is already a rendered picture, not the scan's light)
  useEffect(() => {
    setScan(null)
    if (!ready || !sourceImg || rawState === 'loading' || (rawSrc && !isLinear(sourceImg) && rawState !== 'error')) return
    setScan(pipelineRef.current?.analysisImage(512) ?? null)
  }, [ready, sourceImg, rawState, rawSrc])

  // The folder's roll settings
  useEffect(() => {
    let alive = true
    setRoll(null)
    void window.api.loadRoll(dir).then((r) => alive && setRoll(r), () => undefined)
    return () => {
      alive = false
    }
  }, [dir])

  const saveRoll = useCallback(
    (n: Negative): void => {
      if (n.type === 'none' || !n.levels) return
      const next: RollSettings = {
        type: n.type,
        base: n.base,
        levels: n.levels,
        blackClip: n.blackClip,
        whiteClip: n.whiteClip,
        border: n.border,
        reference: file.name,
        levelsFrom: 'reference'
      }
      void window.api.saveRoll(dir, next).then(setRoll, (err: unknown) => console.error('Roll not saved:', err))
    },
    [dir, file.name]
  )
  // RAW: the camera profiles that Adobe software installed for this camera
  const sourceCamera = sourceImg && isLinear(sourceImg) ? sourceImg.camera : null
  const cameraProfiles = useCameraProfiles(sourceCamera)
  const wantedProfile = dcpName((hoverPreset && tool === 'presets' ? hoverPreset.params.profile?.camera : null) ?? params.profile.camera)
  useEffect(() => {
    if (!wantedProfile || !sourceCamera) return
    let alive = true
    void loadCameraProfile(sourceCamera, wantedProfile).then(() => alive && setLutReady(`profile|${wantedProfile}`))
    return () => {
      alive = false
    }
  }, [wantedProfile, sourceCamera])

  // The pipeline renders synchronously: load the photo's LUT (and a hovered preset's) before it is needed
  const wantedLut = (hoverPreset && tool === 'presets' ? hoverPreset.params.profile?.lut : null) ?? params.profile.lut
  useEffect(() => {
    if (!wantedLut) return
    let alive = true
    void loadLut(wantedLut).then(() => alive && setLutReady(wantedLut))
    return () => {
      alive = false
    }
  }, [wantedLut])

  const importLuts = async (): Promise<void> => {
    try {
      const res = await window.api.importLuts()
      await luts.refresh()
      if (!res) return
      setLutMessage(res.skipped.length ? `Not imported: ${res.skipped.join('; ')}` : null)
      const first = res.imported[0]
      if (first) commit({ ...params, profile: { ...params.profile, lut: first.id } }, 'LUT')
    } catch (err) {
      setLutMessage(errorText(err))
    }
  }

  // Any other change (a slider, undo, another preset) ends the Amount of the applied preset
  useEffect(() => {
    if (applied && params !== applied.result) setApplied(null)
  }, [params, applied])

  const presetThumbs = usePresetThumbs(sourceImg, params, shownPresets, tool === 'presets', subject)

  const applyFromPanel = (p: Preset): void => {
    setHoverPreset(null)
    const result = applyPreset(params, p)
    commit(result, `Preset: ${p.name}`)
    setApplied({ preset: p, base: params, amount: 100, result })
  }

  const setPresetAmount = (amount: number, done: boolean): void => {
    if (!applied) return
    const result = applyPresetAmount(applied.base, applied.preset, amount / 100)
    setApplied({ ...applied, amount, result })
    if (done) commit(result, 'Preset Amount')
    else set(result)
  }

  const pickTool = useCallback(
    (next: Tool) => {
      // The crop tool needs the whole frame on screen
      if (next === 'crop') zoom.command('fit')
      if (next !== 'develop') setBasePicking(false)
      setTool(next)
    },
    [zoom.command]
  )
  const toggleCrop = useCallback(() => pickTool(cropping ? 'edit' : 'crop'), [pickTool, cropping])

  const close = useCallback(() => {
    void flush().finally(onClose)
  }, [flush, onClose])

  useEffect(() => setHistoryHandler((cmd) => (cmd === 'undo' ? undo() : redo())), [undo, redo])

  useEffect(() => {
    // Capture phase, so the viewer and grid below never see these keys
    const onDown = (e: KeyboardEvent): void => {
      // The export dialog handles its own keys
      if (exporting) return
      // Masks: Esc stops drawing (not the editor), O shows the overlay, [ ] change the brush size
      if (tool === 'masks' && !isTyping(document.activeElement)) {
        if (e.key === 'Escape' && maskCreate) {
          e.stopPropagation()
          setMaskCreate(null)
          return
        }
        if ((e.key === 'o' || e.key === 'O') && !e.metaKey && !e.ctrlKey) {
          e.stopPropagation()
          autoOverlay.current = false
          setMaskOverlay((v) => !v)
          return
        }
        if (e.key === '[' || e.key === ']') {
          e.stopPropagation()
          setBrush((b) => ({ ...b, size: Math.min(0.3, Math.max(0.005, b.size * (e.key === ']' ? 1.15 : 1 / 1.15))) }))
          return
        }
      }
      if ((picking || targeting || basePicking || wbPicking) && e.key === 'Escape') {
        e.stopPropagation()
        setPicking(false)
        setTargeting(false)
        setBasePicking(false)
        setWbPicking(false)
        setLoupe(null)
        return
      }
      // ⌘U Auto Light, ⌘⇧U Auto white balance (as in Lightroom Classic)
      if (e.code === 'KeyU' && (e.metaKey || e.ctrlKey) && !e.altKey && !isTyping(document.activeElement)) {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) autoKeys.current.wb()
        else autoKeys.current.light()
        return
      }
      if ((e.key === 'e' || e.key === 'E') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        e.stopPropagation()
        if (cropping) setTool('edit')
        setExporting(true)
      } else if (cropping && (e.key === 'Escape' || e.key === 'Enter')) {
        e.stopPropagation()
        setTool('edit')
      } else if (e.key === 'Escape' && (isTyping(document.activeElement) || document.activeElement?.closest('.preset-form'))) {
        // A text field and the preset form handle Esc themselves
      } else if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      } else if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(document.activeElement)) {
        e.stopPropagation()
        toggleCrop()
      } else if ((e.key === 'd' || e.key === 'D') && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(document.activeElement)) {
        e.stopPropagation()
        pickTool('develop')
      } else if ((e.key === 'e' || e.key === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(document.activeElement)) {
        e.stopPropagation()
        pickTool('edit')
      } else if (e.key === 'V' && e.shiftKey && !e.metaKey && !e.ctrlKey && !isTyping(document.activeElement)) {
        e.stopPropagation()
        pickTool('history')
      } else if (e.key === 'W' && e.shiftKey && !e.metaKey && !e.ctrlKey && !isTyping(document.activeElement)) {
        e.stopPropagation()
        pickTool('masks')
      } else if (e.key === 'P' && e.shiftKey && !e.metaKey && !e.ctrlKey && !isTyping(document.activeElement)) {
        e.stopPropagation()
        pickTool('presets')
      } else if (e.key === '\\' && !e.repeat && !isTyping(document.activeElement)) {
        e.stopPropagation()
        setCompare(true)
      }
    }
    const onUp = (e: KeyboardEvent): void => {
      if (e.key === '\\') setCompare(false)
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
    }
  }, [close, cropping, toggleCrop, pickTool, exporting, picking, targeting, basePicking, wbPicking, tool, maskCreate])

  const change = <G extends 'whiteBalance' | 'tone' | 'light' | 'color'>(group: G, key: keyof EditParams[G], value: number): void =>
    set({ ...params, [group]: { ...params[group], [key]: value } })

  // Masks: live changes go through set(); a drag or a click ends with commit() as one undo step
  const setMasks = (list: Mask[]): void => set({ ...params, masks: { list } })
  const addMaskComponent = (c: MaskComponent): void => {
    if (!maskSel) return
    setMasks(params.masks.list.map((m) => (m.id === maskSel ? { ...m, components: [...m.components, c] } : m)))
    setMaskComp(c.id)
    // One drag draws one gradient; the brush keeps painting into its component
    setMaskCreate(null)
  }
  const changeMaskComponent = (c: MaskComponent): void =>
    setMasks(params.masks.list.map((m) => (m.id === maskSel ? { ...m, components: m.components.map((x) => (x.id === c.id ? c : x)) } : m)))

  useEffect(() => setSubjectNote(null), [file.path])

  /** Finds the photo's subject, then adds it to the selected mask, or (mode null) as a new mask */
  const addSubject = async (mode: MaskMode | null): Promise<void> => {
    const target = maskSel
    setMaskCreate(null)
    setSubjectNote(null)
    setSubjectBusy(true)
    try {
      const found = (await loadSubject(subjectUrl(src))).found
      // The user can open another photo while the app looks
      if (pathRef.current !== file.path) return
      if (!found) {
        setSubjectNote('No clear subject found in this photo. Use a brush instead.')
        return
      }
      const now = paramsRef.current
      const c: MaskComponent = { id: newId(), kind: 'subject', mode: mode ?? 'add', invert: false }
      const list = now.masks.list
      if (mode === null) {
        const m: Mask = { id: newId(), name: list.some((x) => x.name === 'Subject') ? `Subject ${list.length + 1}` : 'Subject', visible: true, amount: 100, components: [c], adjust: defaultAdjust() }
        commit({ ...now, masks: { list: [...list, m] } }, 'Subject Mask')
        setMaskSel(m.id)
      } else {
        if (!list.some((m) => m.id === target)) return
        commit({ ...now, masks: { list: list.map((m) => (m.id === target ? { ...m, components: [...m.components, c] } : m)) } }, mode === 'add' ? 'Add Subject' : 'Subtract Subject')
      }
      setMaskComp(c.id)
      if (!maskOverlay) {
        autoOverlay.current = true
        setMaskOverlay(true)
      }
    } catch (err) {
      if (pathRef.current === file.path) setSubjectNote(errorText(err))
    } finally {
      setSubjectBusy(false)
    }
  }

  const resetGroup = (group: keyof EditParams): void => commit({ ...params, [group]: defaultParams()[group] })

  const slider = <G extends 'whiteBalance' | 'tone' | 'light' | 'color'>(
    group: G,
    key: keyof EditParams[G] & string,
    label: string,
    opts: { min: number; max: number; step?: number; format?(v: number): string; track?: string }
  ): React.JSX.Element => (
    <Slider
      key={`${group}.${key}`}
      label={label}
      value={params[group][key] as number}
      {...opts}
      onChange={(v) => change(group, key, v)}
      onCommit={() => commit()}
      onReset={() => commit({ ...params, [group]: { ...params[group], [key]: 0 } })}
    />
  )

  /**
   * Auto noise reduction: measures the noise on a full-size square from the middle of the photo
   * (the proxy has too little noise to judge), with the edits that come before the denoise pass,
   * and sets Luminance and Color from it. A RAW file needs its full-size decode, which can take a few seconds.
   */
  const autoNoise = async (): Promise<void> => {
    const path = file.path
    setDenoiseBusy(true)
    setDenoiseError(null)
    let pipeline: EditPipeline | null = null
    try {
      // The patch of a RAW file is a linear decode, not an image
      const patch = await (file.kind === 'raw' ? loadLinear : loadSource)(patchUrl(file))
      pipeline = new EditPipeline(document.createElement('canvas'))
      pipeline.setSource(patch)
      const sigma = pipeline.noiseSigma(paramsRef.current)
      if (!sigma) throw new Error('This computer’s GPU cannot run noise reduction.')
      // Another photo opened while this one was measured
      if (pathRef.current !== path) return
      const now = paramsRef.current
      commit({ ...now, detail: { ...now.detail, ...autoDenoise(sigma) } }, 'Auto Noise Reduction')
    } catch (err) {
      console.error('Auto noise reduction failed:', err)
      setDenoiseError(err instanceof Error ? err.message : String(err))
    } finally {
      pipeline?.dispose()
      setDenoiseBusy(false)
    }
  }

  // Stable, so the export dialog takes its preview once
  const capturePreview = useCallback(() => captureThumb(canvasRef.current, 640), [])

  const takeSnapshot = (): void => {
    commit()
    snapshotCount.current += 1
    const n = snapshotCount.current
    setSnapshots((all) => [...all, { id: n, name: `Snapshot ${n}`, params: edits.params, thumb: captureThumb(canvasRef.current) }])
  }

  const [fw, fh] = frameSize(srcSize[0], srcSize[1], params.geometry.rotate)
  const geo = params.geometry
  const setAspect = (value: number | null): void => {
    const aspect = value === 0 ? fw / fh : value
    commit({ ...params, geometry: { ...geo, aspect, crop: aspect ? fitAspect(geo.crop, aspect, fw, fh) : geo.crop } }, 'Aspect Ratio')
  }
  const aspectLabel = (() => {
    if (geo.aspect === null) return 'Free'
    if (Math.abs(geo.aspect - fw / fh) < 0.001) return 'Original'
    const a = geo.aspect >= 1 ? geo.aspect : 1 / geo.aspect
    return ASPECTS.find((x) => x.value && Math.abs(x.value - a) < 0.001)?.label ?? 'Free'
  })()

  /**
   * The photo's color under the pointer, as it enters `pass`: the color stage by default (what Point
   * Color and the mixer compare), the develop stage for the White Balance eyedropper
   */
  const colorAt = (clientX: number, clientY: number, pass = 'color'): [number, number, number] | null => {
    const canvas = canvasRef.current
    const pipeline = pipelineRef.current
    if (!canvas || !pipeline) return null
    const r = canvas.getBoundingClientRect()
    const tx = (clientX - r.left) / r.width
    const ty = (clientY - r.top) / r.height
    if (tx < 0 || tx > 1 || ty < 0 || ty > 1) return null
    const [u, v] = outputToSource(srcSize[0], srcSize[1], params.geometry, tx, ty, cropping)
    return pipeline.sample(params, pass, u, v, { fullFrame: cropping })
  }

  /**
   * Targeted adjustment: the color under the pointer belongs to one or two mixer ranges; dragging
   * up raises (down lowers) the chosen value of both, in proportion to their weights.
   */
  const startTarget = (clientX: number, clientY: number): void => {
    const color = colorAt(clientX, clientY)
    if (!color) return
    const { a, b, wa, wb } = mixWeights(color)
    if (wa + wb < 0.05) return
    setMixerFocus(wa >= wb ? a : b)
    const start = params
    const total = wa + wb
    const prop = targetProp
    const clamp = (v: number): number => Math.round(Math.min(100, Math.max(-100, v)))
    const onMove = (ev: PointerEvent): void => {
      const delta = (clientY - ev.clientY) * 0.5
      const m = start.colorMixer
      set({
        ...start,
        colorMixer: {
          ...m,
          [a]: { ...m[a], [prop]: clamp(m[a][prop] + (delta * wa) / total) },
          [b]: { ...m[b], [prop]: clamp(m[b][prop] + (delta * wb) / total) }
        }
      })
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      commit(undefined, 'Targeted Adjustment')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** Point Color eyedropper: reads the photo under the pointer as it enters the color stage */
  const pickColorAt = (clientX: number, clientY: number): void => {
    const color = colorAt(clientX, clientY)
    if (!color) return
    const round4 = (n: number): number => Math.round(n * 10000) / 10000
    const points = [
      ...params.pointColor.points,
      { color: color.map(round4) as [number, number, number], hue: 0, saturation: 0, luminance: 0, range: 50 }
    ]
    commit({ ...params, pointColor: { points } }, 'Add Point Color')
    setPointIndex(points.length - 1)
    setPicking(false)
  }

  /** The develop pass's matrix for a white balance, with the rest of the photo's edits */
  const matrixFor = (wb: WhiteBalance) => pipelineRef.current!.whiteMatrix({ ...params, whiteBalance: wb })

  /** Samples of the cropped frame as it enters `pass`, with these edits */
  const frameBefore = (p: EditParams, pass: string): FrameSamples | null => {
    const img = pipelineRef.current?.pixelsBefore(p, pass)
    const s = img ? frameSamples(img, srcSize[0], srcSize[1], p.geometry) : null
    return s?.rgb.length ? s : null
  }

  /** Auto Light: Exposure, Contrast, Highlights, Shadows, Whites and Blacks from the photo (Brightness stays) */
  const runAutoLight = (): void => {
    const s = frameBefore({ ...params, tone: { ...params.tone, exposure: 0 } }, 'tone')
    if (!s) return
    const a = autoLight(s)
    commit({ ...params, tone: { ...params.tone, ...a.tone }, light: a.light }, 'Auto Light')
  }

  /** Auto white balance; remembered, so the White Balance dropdown shows "Auto" while it is unchanged */
  const findAutoWb = (): { wb: WhiteBalance; samples: Float32Array } | null => {
    const samples = frameBefore(params, 'develop')?.rgb
    if (!samples || !pipelineRef.current) return null
    const wb = autoWhiteBalance(samples, { temperature: 0, tint: 0 }, matrixFor)
    autoWb.current = { ...wb, path: file.path }
    return { wb, samples }
  }

  const runAutoWb = (): void => {
    const found = findAutoWb()
    if (found) commit({ ...params, whiteBalance: found.wb }, 'White Balance: Auto')
  }

  /** Auto Color: auto white balance, and a little Vibrance for a dull photo */
  const runAutoColor = (): void => {
    const found = findAutoWb()
    if (!found) return
    const vibrance = autoVibrance(found.samples, matrixFor(found.wb))
    commit({ ...params, whiteBalance: found.wb, color: { ...params.color, vibrance } }, 'Auto Color')
  }

  /** White Balance eyedropper: the clicked color becomes neutral grey */
  const pickWbAt = (clientX: number, clientY: number): void => {
    const color = colorAt(clientX, clientY, 'develop')
    if (!color || !pipelineRef.current) return
    setWbPicking(false)
    commit({ ...params, whiteBalance: neutralize(color, matrixFor) }, 'White Balance Selector')
  }

  const wb = params.whiteBalance
  const wbMode =
    wb.temperature === 0 && wb.tint === 0
      ? 'shot'
      : autoWb.current?.path === file.path && autoWb.current.temperature === wb.temperature && autoWb.current.tint === wb.tint
        ? 'auto'
        : 'custom'

  // Shortcuts call the newest version (the key handler below is not made again on every edit)
  const autoKeys = useRef({ light: runAutoLight, wb: runAutoWb })
  autoKeys.current = { light: runAutoLight, wb: runAutoWb }

  // Only one tool works on the photo's colors at a time
  useEffect(() => {
    if (picking || targeting || basePicking) setWbPicking(false)
  }, [picking, targeting, basePicking])

  /** The scan under the pointer: a 9 × 9 pixel average of the small scan, and whether that area is even */
  const scanAt = (clientX: number, clientY: number): { color: [number, number, number]; even: boolean } | null => {
    const canvas = canvasRef.current
    if (!canvas || !scan) return null
    const r = canvas.getBoundingClientRect()
    const tx = (clientX - r.left) / r.width
    const ty = (clientY - r.top) / r.height
    if (tx < 0 || tx > 1 || ty < 0 || ty > 1) return null
    const [u, v] = outputToSource(srcSize[0], srcSize[1], params.geometry, tx, ty, cropping)
    return sampleArea(scan, u, v)
  }

  /** A scan colour as the screen shows the plain scan (RAW: through the camera's colour matrix, as shot) */
  const swatch = (rgb: [number, number, number]): string =>
    cssOfScan(sourceImg && isLinear(sourceImg) ? (applyMatrix(rawColorMatrix(sourceImg.color, 0, 0), rgb).map((v) => v * Math.pow(2, sourceImg.baseline)) as [number, number, number]) : rgb)

  /** Film base eyedropper: the clear film's colour becomes the base, and the levels follow it */
  const pickBaseAt = (clientX: number, clientY: number): void => {
    const hit = scanAt(clientX, clientY)
    if (!hit || !scan) return
    setPickNote(hit.even ? null : 'That area was not even (image, dust or an edge?). Pick a clean part of the border if the colours look wrong.')
    const n = { ...params.negative, base: hit.color }
    const levels = measureLevelsFor(n)
    const next = { ...n, levels }
    commit({ ...params, negative: next }, 'Film Base')
    if (next.roll) saveRoll(next)
    setBasePicking(false)
    setLoupe(null)
  }

  const measureLevelsFor = (n: Negative): Negative['levels'] => (scan ? measureLevels(scan, n) : n.levels)

  // The loupe shows the screen around the pointer, magnified
  useEffect(() => {
    const out = loupeRef.current
    const canvas = canvasRef.current
    if (!loupe || !out || !canvas) return
    const r = canvas.getBoundingClientRect()
    const k = canvas.width / r.width
    const size = 24 * k
    const ctx = out.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#111'
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.drawImage(canvas, (loupe.x - r.left) * k - size / 2, (loupe.y - r.top) * k - size / 2, size, size, 0, 0, out.width, out.height)
  }, [loupe])

  const isDefaultGroup = (g: keyof EditParams): boolean => JSON.stringify(params[g]) === JSON.stringify(defaultParams()[g])

  return (
    <div className="editor" ref={setRoot} role="dialog" aria-label={`Edit ${file.name}`}>
      <header className="editor-bar">
        <button className="bar-icon" onClick={close} aria-label="Back" title="Back to the viewer (Esc)">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M19 12H5" />
            <path d="m11 6-6 6 6 6" />
          </svg>
        </button>
        <h2 title={file.name}>{file.name}</h2>
        <SaveBadge status={edits.status} error={edits.error} />
        {rawState === 'loading' && <span className="save-badge muted">Decoding RAW…</span>}
        {rawState === 'error' && (
          <span className="save-badge error-text" title="The editor shows the camera's embedded JPEG instead">
            RAW decode failed
          </span>
        )}
        <div className="spacer" />
        <button className="bar-icon" disabled={!edits.canUndo} onClick={undo} aria-label="Undo" title={`Undo (${mod}Z)`}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
          </svg>
        </button>
        <button className="bar-icon" disabled={!edits.canRedo} onClick={redo} aria-label="Redo" title={`Redo (${mod}⇧Z)`}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m15 14 5-5-5-5" />
            <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
          </svg>
        </button>
        {isConverting(params.negative) && (
          <button
            className={showScan ? 'active' : undefined}
            aria-pressed={showScan}
            onClick={() => setShowScan(!showScan)}
            title="Show the scan as it is, without the conversion"
          >
            Negative
          </button>
        )}
        <button
          className={compare ? 'active' : undefined}
          onPointerDown={() => setCompare(true)}
          onPointerUp={() => setCompare(false)}
          onPointerLeave={() => setCompare(false)}
          title="Hold to see the original (or hold \)"
        >
          Before
        </button>
        <button onClick={() => (cropping && setTool('edit'), setExporting(true))} title={`Export (${mod}E)`}>
          Export…
        </button>
        <button
          disabled={sameParams(params, defaultParams())}
          onClick={() => commit(defaultParams(), 'Reset All')}
          title="Reset all edits (you can undo this)"
        >
          Reset all
        </button>
      </header>

      <div className="editor-body">
        <div
          className={['edit-stage', cropping && 'cropping', (picking || basePicking || wbPicking) && 'picking', targeting && 'targeting'].filter(Boolean).join(' ')}
          ref={holderRef}
          {...(ready && !cropping ? zoom.handlers : {})}
          onPointerDownCapture={(e) => {
            // With the eyedropper or the targeted adjustment on, the pointer works on colors, not on panning
            if ((!picking && !targeting && !basePicking && !wbPicking) || e.button !== 0) return
            e.stopPropagation()
            e.preventDefault()
            if (wbPicking) pickWbAt(e.clientX, e.clientY)
            else if (basePicking) pickBaseAt(e.clientX, e.clientY)
            else if (picking) pickColorAt(e.clientX, e.clientY)
            else startTarget(e.clientX, e.clientY)
          }}
          onPointerMove={(e) => {
            if (!basePicking) return
            const hit = scanAt(e.clientX, e.clientY)
            setLoupe(hit ? { x: e.clientX, y: e.clientY, ...hit } : null)
          }}
          onPointerLeave={() => setLoupe(null)}
        >
          {wbPicking && ready && (
            <div className="base-pick-hint">
              Click a part of the photo that should be neutral grey or white. <span className="muted">Esc to stop</span>
            </div>
          )}
          {basePicking && ready && (
            <div className="base-pick-hint">
              Click the clear film between frames or at the edge. <span className="muted">Esc to stop</span>
            </div>
          )}
          {basePicking && loupe && holderRef.current && (
            <div
              className="base-loupe"
              style={{
                left: Math.min(loupe.x - holderRef.current.getBoundingClientRect().left + 24, holderRef.current.clientWidth - 200),
                top: Math.max(8, loupe.y - holderRef.current.getBoundingClientRect().top - 80)
              }}
            >
              <canvas ref={loupeRef} width={168} height={96} />
              <div className="base-loupe-row">
                <span className="negative-swatch" style={{ background: swatch(loupe.color) }} />
                <span>
                  <strong>Film base</strong>
                  <span className="negative-rgb">
                    <span className="r">{loupe.color[0].toFixed(2)}</span> <span className="g">{loupe.color[1].toFixed(2)}</span>{' '}
                    <span className="b">{loupe.color[2].toFixed(2)}</span>
                  </span>
                </span>
              </div>
              <div className={loupe.even ? 'base-loupe-check ok' : 'base-loupe-check'}>{loupe.even ? 'Even area · 9 × 9 px average' : 'Not even: image, dust or an edge'}</div>
            </div>
          )}
          {scanView && <span className="compare-tag">Negative</span>}
          {ready && tool === 'develop' && !compare && params.negative.type !== 'none' && (
            <BorderOverlay canvas={canvasRef.current} holder={holderRef.current} src={srcSize} geometry={params.geometry} border={params.negative.border} />
          )}
          {ready && tool === 'masks' && !compare && (
            <MaskOverlay
              canvas={canvasRef.current}
              holder={holderRef.current}
              src={srcSize}
              geometry={params.geometry}
              masks={params.masks.list}
              subjectCentre={subject?.centre ?? [0.5, 0.5]}
              selected={maskSel}
              component={maskComp}
              create={maskCreate}
              brush={brush}
              erase={altDown}
              onSelect={(m, c) => {
                setMaskSel(m)
                setMaskComp(c)
                setMaskCreate(null)
              }}
              onCreated={addMaskComponent}
              onChange={changeMaskComponent}
              onCommit={(label) => commit(undefined, label)}
            />
          )}
          {ready && cropping && (
            <CropOverlay
              canvas={canvasRef.current}
              holder={holderRef.current}
              crop={geo.crop}
              aspect={geo.aspect}
              frame={[fw, fh]}
              onChange={(crop) => set({ ...params, geometry: { ...geo, crop } })}
              onCommit={() => commit(undefined, 'Crop')}
            />
          )}
          {!ready && !glError && <p className="muted edit-msg">Loading…</p>}
          {glError && <p className="error edit-msg">{glError}</p>}
          {compare && ready && <span className="compare-tag">Before</span>}
          {ready && zoom.actual !== null && (
            <div className="zoom-bar" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <button className="icon" aria-label="Zoom out" disabled={!zoom.zoomed} onClick={() => zoom.command('out')}>
                −
              </button>
              <button className="icon pct" title={`Actual size (${mod}0)`} onClick={() => zoom.command('actual')}>
                {Math.round(zoom.actual * 100)}%
              </button>
              <button className="icon" aria-label="Zoom in" onClick={() => zoom.command('in')}>
                +
              </button>
              <button className="icon" disabled={!zoom.zoomed} title={`Zoom to fit (${mod}9)`} onClick={() => zoom.command('fit')}>
                Fit
              </button>
            </div>
          )}
        </div>

        <aside className="edit-panel" ref={setPanel}>
          <h2 className="edit-panel-title">{TOOLS.find((t) => t.id === tool)!.label}</h2>

          {tool === 'develop' && (
            <NegativePanel
              params={params}
              set={set}
              commit={commit}
              scan={scan}
              stock={stock}
              roll={roll}
              onRollSave={saveRoll}
              picking={basePicking}
              onPick={(on) => {
                setBasePicking(on)
                setPicking(false)
                setTargeting(false)
                setLoupe(null)
              }}
              pickNote={pickNote}
              onOpenSheet={() => setSheetOpen(true)}
              swatch={swatch}
            />
          )}

          {tool === 'crop' && (
            <Section title="Crop & Rotate" onReset={isDefaultGroup('geometry') ? undefined : () => resetGroup('geometry')}>
              <div className="crop-tools">
                <select
                  value={aspectLabel}
                  onChange={(e) => setAspect(ASPECTS.find((a) => a.label === e.target.value)?.value ?? null)}
                  aria-label="Crop aspect ratio"
                >
                  {ASPECTS.map((a) => (
                    <option key={a.label}>{a.label}</option>
                  ))}
                </select>
                <button
                  className="icon"
                  disabled={geo.aspect === null || Math.abs(geo.aspect - 1) < 0.001}
                  onClick={() => {
                    const aspect = 1 / geo.aspect!
                    commit({ ...params, geometry: { ...geo, aspect, crop: fitAspect(geo.crop, aspect, fw, fh) } }, 'Aspect Ratio')
                  }}
                  title="Swap portrait / landscape"
                  aria-label="Swap portrait / landscape"
                >
                  ⇄
                </button>
              </div>
              <div className="crop-tools">
                <button className="icon" onClick={() => commit({ ...params, geometry: rotateGeometry(geo, -1) }, 'Rotate Left')} title="Rotate left" aria-label="Rotate left">
                  ↺
                </button>
                <button className="icon" onClick={() => commit({ ...params, geometry: rotateGeometry(geo, 1) }, 'Rotate Right')} title="Rotate right" aria-label="Rotate right">
                  ↻
                </button>
                <button className={geo.flipH ? 'icon active' : 'icon'} onClick={() => commit({ ...params, geometry: flipGeometry(geo, 'h') }, 'Flip Horizontal')} title="Flip left–right" aria-label="Flip left–right">
                  ⇋
                </button>
                <button className={geo.flipV ? 'icon active' : 'icon'} onClick={() => commit({ ...params, geometry: flipGeometry(geo, 'v') }, 'Flip Vertical')} title="Flip top–bottom" aria-label="Flip top–bottom">
                  ⇵
                </button>
              </div>
              <Slider
                label="Straighten"
                value={geo.straighten}
                min={-45}
                max={45}
                step={0.1}
                format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}°`}
                onChange={(v) => set({ ...params, geometry: { ...geo, straighten: v } })}
                onCommit={() => commit()}
                onReset={() => commit({ ...params, geometry: { ...geo, straighten: 0 } })}
              />
              {(['vertical', 'horizontal'] as const).map((axis) => (
                <Slider
                  key={axis}
                  label={axis === 'vertical' ? 'Vertical' : 'Horizontal'}
                  value={geo[axis]}
                  min={-100}
                  max={100}
                  format={signed}
                  onChange={(v) => set({ ...params, geometry: { ...geo, [axis]: v } })}
                  onCommit={() => commit()}
                  onReset={() => commit({ ...params, geometry: { ...geo, [axis]: 0 } })}
                />
              ))}
            </Section>
          )}

          {tool === 'edit' && (
            <>
              {/* Grouped like Lightroom's Edit panel: Profile, Light, Color, Effects, Detail (Optics later); geometry is in the Crop tool */}
              <Section title="Profile" onReset={isDefaultGroup('profile') ? undefined : () => resetGroup('profile')}>
                {file.kind === 'raw' && (
                  <label
                    className="profile-row"
                    title="Darkroom: the camera's color matrix plus a base tone curve (Linear: no curve). Adobe and Camera Matching: camera profiles installed by Lightroom, Camera Raw or the free Adobe DNG Converter."
                  >
                    <span>Camera</span>
                    <select
                      value={params.profile.camera}
                      onChange={(e) => commit({ ...params, profile: { ...params.profile, camera: e.target.value as CameraProfile } }, 'Camera Profile')}
                    >
                      <optgroup label="Darkroom">
                        {CAMERA_PROFILES.map((c) => (
                          <option key={c} value={c}>
                            {c === 'color' ? 'Color' : c === 'neutral' ? 'Neutral' : 'Linear'}
                          </option>
                        ))}
                      </optgroup>
                      {(['Adobe', 'Camera Matching', 'Custom'] as const).map((group) => {
                        const items = cameraProfiles.filter((p) => p.group === group)
                        return (
                          items.length > 0 && (
                            <optgroup key={group} label={group}>
                              {items.map((p) => (
                                <option key={p.name} value={`dcp:${p.name}`}>
                                  {p.name}
                                </option>
                              ))}
                            </optgroup>
                          )
                        )
                      })}
                      {dcpName(params.profile.camera) && !cameraProfiles.some((p) => `dcp:${p.name}` === params.profile.camera) && (
                        <option value={params.profile.camera}>{dcpName(params.profile.camera)} (not installed: shows Color)</option>
                      )}
                    </select>
                  </label>
                )}
                <label className="profile-row" title="A 3D LUT (.cube), like a creative profile">
                  <span>LUT</span>
                  <select
                    value={params.profile.lut ?? ''}
                    onChange={(e) => {
                      const v = e.target.value
                      if (v === '__import') void importLuts()
                      else if (v === '__folder') void window.api.revealLuts()
                      else commit({ ...params, profile: { ...params.profile, lut: v || null } }, 'LUT')
                    }}
                  >
                    <option value="">None</option>
                    {params.profile.lut && !luts.luts.some((l) => l.id === params.profile.lut) && (
                      <option value={params.profile.lut}>{params.profile.lut} (missing)</option>
                    )}
                    {luts.luts.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                    <option disabled>──────────</option>
                    <option value="__import">Import .cube…</option>
                    <option value="__folder">Show LUT Folder</option>
                  </select>
                </label>
                {params.profile.lut && (
                  <Slider
                    label="Amount"
                    value={params.profile.lutAmount}
                    min={0}
                    max={200}
                    title="How strongly the LUT is applied: 100 = as made, 200 = twice its change"
                    onChange={(v) => set({ ...params, profile: { ...params.profile, lutAmount: v } })}
                    onCommit={() => commit()}
                    onReset={() => commit({ ...params, profile: { ...params.profile, lutAmount: 100 } })}
                  />
                )}
                {lutMessage && <p className="error-text small">{lutMessage}</p>}
              </Section>

              <Section
                title="Light"
                actions={
                  <button className="link small no-drag" onClick={runAutoLight} disabled={!ready} title={`Auto Light: exposure, contrast and tones from the photo (${mod}U)`}>
                    Auto
                  </button>
                }
                onReset={
                  isDefaultGroup('tone') && isDefaultGroup('light')
                    ? undefined
                    : () => commit({ ...params, tone: defaultParams().tone, light: defaultParams().light }, 'Reset Light')
                }
              >
                {slider('tone', 'exposure', 'Exposure', {
                  min: -5,
                  max: 5,
                  step: 0.05,
                  format: (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`
                })}
                {slider('tone', 'contrast', 'Contrast', { min: -100, max: 100, format: signed })}
                {slider('light', 'highlights', 'Highlights', { min: -100, max: 100, format: signed })}
                {slider('light', 'shadows', 'Shadows', { min: -100, max: 100, format: signed })}
                {slider('light', 'whites', 'Whites', { min: -100, max: 100, format: signed })}
                {slider('light', 'blacks', 'Blacks', { min: -100, max: 100, format: signed })}
                {slider('tone', 'brightness', 'Brightness', { min: -100, max: 100, format: signed })}
                <SubSection title="Curve" onReset={isDefaultGroup('curves') ? undefined : () => resetGroup('curves')}>
                  <CurveEditor
                    curves={params.curves}
                    histogram={histogram}
                    onChange={(curves) => set({ ...params, curves })}
                    onCommit={(curves) => commit(curves ? { ...params, curves } : undefined)}
                  />
                </SubSection>
              </Section>

              <Section
                title="Color"
                actions={
                  <button className="link small no-drag" onClick={runAutoColor} disabled={!ready} title="Auto Color: white balance and vibrance from the photo">
                    Auto
                  </button>
                }
                onReset={
                  isDefaultGroup('whiteBalance') && isDefaultGroup('color')
                    ? undefined
                    : () => commit({ ...params, whiteBalance: defaultParams().whiteBalance, color: defaultParams().color }, 'Reset Color')
                }
              >
                <div className="wb-row">
                  <span className="sub-label">White Balance</span>
                  <select
                    value={wbMode}
                    disabled={!ready}
                    onChange={(e) => {
                      if (e.target.value === 'shot') commit({ ...params, whiteBalance: { temperature: 0, tint: 0 } }, 'White Balance: Original')
                      else if (e.target.value === 'auto') runAutoWb()
                    }}
                    aria-label="White balance"
                  >
                    <option value="shot">Original</option>
                    <option value="auto">Auto</option>
                    {wbMode === 'custom' && <option value="custom">Custom</option>}
                  </select>
                  <button
                    className={wbPicking ? 'target-tool active' : 'target-tool'}
                    disabled={!ready}
                    onClick={() => {
                      setWbPicking(!wbPicking)
                      setPicking(false)
                      setTargeting(false)
                      setBasePicking(false)
                    }}
                    aria-pressed={wbPicking}
                    aria-label="White balance selector"
                    title={wbPicking ? 'Click a neutral part of the photo (Esc to stop)' : 'White balance selector: click a part of the photo that should be neutral'}
                  >
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="m14.5 6.5 3 3" />
                      <path d="M16 3.5a2.1 2.1 0 0 1 3 3l-2 2-3-3z" />
                      <path d="M14 8 6 16l-1.5 3.5L8 18l8-8" />
                    </svg>
                  </button>
                </div>
                {slider('whiteBalance', 'temperature', 'Temperature', { min: -100, max: 100, format: signed, track: 'temp' })}
                {slider('whiteBalance', 'tint', 'Tint', { min: -100, max: 100, format: signed, track: 'tint' })}
                {slider('color', 'vibrance', 'Vibrance', { min: -100, max: 100, format: signed })}
                {slider('color', 'saturation', 'Saturation', { min: -100, max: 100, format: signed })}
                <SubSection
                  title="Color Mixer"
                  onReset={
                    isDefaultGroup('colorMixer') && isDefaultGroup('pointColor')
                      ? undefined
                      : () => commit({ ...params, colorMixer: defaultParams().colorMixer, pointColor: defaultParams().pointColor }, 'Reset Color Mixer')
                  }
                >
                  <div className="mixer-mode" role="tablist" aria-label="Color Mixer mode">
                    {(['mixer', 'point'] as const).map((m) => (
                      <button
                        key={m}
                        role="tab"
                        aria-selected={mixerTab === m}
                        className={mixerTab === m ? 'mixer-mode-tab active' : 'mixer-mode-tab'}
                        onClick={() => {
                          setMixerTab(m)
                          setPicking(false)
                          setTargeting(false)
                        }}
                      >
                        {m === 'mixer' ? 'Mixer' : 'Point Color'}
                        {(m === 'mixer' ? !isDefaultGroup('colorMixer') : params.pointColor.points.length > 0) && (
                          <span className="mixer-dot" aria-hidden />
                        )}
                      </button>
                    ))}
                  </div>
                  {mixerTab === 'mixer' ? (
                    <div
                      className="mixer-body"
                      onPointerDownCapture={(e) => (e.target as Element).closest('.slider') && setSliderDrag('mixer')}
                    >
                      <div className="target-row">
                        <button
                          className={targeting ? 'target-tool active' : 'target-tool'}
                          onClick={() => {
                            setTargeting(!targeting)
                            setPicking(false)
                          }}
                          aria-pressed={targeting}
                          aria-label="Targeted adjustment"
                          title={targeting ? 'Drag up or down on the photo (Esc to stop)' : 'Targeted adjustment: drag on the photo to change the color under the pointer'}
                        >
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
                            <circle cx="12" cy="12" r="7" />
                            <circle cx="12" cy="12" r="2" />
                            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
                          </svg>
                        </button>
                        <select
                          value={targetProp}
                          onChange={(e) => setTargetProp(e.target.value as typeof targetProp)}
                          aria-label="Value the targeted adjustment changes"
                        >
                          <option value="hue">Hue</option>
                          <option value="saturation">Saturation</option>
                          <option value="luminance">Luminance</option>
                        </select>
                        {targeting && <span className="muted small">Drag on the photo</span>}
                      </div>
                      <ColorMixer
                        mixer={params.colorMixer}
                        focus={mixerFocus}
                        onRangeChange={setMixerRange}
                        onChange={(colorMixer) => set({ ...params, colorMixer })}
                        onCommit={(colorMixer) => commit(colorMixer ? { ...params, colorMixer } : undefined)}
                      />
                    </div>
                  ) : (
                    <div onPointerDownCapture={(e) => (e.target as Element).closest('.slider') && setSliderDrag('point')}>
                    <PointColor
                      points={params.pointColor.points}
                      selected={Math.min(pointIndex, Math.max(0, params.pointColor.points.length - 1))}
                      onSelect={setPointIndex}
                      picking={picking}
                      onPick={setPicking}
                      onChange={(points) => set({ ...params, pointColor: { points } })}
                      onCommit={(points, label) => commit(points ? { ...params, pointColor: { points } } : undefined, label)}
                    />
                    </div>
                  )}
                </SubSection>
                <SubSection title="Color Grading" onReset={isDefaultGroup('colorBalance') ? undefined : () => resetGroup('colorBalance')}>
                  <ColorGrading
                    grading={params.colorBalance}
                    onChange={(colorBalance) => set({ ...params, colorBalance })}
                    onCommit={(colorBalance) => commit(colorBalance ? { ...params, colorBalance } : undefined)}
                  />
                </SubSection>
              </Section>

              <Section title="Effects" onReset={isDefaultGroup('effects') ? undefined : () => resetGroup('effects')}>
                {(['grain', 'vignette'] as const).map((kind) => {
                  const fx = params.effects[kind] as Record<string, number>
                  const def = defaultEffects()[kind] as Record<string, number>
                  const rows: [string, string, number, number][] =
                    kind === 'grain'
                      ? [['amount', 'Amount', 0, 100], ['size', 'Size', 0, 100], ['roughness', 'Roughness', 0, 100]]
                      : [['amount', 'Amount', -100, 100], ['midpoint', 'Midpoint', 0, 100], ['feather', 'Feather', 0, 100], ['roundness', 'Roundness', -100, 100]]
                  const withValue = (key: string, v: number): EditParams => ({
                    ...params,
                    effects: { ...params.effects, [kind]: { ...params.effects[kind], [key]: v } }
                  })
                  const title = kind === 'grain' ? 'Grain' : 'Vignette'
                  const isDefault = rows.every(([key]) => fx[key] === def[key])
                  return (
                    <div className="effect-group" key={kind}>
                      <div className="wheel-head effect-head">
                        {title}
                        {/* Always rendered so the head keeps its height; hidden when the group is default */}
                        <button
                          className={isDefault ? 'link small concealed' : 'link small'}
                          onClick={() => commit({ ...params, effects: { ...params.effects, [kind]: defaultEffects()[kind] } }, `Reset ${title}`)}
                          disabled={isDefault}
                          tabIndex={isDefault ? -1 : undefined}
                          aria-hidden={isDefault}
                        >
                          Reset
                        </button>
                      </div>
                      {rows.map(([key, name, min, max]) => (
                        <Slider
                          key={key}
                          label={name}
                          value={fx[key]}
                          min={min}
                          max={max}
                          format={min < 0 ? signed : undefined}
                          onChange={(v) => set(withValue(key, v))}
                          onCommit={() => commit()}
                          onReset={() => commit(withValue(key, def[key]))}
                        />
                      ))}
                    </div>
                  )
                })}
              </Section>

              {/* Lightroom's Detail panel, Noise Reduction part: each Detail / Contrast / Smoothness works only while its main slider is above 0 */}
              <Section title="Detail" onReset={isDefaultGroup('detail') ? undefined : () => resetGroup('detail')}>
                <div className="wheel-head effect-head">
                  Noise Reduction
                  <button
                    className="link small"
                    onClick={() => void autoNoise()}
                    disabled={denoiseBusy}
                    title="Set Luminance and Color from the noise measured in the middle of the full-size photo"
                  >
                    {denoiseBusy ? 'Measuring…' : 'Auto'}
                  </button>
                </div>
                {denoiseError && <p className="muted small point-hint">{denoiseError}</p>}
                {(
                  [
                    ['luminance', 'Luminance', null, 'Removes grain (luminance noise)'],
                    ['luminanceDetail', 'Detail', 'luminance', 'Higher keeps more fine detail, and some noise'],
                    ['luminanceContrast', 'Contrast', 'luminance', 'Higher keeps more contrast in larger shapes; can leave blotches'],
                    ['color', 'Color', null, 'Removes color speckles (color noise)'],
                    ['colorDetail', 'Detail', 'color', 'Higher keeps thin color edges; lower can make colors bleed'],
                    ['smoothness', 'Smoothness', 'color', 'Higher also removes large, soft color blotches']
                  ] as const
                ).map(([key, label, main, title]) => {
                  const withValue = (v: number): EditParams => ({ ...params, detail: { ...params.detail, [key]: v } })
                  return (
                    <Slider
                      key={key}
                      label={label}
                      title={title}
                      value={params.detail[key]}
                      min={0}
                      max={100}
                      disabled={main !== null && params.detail[main] === 0}
                      onChange={(v) => set(withValue(v))}
                      onCommit={() => commit()}
                      onReset={() => commit(withValue(defaultDetail()[key]))}
                    />
                  )
                })}
              </Section>
            </>
          )}

          {tool === 'masks' && (
            <Section title="Masks">
              <MasksPanel
                masks={params.masks.list}
                selected={maskSel}
                component={maskComp}
                create={maskCreate}
                overlay={maskOverlay}
                brush={brush}
                subjectBusy={subjectBusy}
                subjectNote={subjectNote}
                onSubject={(mode) => void addSubject(mode)}
                onChange={(list) => {
                  if (autoOverlay.current) setMaskOverlay(false)
                  autoOverlay.current = false
                  setMasks(list)
                }}
                onCommit={(list, label) => commit(list ? { ...params, masks: { list } } : undefined, label)}
                onSelect={(m, c) => {
                  setMaskSel(m)
                  setMaskComp(c)
                }}
                onCreate={setMaskCreate}
                onOverlay={(on) => {
                  autoOverlay.current = false
                  setMaskOverlay(on)
                }}
                onBrush={setBrush}
              />
            </Section>
          )}

          {tool === 'presets' && (
            <Section title="Presets">
              <PresetPanel
                params={params}
                presets={presets.presets}
                refresh={presets.refresh}
                onHover={setHoverPreset}
                onApply={applyFromPanel}
                thumbs={presetThumbs}
                onShown={setShownPresets}
                applied={applied && { id: applied.preset.id, name: applied.preset.name, amount: applied.amount }}
                onAmount={setPresetAmount}
              />
              {presets.error && <p className="error-text small">{presets.error}</p>}
            </Section>
          )}

          {/* Always rendered: a floating History stays on screen whichever tool is open */}
          <Section title="History" detach={{ host: root, dock: panel }} hidden={tool !== 'history'} onDock={() => setTool('history')}>
            <HistoryPanel
              original={{ name: file.name, thumb: originalThumbUrl(file), params: edits.original }}
              snapshots={snapshots}
              history={edits.history}
              index={edits.historyIndex}
              onGoTo={edits.goTo}
              onApply={(p, label) => commit(p, label)}
              onSnapshot={takeSnapshot}
              onDeleteSnapshot={(id) => setSnapshots((all) => all.filter((x) => x.id !== id))}
            />
          </Section>
        </aside>

        <nav className="tool-rail" aria-label="Tools">
          {TOOLS.map((t) => {
            const changed =
              t.id === 'edit'
                ? EDIT_GROUPS.some((g) => !isDefaultGroup(g))
                : t.id === 'develop'
                  ? params.negative.type !== 'none'
                  : t.id === 'masks'
                    ? params.masks.list.some((m) => m.components.length > 0)
                    : t.id === 'crop' && !isDefaultGroup('geometry')
            return (
              <button
                key={t.id}
                className={tool === t.id ? 'tool active' : 'tool'}
                onClick={() => pickTool(t.id)}
                aria-pressed={tool === t.id}
                aria-label={t.label}
                title={`${t.label} (${t.key})`}
              >
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  {t.icon}
                </svg>
                {changed && <span className="tool-dot" aria-hidden />}
              </button>
            )
          })}
        </nav>
      </div>
      {sheetOpen && (
        <RollSheet
          dir={dir}
          files={(files ?? [file]).filter((f) => f.path.slice(0, f.path.length - f.name.length - 1) === dir)}
          current={file}
          params={params}
          roll={roll}
          onClose={() => setSheetOpen(false)}
          onApplyCurrent={(r) => commit({ ...params, negative: withRoll(params.negative, r) }, 'Sync Roll')}
          onRollSaved={setRoll}
          onSaved={onSaved}
          swatch={swatch}
        />
      )}
      {exporting && (
        <ExportDialog file={file} onClose={() => setExporting(false)} beforeExport={flush} capturePreview={capturePreview} />
      )}
    </div>
  )
}

/** A small JPEG of what the canvas shows now, for a snapshot row. */
function captureThumb(canvas: HTMLCanvasElement | null, edge = 64): string | undefined {
  if (!canvas || !canvas.width) return undefined
  const k = edge / Math.max(canvas.width, canvas.height)
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.round(canvas.width * k))
  out.height = Math.max(1, Math.round(canvas.height * k))
  out.getContext('2d')?.drawImage(canvas, 0, 0, out.width, out.height)
  return out.toDataURL('image/jpeg', 0.8)
}

function SaveBadge({ status, error }: { status: SaveStatus; error: string | null }): React.JSX.Element | null {
  if (status === 'loading') return null
  if (status === 'error') return <span className="save-badge error-text" title={error ?? undefined}>Not saved</span>
  return <span className="save-badge muted">{status === 'saving' ? 'Saving…' : 'Saved'}</span>
}

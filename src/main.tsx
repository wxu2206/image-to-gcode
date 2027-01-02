import { initializeMonitoring } from './monitoring';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertTriangle, Cable, Code2, Copy, Download, FileText, Image, PanelLeft, PanelRight, Pause, Play, RotateCcw, Settings2, ZoomIn, ZoomOut } from 'lucide-react';
import { ImageInput } from './components/ImageInput';
import { TextControls } from './components/TextControls';
import { PaperControls } from './components/PaperControls';
import { PaperPlacement, PaperPreviewLegend } from './components/PaperPlacement';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { PreflightDialog, type PreflightExportAction } from './components/PreflightDialog';
import { MachineControls } from './components/MachineControls';
import { NumberInput } from './components/NumberInput';
import { JobWarnings } from './components/JobWarnings';
import { SitePrivacy } from './components/SitePrivacy';
import { visibleGcodeLines } from './utils/gcodeSearch';
import { loadProfiles, loadSettings, profiles as builtInProfiles } from './core/machine';
import { estimateComplexity } from './core/complexity';
import type { ToolpathStats } from './core/gcode';
import type { ConversionMode, MachineProfile, Move, PreviewQuality, Settings } from './core/types';
import { decodeImageFile, inputFileKind, readImagePixels, readSvgFile } from './image/loadImage';
import { applyWorkerProgress, initialProgress, isCurrentPreviewRequest, previewProgress, startingProgress, type PipelineProgress, type WorkerTimings } from './workers/progress';
import { containedCanvasPoint, fitViewport, zoomAtCursor, type Viewport } from './visualization/viewport';
import { activePathEndpoints, grayscaleToRgba, imagePlacementCorners, isCurrentProcessedPreview, processingPreviewKey, type PreviewMode, type ProcessedPreview } from './visualization/preview';
import { centreOnBounds, normalizeRotation, transformedBounds } from './core/transform';
import { boundsHeight, boundsWidth, containsBounds, drawableAtPrecision, fitToDrawable, paperAreas, unionBounds, workBounds, type PaperSetup, type Placement } from './core/paper';
import { loadPaper, presetPlacement, savePaper, type SetupPreset } from './core/setupPresets';
import { machinePoint } from './core/geometry';
import { authorizeExport, buildPreflight } from './core/exportReview';
import { canonicalJobKey, isCurrentJobRevision, isCurrentRevision, outputJobKey } from './core/jobRevision';
import { createSettingsUnitConverter, fromMillimetres, toMillimetres } from './core/units';
import { gcodeFilename } from './utils/filename';
import { isWorkerMessage, type WorkerMessage } from './workers/messages';
import { advancePlaybackMinutes, playbackPosition } from './visualization/playback';
import { formatEstimatedDuration, formatPlaybackClock } from './utils/duration';
import { estimateVectorComplexity } from './vector/complexity';
import type { VectorDocument } from './vector/model';
import { parseSvgText } from './vector/parseSvg';
import { buildVectorPreviewPath } from './vector/preview';
import { validateDocumentFile } from './text/import';
import { defaultTextLayout, type TextLayoutSettings, type TextPageInfo, type TextSource } from './text/types';
import { reflowTextFrame, textFrame, textOutputScale } from './text/placement';
import { STROKE_FONT_HEIGHT } from './text/fonts';
import { drawPaper, drawPathOverflow } from './visualization/paper';
import posthog from './posthog';
import { ThemeToggle } from './site/ThemeToggle';
import { useTheme } from './site/theme';
import './style.css';
import './workspace.css';

const builtInProfileIds = new Set(builtInProfiles.map((profile) => profile.id));
const readLocalSetting = (key: string) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const writeLocalSetting = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* Persistence is optional; the active job remains usable. */ }
};
const detailLabel = (value: number) => value <= 0.075 ? 'Ultra Fine' : value <= 0.1 ? 'Very Fine' : value <= 0.2 ? 'Fine' : value <= 0.35 ? 'Normal' : value <= 0.5 ? 'Coarse' : value <= 0.75 ? 'Fast' : 'Very Fast';
const detailText = (value: number) => `${value < 0.1 ? value.toFixed(3) : value.toFixed(2)} mm`;
const downloadGcodeDocument = (code: string, filename: string) => {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([code], { type: 'text/x-gcode;charset=utf-8' }));
  try {
    link.href = url;
    link.download = filename;
    link.click();
    posthog.capture('gcode_downloaded', { characters: code.length });
    posthog.logger.info('gcode download started', { characters: code.length });
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
};
const copyGcodeDocument = (code: string) => {
  if (!navigator.clipboard?.writeText) return Promise.reject(new Error('Clipboard API unavailable.'));
  return navigator.clipboard.writeText(code).then(() => { posthog.capture('gcode_copied', { characters: code.length }); posthog.logger.info('gcode copied to clipboard', { characters: code.length }); });
};
type RuntimeTimings = WorkerTimings & { transferMs: number; previewPreparationMs: number | null; previewSegments: number; previewMs: number | null };
type JobSummary = { id: number; key: string; warnings: string[] };
type LoadedGcode = { jobId: number; key: string; code: string; characters: number; lines: number };
type LoadedImage = { naturalWidth: number; naturalHeight: number };
type RasterPreview = { width: number; height: number; data: Uint8ClampedArray; grayscale: boolean };
type PlacementSettings = Placement & Pick<Settings, 'lockAspect'>;
type PlacementUndo = { settings: Settings; keys: (keyof PlacementSettings)[]; frame?: ReturnType<typeof textFrame> };
type PreviewTiming = { jobId: number; key: string; endMinutes: Float64Array; totalMinutes: number };

const placementValues = ({ outputWidth, outputHeight, offsetX, offsetY, rotationDeg }: Settings): Placement =>
  ({ outputWidth, outputHeight, offsetX, offsetY, rotationDeg });
const placementSettings = (settings: Settings): PlacementSettings =>
  ({ ...placementValues(settings), lockAspect: settings.lockAspect });

function convertPlacement(placement: Partial<PlacementSettings>, from: Settings['units'], to: Settings['units']) {
  const next = { ...placement };
  if (from === to) return next;
  for (const key of ['outputWidth', 'outputHeight', 'offsetX', 'offsetY'] as const) {
    if (next[key] !== undefined) next[key] = fromMillimetres(toMillimetres(next[key], from), to);
  }
  return next;
}

function PlacementControls({ settings, aspectRatio, update }: { settings: Settings; aspectRatio: number; update: (values: Partial<Settings>) => void }) {
  const resize = (key: 'outputWidth' | 'outputHeight', value: number) => {
    if (!Number.isFinite(value) || value <= 0) return;
    update(settings.lockAspect
      ? key === 'outputWidth' ? { outputWidth: value, outputHeight: value / aspectRatio } : { outputWidth: value * aspectRatio, outputHeight: value }
      : { [key]: value });
  };
  const reset = () => update({ outputHeight: settings.outputWidth / aspectRatio, offsetX: 0, offsetY: 0, rotationDeg: 0 });
  return <><h3>Drawing placement</h3><div className="grid placement-grid"><label>Width ({settings.units})<NumberInput min="0.1" step="0.1" value={settings.outputWidth} onValue={(value) => resize('outputWidth', value)} /></label><label>Height ({settings.units})<NumberInput min="0.1" step="0.1" value={settings.outputHeight} onValue={(value) => resize('outputHeight', value)} /></label><label>X Position ({settings.units})<NumberInput step="0.1" value={settings.offsetX} onValue={(value) => update({ offsetX: value })} /></label><label>Y Position ({settings.units})<NumberInput step="0.1" value={settings.offsetY} onValue={(value) => update({ offsetY: value })} /></label><label>Rotation (°)<NumberInput min="-180" max="180" step="1" value={settings.rotationDeg} onValue={(value) => update({ rotationDeg: normalizeRotation(value) })} /></label></div><label className="check"><input type="checkbox" checked={settings.lockAspect} onChange={(event) => update({ lockAspect: event.target.checked })} /> Lock aspect ratio</label><div className="placement-actions"><button type="button" aria-label="Rotate image left 90 degrees" title="Rotate image left 90 degrees" onClick={() => update({ rotationDeg: normalizeRotation(settings.rotationDeg - 90) })}>↶ 90°</button><button type="button" aria-label="Rotate image right 90 degrees" title="Rotate image right 90 degrees" onClick={() => update({ rotationDeg: normalizeRotation(settings.rotationDeg + 90) })}>↷ 90°</button><button type="button" aria-label="Reset image placement" onClick={reset}>Reset placement</button></div></>;
}

export function App() {
  const theme = useTheme();
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [settingsCollapsed, setSettingsCollapsed] = useState(false);
  const settingsPanel = useRef<HTMLElement>(null);
  const codePanel = useRef<HTMLElement>(null);

  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [initialPaper] = useState(loadPaper);
  const [paper, setPaper] = useState(initialPaper.paper);
  const [paperNotice, setPaperNotice] = useState(initialPaper.notice);
  const [placementUndo, setPlacementUndo] = useState<PlacementUndo | null>(null);
  const artworkPlacement = useRef<{ values: PlacementSettings; units: Settings['units'] } | null>(null);
  const documentPlacement = useRef<{ values: PlacementSettings; units: Settings['units'] } | null>(null);
  const [profiles, setProfiles] = useState(loadProfiles);
  const [profileId, setProfileId] = useState(() => {
    const stored = readLocalSetting('i2g-profile') || 'cnc';
    return profiles.some((item) => item.id === stored) ? stored : 'cnc';
  });
  const profile = profiles.find((item) => item.id === profileId) || profiles[0];
  const geometryKind: MachineProfile['kind'] = profile.kind === 'cnc' ? 'cnc' : 'pen';
  const geometryPassDepth = profile.kind === 'cnc' ? profile.passDepth : 1;
  const canonicalProfile = useMemo<MachineProfile>(() => ({
    id: 'canonical-geometry', name: 'Canonical geometry', kind: geometryKind,
    postProcessorId: geometryKind === 'cnc' ? 'generic-cnc' : 'generic',
    header: '', footer: '', toolOn: '', toolOff: '', safeZ: 0, workZ: 0,
    passDepth: geometryPassDepth, feed: 1, travel: 1,
  }), [geometryKind, geometryPassDepth]);
  const [mode, setMode] = useState<ConversionMode>('raster');
  const documentMode = mode === 'text';
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [sourcePixels, setSourcePixels] = useState<ImageData | null>(null);
  const [vectorDocument, setVectorDocument] = useState<VectorDocument | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [textContent, setTextContent] = useState('');
  const [textLayout, setTextLayout] = useState<TextLayoutSettings>(defaultTextLayout);
  const [textPage, setTextPage] = useState(0);
  const [textPageInfo, setTextPageInfo] = useState<TextPageInfo | null>(null);
  const [documentSourcePages, setDocumentSourcePages] = useState(1);
  const [documentWarnings, setDocumentWarnings] = useState<string[]>([]);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [name, setName] = useState('');
  const [jobResult, setJobResult] = useState<JobSummary | null>(null);
  const [previewMoves, setPreviewMoves] = useState<Move[] | null>(null);
  const [previewTiming, setPreviewTiming] = useState<PreviewTiming | null>(null);
  const [processedPreview, setProcessedPreview] = useState<ProcessedPreview | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('toolpath');
  const [showTravel, setShowTravel] = useState(true);
  const [showEndpoints, setShowEndpoints] = useState(true);
  const [gcode, setGcode] = useState<LoadedGcode | null>(null);
  const [gcodeState, setGcodeState] = useState<'idle' | 'generating' | 'ready' | 'error'>('idle');
  const [approvedExtremeKey, setApprovedExtremeKey] = useState<string | null>(null);
  const [stats, setStats] = useState<ToolpathStats | null>(null);
  const [pipeline, setPipeline] = useState<PipelineProgress>(initialProgress);
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [timings, setTimings] = useState<RuntimeTimings | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [editPlacement, setEditPlacement] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewKey, setReviewKey] = useState<string | null>(null);
  const [reviewAction, setReviewAction] = useState<PreflightExportAction>('download');
  const [stablePlacement, setStablePlacement] = useState(() => placementValues(settings));
  const [playing, setPlaying] = useState(false);
  const [playbackMinutes, setPlaybackMinutes] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [search, setSearch] = useState('');
  const preview = useRef<HTMLDivElement>(null);
  const previewWheel = useRef<(event: WheelEvent) => void>(() => {});
  const canvas = useRef<HTMLCanvasElement>(null);
  const playbackCanvas = useRef<HTMLCanvasElement>(null);
  const reviewCloseButton = useRef<HTMLButtonElement>(null);
  const reviewReturnFocus = useRef<HTMLElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const jobRef = useRef(0);
  const previewRequestRef = useRef(0);
  const gcodeRequestRef = useRef(0);
  const pendingGcodeAction = useRef<{ action: 'inspect' | 'copy' | 'download'; key: string } | null>(null);
  const uploadRequestRef = useRef(0);
  const documentWorkerRef = useRef<Worker | null>(null);
  const documentRejectRef = useRef<(() => void) | null>(null);
  const lastRasterModeRef = useRef<Exclude<ConversionMode, 'vector' | 'text'>>('raster');
  const currentJobKeyRef = useRef<string | null>(null);
  const currentOutputKeyRef = useRef<string | null>(null);
  const nameRef = useRef('');
  const renderRef = useRef(0);
  const renderedPreviewRef = useRef<Move[] | null>(null);
  const cachedPreviewRef = useRef<{ moves: Move[]; workHeight: number; work: Path2D; travel: Path2D } | null>(null);
  const rasterCanvasRef = useRef<{ data: Uint8ClampedArray; grayscale: boolean; canvas: HTMLCanvasElement } | null>(null);
  const vectorPathRef = useRef<{ document: VectorDocument; path: Path2D } | null>(null);
  const panFrameRef = useRef(0);
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null);
  const viewportFrameRef = useRef(0);
  const pendingViewportRef = useRef<Viewport | null>(null);
  const fittedJobRef = useRef<number | null>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; panX: number; panY: number } | null>(null);
  const placementDrag = useRef<{ pointerId: number; action: 'move' | 'resize'; x: number; y: number; offsetX: number; offsetY: number; width: number; height: number; centerX: number; centerY: number } | null>(null);
  const playbackFrameRef = useRef(0);
  const playbackMinuteRef = useRef(0);
  const playbackDrawRef = useRef<(minutes: number) => void>(() => {});
  const playbackUiUpdateRef = useRef(0);
  const playbackGenerationRef = useRef(0);
  const convertUnitsRef = useRef(createSettingsUnitConverter());
  const resetPlayback = useCallback(() => {
    playbackGenerationRef.current += 1;
    cancelAnimationFrame(playbackFrameRef.current);
    playbackFrameRef.current = 0;
    playbackMinuteRef.current = 0;
    playbackUiUpdateRef.current = 0;
    playbackDrawRef.current(0);
    setPlaying(false);
    setPlaybackMinutes(0);
  }, []);

  useEffect(() => {
    const artwork = artworkPlacement.current;
    const saved = documentMode && artwork
      ? { ...settings, ...convertPlacement(artwork.values, artwork.units, settings.units) } : settings;
    writeLocalSetting('i2g-settings', JSON.stringify(saved));
  }, [settings, documentMode]);
  const updatePaper = (next: PaperSetup) => {
    setPaper(next);
    setPaperNotice(savePaper(next));
  };
  useEffect(() => writeLocalSetting('i2g-profile', profileId), [profileId]);
  useEffect(() => { nameRef.current = name; }, [name]);
  useEffect(() => () => { workerRef.current?.terminate(); documentRejectRef.current?.(); documentWorkerRef.current?.terminate(); }, []);
  useEffect(() => () => cancelAnimationFrame(panFrameRef.current), []);
  useEffect(() => () => cancelAnimationFrame(viewportFrameRef.current), []);
  useEffect(() => () => cancelAnimationFrame(playbackFrameRef.current), []);
  useEffect(() => {
    if (!reviewOpen) return;
    reviewCloseButton.current?.focus();
  }, [reviewOpen]);
  useEffect(() => {
    const timer = window.setTimeout(() => setStablePlacement({ outputWidth: settings.outputWidth, outputHeight: settings.outputHeight, offsetX: settings.offsetX, offsetY: settings.offsetY, rotationDeg: settings.rotationDeg }), 160);
    return () => window.clearTimeout(timer);
  }, [settings.outputWidth, settings.outputHeight, settings.offsetX, settings.offsetY, settings.rotationDeg]);
  useEffect(() => {
    if (!documentMode || textDraft === textContent) return;
    const timer = window.setTimeout(() => {
      setTextContent(textDraft);
      setTextPage(0);
      setSourceRevision((current) => current + 1);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [textDraft, textContent, documentMode]);
  useEffect(() => {
    if (documentMode) setImage(textContent ? { naturalWidth: textLayout.pageWidthMm, naturalHeight: textLayout.pageHeightMm } : null);
  }, [documentMode, textContent, textLayout.pageWidthMm, textLayout.pageHeightMm]);
  const textSource = useMemo<TextSource | null>(() => documentMode && textContent ? { text: textContent, page: textPage, layout: textLayout } : null, [documentMode, textContent, textPage, textLayout]);

  // Preview Quality deliberately does not appear in this memo. Its change requests
  // only an alternate preview stream from the already-completed worker job.
  const workerSettings = useMemo<Settings>(() => ({
    units: settings.units, workWidth: settings.workWidth, workHeight: settings.workHeight, outputWidth: stablePlacement.outputWidth, outputHeight: stablePlacement.outputHeight,
    lockAspect: false, offsetX: stablePlacement.offsetX, offsetY: stablePlacement.offsetY, rotationDeg: stablePlacement.rotationDeg, origin: settings.origin, invertX: settings.invertX, invertY: settings.invertY,
    feed: settings.feed, travel: settings.travel, safeZ: settings.safeZ, workZ: settings.workZ, maxDepth: settings.maxDepth, passes: settings.passes,
    lineSpacing: settings.lineSpacing, precision: settings.precision, threshold: settings.threshold, serpentine: settings.serpentine, simplify: settings.simplify,
    toolpathDetail: settings.toolpathDetail, noiseCleanup: settings.noiseCleanup, previewQuality: 'balanced', brightness: settings.brightness, contrast: settings.contrast, invert: settings.invert, filter: settings.filter, fit: false,
  }), [settings.units, settings.workWidth, settings.workHeight, stablePlacement, settings.origin, settings.invertX, settings.invertY, settings.feed, settings.travel, settings.safeZ, settings.workZ, settings.maxDepth, settings.passes, settings.lineSpacing, settings.precision, settings.threshold, settings.serpentine, settings.simplify, settings.toolpathDetail, settings.noiseCleanup, settings.brightness, settings.contrast, settings.invert, settings.filter]);
  const effectivePasses = profile.kind === 'cnc' ? workerSettings.passes : 1;
  const complexity = useMemo(() => vectorDocument
    ? estimateVectorComplexity(vectorDocument, workerSettings)
    : sourcePixels && mode !== 'vector' && mode !== 'text'
      ? estimateComplexity(sourcePixels, { ...workerSettings, passes: effectivePasses }, mode)
      : null, [sourcePixels, vectorDocument, workerSettings, mode, effectivePasses]);
  const complexityKey = useMemo(() => complexity
    ? JSON.stringify([sourceRevision, mode, workerSettings.units, workerSettings.toolpathDetail, workerSettings.lineSpacing, workerSettings.outputWidth, workerSettings.outputHeight, effectivePasses])
    : null, [complexity, sourceRevision, mode, workerSettings, effectivePasses]);
  const jobKey = useMemo(() => sourcePixels || vectorDocument || textSource
    ? canonicalJobKey(sourceRevision, workerSettings, profile, mode)
    : null, [sourcePixels, vectorDocument, textSource, sourceRevision, workerSettings, profile, mode]);
  const outputKey = useMemo(() => jobKey ? outputJobKey(jobKey, profile) : null, [jobKey, profile]);
  currentJobKeyRef.current = jobKey;
  useEffect(() => { resetPlayback(); }, [jobKey, resetPlayback]);
  const processedKey = sourcePixels ? processingPreviewKey(sourceRevision, settings) : null;
  const currentProcessedPreview = isCurrentProcessedPreview(processedPreview, processedKey) ? processedPreview : null;
  const placementPending = (documentMode && textDraft !== textContent) || settings.outputWidth !== stablePlacement.outputWidth || settings.outputHeight !== stablePlacement.outputHeight || settings.offsetX !== stablePlacement.offsetX || settings.offsetY !== stablePlacement.offsetY || settings.rotationDeg !== stablePlacement.rotationDeg;
  currentOutputKeyRef.current = placementPending ? null : outputKey;
  useEffect(() => {
    // Cancel serialization as soon as the reviewed drawing starts changing.
    gcodeRequestRef.current += 1;
    if (pendingGcodeAction.current) {
      setPipeline((current) => current.label === 'Generating G-code…' ? { label: 'Ready', value: 1, active: false } : current);
    }
    pendingGcodeAction.current = null;
    setGcode(null);
    setGcodeState('idle');
    setCopyNotice(null);
  }, [outputKey, placementPending]);
  const currentJobResult = isCurrentJobRevision(jobResult, jobRef.current, jobKey) ? jobResult : null;
  const currentStats = currentJobResult ? stats : null;
  const currentTimings = currentJobResult ? timings : null;
  const currentPreviewMoves = currentJobResult ? previewMoves : null;
  const currentPreviewTiming = currentJobResult && previewTiming?.jobId === currentJobResult.id && previewTiming.key === jobKey ? previewTiming : null;
  const playbackTotalMinutes = currentPreviewTiming?.totalMinutes ?? 0;
  const playbackProgress = playbackTotalMinutes > 0 ? Math.min(1, playbackMinutes / playbackTotalMinutes) : 0;
  const currentGcode = currentJobResult && isCurrentRevision(gcode?.key, outputKey) && gcode?.jobId === currentJobResult.id ? gcode : null;
  const reviewedRevisionCurrent = !reviewOpen || reviewKey === outputKey;
  const validWorkArea = Number.isFinite(settings.workWidth) && Number.isFinite(settings.workHeight) && settings.workWidth > 0 && settings.workHeight > 0;
  const imagePreviewBounds = useMemo(() => image && validWorkArea && Number.isFinite(settings.outputWidth) && Number.isFinite(settings.outputHeight) && settings.outputWidth > 0 && settings.outputHeight > 0
    ? transformedBounds(settings)
    : null, [image, validWorkArea, settings]);
  const { workWidth, workHeight, units } = settings;
  const machineArea = useMemo(() => workBounds({ workWidth, workHeight }), [workWidth, workHeight]);
  const areas = useMemo(() => paperAreas(paper, { units, workWidth, workHeight }), [paper, units, workWidth, workHeight]);
  const workingBounds = !placementPending ? currentStats?.workingBounds ?? null : null;
  const travelBounds = !placementPending ? currentStats?.travelBounds ?? null : null;
  const fit = fitToDrawable(settings, workingBounds, areas.drawable);
  const hasWorkingGeometry = Boolean(workingBounds && currentStats?.work && currentStats.working && (
    boundsWidth(workingBounds) > 0 || boundsHeight(workingBounds) > 0
  ));
  const textScale = documentMode ? textOutputScale(settings, textLayout) : 1;
  const placementTarget = areas.drawable ? drawableAtPrecision(areas.drawable, settings.precision) : null;
  const reflowTarget = documentMode ? placementTarget : null;
  const reflow = reflowTarget && reflowTextFrame(settings, textLayout, reflowTarget);
  const reflowIssue = reflow && (reflow.frame.pageWidthMm > 2_000 || reflow.frame.pageHeightMm > 2_000
    ? 'The drawable area exceeds the supported text layout dimensions at this scale.'
    : reflow.frame.pageHeightMm < textLayout.fontSizeMm * STROKE_FONT_HEIGHT ? 'The drawable height is too short for the current text size.' : null);
  const preflight = useMemo(() => buildPreflight({
    settings,
    stats: currentStats,
    pathCount: currentTimings?.pathCount ?? null,
    profile,
    warnings: currentJobResult?.warnings ?? [],
    placementPending,
    current: Boolean(currentJobResult) && reviewedRevisionCurrent,
  }), [settings, currentStats, currentTimings?.pathCount, profile, currentJobResult, placementPending, reviewedRevisionCurrent]);

  useEffect(() => {
    if ((!sourcePixels && !vectorDocument && !textSource) || !jobKey) return;
    const id = jobRef.current + 1;
    jobRef.current = id;
    workerRef.current?.terminate();
    setJobResult(null);
    setPreviewMoves(null);
    setPreviewTiming(null);
    setGcode(null);
    setGcodeState('idle');
    setStats(null);
    setTimings(null);
    if (!textSource) setTextPageInfo(null);
    setPlaying(false);
    playbackMinuteRef.current = 0;
    setPlaybackMinutes(0);
    pendingGcodeAction.current = null;
    if (complexity?.level === 'extreme' && approvedExtremeKey !== complexityKey) {
      setPipeline({ label: 'Extreme job needs confirmation', value: 0, active: false });
      setWorkerError(`Estimated ${complexity.movements.toLocaleString()} movements. Recommended detail: ${complexity.recommendedDetail.toFixed(2)} mm or coarser.`);
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('./workers/toolpath.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      setPipeline({ label: 'Processing failed', value: 0, active: false });
      setWorkerError('This browser could not start the toolpath worker.');
      return;
    }
    workerRef.current = worker;
    setPipeline(textSource ? { label: 'Laying out document…', value: 0, active: true } : vectorDocument ? { label: 'Preparing vector geometry…', value: 0, active: true } : startingProgress());
    setWorkerError(null);

    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message: unknown = event.data;
      if (worker !== workerRef.current) return;
      if (!isWorkerMessage(message)) {
        worker.terminate();
        setWorkerError('Toolpath worker returned an invalid response.');
        setPipeline({ label: 'Processing failed', value: 0, active: false });
        setGcodeState('error');
        setJobResult(null);
        setPreviewMoves(null);
        setPreviewTiming(null);
        setProcessedPreview(null);
        setStats(null);
        setTimings(null);
        pendingGcodeAction.current = null;
        return;
      }
      if (message.id !== jobRef.current) return;
      if (jobKey !== currentJobKeyRef.current) return;
      if (message.type === 'progress') {
        if (message.stage === 'preview' && !isCurrentPreviewRequest(previewRequestRef.current, message.requestId)) return;
        if (message.stage === 'serialize' && !isCurrentPreviewRequest(gcodeRequestRef.current, message.requestId)) return;
        const next = applyWorkerProgress(jobRef.current, message);
        if (next) setPipeline(next);
      } else if (message.type === 'result') {
        setJobResult({ id: message.id, key: jobKey, warnings: message.warnings });
        setTextPageInfo(message.textPage ?? null);
        setStats(message.stats);
        setPipeline({ label: 'Preparing preview…', value: 0.9, active: true });
        setTimings({ ...message.timings, transferMs: Math.max(0, performance.timeOrigin + performance.now() - message.sentAt), previewPreparationMs: null, previewSegments: 0, previewMs: null });
      } else if (message.type === 'processed-preview-result') {
        if (!processedKey) return;
        setProcessedPreview({
          jobId: message.id,
          jobKey,
          processingKey: processedKey!,
          width: message.preview.width,
          height: message.preview.height,
          data: new Uint8ClampedArray(message.preview.data),
        });
      } else if (message.type === 'preview-result') {
        if (!isCurrentPreviewRequest(previewRequestRef.current, message.requestId)) return;
        setPreviewMoves(message.moves);
        setPreviewTiming({ jobId: message.id, key: jobKey, endMinutes: new Float64Array(message.timing.endMinutes), totalMinutes: message.timing.totalMinutes });
        playbackMinuteRef.current = 0;
        setPlaybackMinutes(0);
        setPlaying(false);
        setPipeline({ label: 'Rendering preview…', value: 0.94, active: true });
        setTimings((current) => current ? { ...current, previewPreparationMs: message.previewMs, previewSegments: message.segments } : current);
      } else if (message.type === 'gcode-result') {
        if (!isCurrentPreviewRequest(gcodeRequestRef.current, message.requestId)) return;
        if (message.outputKey !== currentOutputKeyRef.current) return;
        const next = { jobId: message.id, key: message.outputKey, code: message.code, characters: message.characters, lines: message.lines };
        setGcode(next);
        setGcodeState('ready');
        setPipeline({ label: 'Ready', value: 1, active: false });
        const pending = pendingGcodeAction.current;
        pendingGcodeAction.current = null;
        if (!pending || pending.key !== message.outputKey) return;
        if (pending.action === 'copy') void copyGcodeDocument(next.code).then(() => {
          setCopyNotice('G-code copied to the clipboard.');
          setWorkerError((current) => current === 'The browser could not copy G-code to the clipboard.' ? null : current);
        }, () => { setCopyNotice(null); setWorkerError('The browser could not copy G-code to the clipboard.'); });
        if (pending.action === 'download') {
          try {
            downloadGcodeDocument(next.code, gcodeFilename(mode === 'text' ? `${nameRef.current || 'document'}-page-${textPage + 1}` : nameRef.current, mode));
          } catch {
            setWorkerError('The browser could not create the G-code download.');
          }
        }
      } else if (message.type === 'error') {
        if (message.requestId !== undefined) {
          const expected = message.stage === 'serialize' ? gcodeRequestRef.current : previewRequestRef.current;
          if (!isCurrentPreviewRequest(expected, message.requestId)) return;
        }
        setWorkerError(message.message);
        setPipeline({ label: 'Processing failed', value: 0, active: false });
        pendingGcodeAction.current = null;
        if (message.stage === 'serialize') setGcodeState('error');
        if (message.stage === 'run') {
          setJobResult(null);
          setPreviewMoves(null);
          setPreviewTiming(null);
          setProcessedPreview(null);
          setStats(null);
          setTimings(null);
        }
      }
    };
    worker.onerror = () => {
      if (id === jobRef.current) {
        setWorkerError('Toolpath worker stopped unexpectedly.');
        setPipeline({ label: 'Processing failed', value: 0, active: false });
        setGcodeState('error');
        setJobResult(null);
        setPreviewMoves(null);
        setPreviewTiming(null);
        setProcessedPreview(null);
        setStats(null);
        setTimings(null);
        pendingGcodeAction.current = null;
      }
    };
    try {
      if (textSource) {
        worker.postMessage({ type: 'run', id, source: { kind: 'text', document: textSource }, settings: workerSettings, profile: canonicalProfile, mode: 'text' });
      } else if (vectorDocument) {
        worker.postMessage({ type: 'run', id, source: { kind: 'vector', document: vectorDocument }, settings: workerSettings, profile: canonicalProfile, mode: 'vector' });
      } else {
        // Keep ImageData in React state for restarts; the per-job copy is transferred,
        // not structured-cloned, to the worker.
        const data = sourcePixels!.data.slice();
        worker.postMessage({ type: 'run', id, source: { kind: 'raster', pixels: { width: sourcePixels!.width, height: sourcePixels!.height, data: data.buffer } }, settings: workerSettings, profile: canonicalProfile, mode }, [data.buffer]);
      }
    } catch {
      worker.terminate();
      setPipeline({ label: 'Processing failed', value: 0, active: false });
      setWorkerError('The toolpath job could not be sent to the worker.');
    }
    return () => worker.terminate();
  }, [sourcePixels, vectorDocument, textSource, workerSettings, canonicalProfile, mode, complexity, complexityKey, approvedExtremeKey, jobKey, processedKey, textPage]);

  useEffect(() => {
    if (!currentJobResult || !jobKey) return;
    const id = jobRef.current;
    const requestId = previewRequestRef.current + 1;
    previewRequestRef.current = requestId;
    setPreviewMoves(null);
    setPreviewTiming(null);
    playbackMinuteRef.current = 0;
    setPlaybackMinutes(0);
    setPlaying(false);
    setPipeline({ label: 'Preparing preview…', value: 0.9, active: true });
    try {
      workerRef.current?.postMessage({ type: 'prepare-preview', id, requestId, quality: settings.previewQuality });
    } catch {
      setPipeline({ label: 'Preview failed', value: 0.9, active: false });
      setWorkerError('The preview request could not be sent to the worker.');
    }
  }, [currentJobResult, jobKey, settings.previewQuality]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const context = element.getContext('2d');
    if (!context) return;
    const width = element.width;
    const height = element.height;
    const palette = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => palette.getPropertyValue(name).trim() || fallback;
    const canvasBg = color('--canvas-bg', '#101318');
    const workInk = color('--accent', '#39d98a');
    const noteInk = color('--muted', '#8795a8');
    const warningInk = color('--warning', '#ffbd59');
    if (!validWorkArea) {
      context.fillStyle = canvasBg;
      context.fillRect(0, 0, width, height);
      return;
    }
    const scale = Math.min((width - 40) / settings.workWidth, (height - 40) / settings.workHeight) * zoom;
    const originX = (width - settings.workWidth * scale) / 2 + pan.x;
    const originY = (height - settings.workHeight * scale) / 2 + pan.y;
    const screen = (point: { x: number; y: number }) => ({ x: originX + point.x * scale, y: originY + (settings.workHeight - point.y) * scale });
    const clear = () => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = canvasBg; context.fillRect(0, 0, width, height);
      context.fillStyle = color('--canvas-area', '#151d25'); context.fillRect(originX, originY, settings.workWidth * scale, settings.workHeight * scale);
      drawPaper(context, areas, screen, scale, theme);
    };
    const foreground = () => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.strokeStyle = color('--border-control', '#768492'); context.lineWidth = 1.5; context.strokeRect(originX, originY, settings.workWidth * scale, settings.workHeight * scale);
      context.fillStyle = noteInk; context.font = '11px monospace'; context.fillText('WORK AREA', originX + 6, originY + 14);
      const markerX = originX;
      const markerY = originY + settings.workHeight * scale;
      if (markerX > -12 && markerX < width + 12 && markerY > -12 && markerY < height + 12) {
        context.fillStyle = warningInk; context.beginPath(); context.arc(markerX, markerY, 3, 0, Math.PI * 2); context.fill();
        context.fillStyle = warningInk; context.fillText('0,0', markerX + 6, markerY - 6);
      }
      if (editPlacement && image && !documentMode) {
        const corners = [{ x: 0, y: 0 }, { x: settings.outputWidth, y: 0 }, { x: settings.outputWidth, y: settings.outputHeight }, { x: 0, y: settings.outputHeight }].map((point) => machinePoint(point, settings));
        context.strokeStyle = warningInk; context.lineWidth = 1.2; context.setLineDash([5, 4]); context.beginPath();
        corners.forEach((point, index) => { const mapped = screen(point); if (index) context.lineTo(mapped.x, mapped.y); else context.moveTo(mapped.x, mapped.y); });
        context.closePath(); context.stroke(); context.setLineDash([]);
        context.fillStyle = warningInk;
        for (const point of corners) { const mapped = screen(point); context.fillRect(mapped.x - 3, mapped.y - 3, 6, 6); }
      }
    };
    const rasterCanvas = (raster: RasterPreview) => {
      const cached = rasterCanvasRef.current;
      if (cached?.data === raster.data && cached.grayscale === raster.grayscale) return cached.canvas;
      const bitmap = document.createElement('canvas');
      bitmap.width = raster.width; bitmap.height = raster.height;
      const bitmapContext = bitmap.getContext('2d');
      if (!bitmapContext) return null;
      const pixels = bitmapContext.createImageData(raster.width, raster.height);
      pixels.data.set(raster.grayscale ? grayscaleToRgba(raster.data) : raster.data);
      bitmapContext.putImageData(pixels, 0, 0);
      rasterCanvasRef.current = { data: raster.data, grayscale: raster.grayscale, canvas: bitmap };
      return bitmap;
    };
    const drawRaster = (raster: RasterPreview) => {
      const bitmap = rasterCanvas(raster);
      if (!bitmap) return;
      const corners = imagePlacementCorners(settings);
      const topLeft = screen(corners.topLeft);
      const topRight = screen(corners.topRight);
      const bottomLeft = screen(corners.bottomLeft);
      context.save();
      context.setTransform(
        (topRight.x - topLeft.x) / raster.width,
        (topRight.y - topLeft.y) / raster.width,
        (bottomLeft.x - topLeft.x) / raster.height,
        (bottomLeft.y - topLeft.y) / raster.height,
        topLeft.x,
        topLeft.y,
      );
      context.imageSmoothingEnabled = !raster.grayscale;
      context.drawImage(bitmap, 0, 0);
      context.restore();
    };
    const drawVector = (documentValue: VectorDocument) => {
      let cached = vectorPathRef.current;
      if (cached?.document !== documentValue) {
        cached = { document: documentValue, path: buildVectorPreviewPath(documentValue) };
        vectorPathRef.current = cached;
      }
      const corners = imagePlacementCorners(settings);
      const topLeft = screen(corners.topLeft);
      const topRight = screen(corners.topRight);
      const bottomLeft = screen(corners.bottomLeft);
      const xScale = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y) / documentValue.width;
      const yScale = Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y) / documentValue.height;
      context.save();
      context.setTransform(
        (topRight.x - topLeft.x) / documentValue.width,
        (topRight.y - topLeft.y) / documentValue.width,
        (bottomLeft.x - topLeft.x) / documentValue.height,
        (bottomLeft.y - topLeft.y) / documentValue.height,
        topLeft.x,
        topLeft.y,
      );
      context.strokeStyle = color('--text', '#c7d2df'); context.globalAlpha = .92;
      context.lineWidth = 1.2 / Math.max(0.0001, (xScale + yScale) / 2);
      context.stroke(cached.path);
      context.restore(); context.globalAlpha = 1;
    };
    const drawMessage = (message: string) => {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = noteInk; context.font = '12px system-ui'; context.textAlign = 'center';
      context.fillText(message, width / 2, height / 2); context.textAlign = 'start';
    };
    const drawEndpoints = () => {
      if (!showEndpoints) return;
      const endpoints = activePathEndpoints(currentPreviewMoves);
      if (!endpoints) return;
      const draw = (point: { x: number; y: number }, color: string, label: string, filled: boolean) => {
        const mapped = screen(point);
        context.beginPath(); context.arc(mapped.x, mapped.y, 4, 0, Math.PI * 2);
        context.fillStyle = filled ? color : canvasBg; context.fill(); context.strokeStyle = color; context.lineWidth = 1.5; context.stroke();
        context.fillStyle = color; context.font = '10px monospace'; context.fillText(label, mapped.x + 7, mapped.y - 7);
      };
      draw(endpoints.start, workInk, 'START', false);
      draw(endpoints.end, warningInk, 'END', true);
    };
    const paperOverflow = areas.inner && workingBounds && !containsBounds(areas.inner, workingBounds, 1e-9) ? areas.inner : null;
    const machineOverflow = {
      working: Boolean(workingBounds && !containsBounds(machineArea, workingBounds)),
      travel: Boolean(showTravel && travelBounds && !containsBounds(machineArea, travelBounds)),
    };
    const visible = {
      minX: -originX / scale, maxX: (width - originX) / scale,
      minY: settings.workHeight - (height - originY) / scale, maxY: settings.workHeight + originY / scale,
    };
    const stroke = (work: Path2D, travel: Path2D) => {
      context.save(); context.translate(originX, originY); context.scale(scale, scale);
      if (showTravel) {
        context.globalAlpha = .58; context.strokeStyle = noteInk; context.lineWidth = .9 / scale;
        context.setLineDash([3 / scale, 3 / scale]); context.stroke(travel); context.setLineDash([]);
      }
      context.globalAlpha = .9; context.strokeStyle = workInk; context.lineWidth = 1.2 / scale; context.stroke(work);
      if (paperOverflow || machineOverflow.working || machineOverflow.travel) {
        drawPathOverflow(context, work, travel, machineOverflow, machineArea, paperOverflow, visible, scale, theme);
      }
      context.restore(); context.globalAlpha = 1;
    };
    clear();
    if (!image) { foreground(); return; }
    const raster: RasterPreview | null = previewMode === 'original' && sourcePixels
      ? { width: sourcePixels.width, height: sourcePixels.height, data: sourcePixels.data, grayscale: false }
      : previewMode === 'processed' && currentProcessedPreview
        ? { width: currentProcessedPreview.width, height: currentProcessedPreview.height, data: currentProcessedPreview.data, grayscale: true }
        : null;
    if (previewMode !== 'toolpath') {
      if (previewMode === 'original' && vectorDocument) drawVector(vectorDocument);
      else if (raster) drawRaster(raster);
      else drawMessage('Processed preview is preparing…');
      foreground();
      return;
    }
    const cached = cachedPreviewRef.current;
    if (currentPreviewMoves !== null && cached?.moves === currentPreviewMoves && cached.workHeight === settings.workHeight) {
      stroke(cached.work, cached.travel); drawEndpoints(); foreground();
      return;
    }
    const moves = currentPreviewMoves ?? [];
    const initialRender = currentPreviewMoves !== null && renderedPreviewRef.current !== currentPreviewMoves;
    const generation = renderRef.current + 1;
    renderRef.current = generation;
    const started = performance.now();
    const completeWork = new Path2D();
    const completeTravel = new Path2D();
    let lastUiUpdate = started;
    let index = 0;
    let frame = 0;
    let cancelled = false;
    const finish = () => {
      if (cancelled || generation !== renderRef.current || !initialRender) return;
      renderedPreviewRef.current = currentPreviewMoves;
      cachedPreviewRef.current = { moves: currentPreviewMoves!, workHeight: settings.workHeight, work: completeWork, travel: completeTravel };
      setPipeline({ label: 'Ready', value: 1, active: false });
      setTimings((current) => current ? { ...current, previewMs: performance.now() - started } : current);
    };
    const draw = () => {
      const deadline = performance.now() + 8;
      const work = new Path2D();
      const travel = new Path2D();
      while (index < moves.length && performance.now() < deadline) {
        const move = moves[index++];
        const path = move.working ? work : travel;
        path.moveTo(move.from.x, settings.workHeight - move.from.y);
        path.lineTo(move.to.x, settings.workHeight - move.to.y);
      }
      completeWork.addPath(work); completeTravel.addPath(travel);
      stroke(work, travel); drawEndpoints(); foreground();
      if (initialRender && (performance.now() - lastUiUpdate > 80 || index === moves.length)) {
        lastUiUpdate = performance.now();
        setPipeline({ label: 'Rendering preview…', value: previewProgress(index, moves.length), active: index < moves.length });
      }
      if (index < moves.length && !cancelled) frame = requestAnimationFrame(draw);
      else finish();
    };
    if (moves.length) frame = requestAnimationFrame(draw);
    else { drawMessage(currentPreviewMoves ? 'No movements to preview.' : 'Toolpath preview is preparing…'); foreground(); finish(); }
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [theme, image, sourcePixels, vectorDocument, currentProcessedPreview, currentPreviewMoves, previewMode, showTravel, showEndpoints, settings, editPlacement, zoom, pan, validWorkArea, machineArea, areas, documentMode, workingBounds, travelBounds]);

  useEffect(() => {
    const element = playbackCanvas.current;
    if (!element || !image) { playbackDrawRef.current = () => {}; return; }
    const context = element.getContext('2d');
    if (!context) { playbackDrawRef.current = () => {}; return; }
    const computed = getComputedStyle(document.documentElement);
    const workColor = computed.getPropertyValue('--accent').trim() || '#39d98a';
    const travelColor = computed.getPropertyValue('--warning').trim() || '#ffbd59';
    const draw = (minutes: number) => {
      context.clearRect(0, 0, element.width, element.height);
      if (!validWorkArea || previewMode !== 'toolpath') return;
      const moves = currentPreviewMoves;
      const timing = currentPreviewTiming;
      if (!moves?.length || !timing) return;
      const position = playbackPosition(moves, timing.endMinutes, minutes);
      if (!position) return;
      const scale = Math.min((element.width - 40) / settings.workWidth, (element.height - 40) / settings.workHeight) * zoom;
      const originX = (element.width - settings.workWidth * scale) / 2 + pan.x;
      const originY = (element.height - settings.workHeight * scale) / 2 + pan.y;
      context.fillStyle = position.working ? workColor : travelColor;
      context.beginPath();
      context.arc(originX + position.point.x * scale, originY + (settings.workHeight - position.point.y) * scale, 4, 0, Math.PI * 2);
      context.fill();
    };
    playbackDrawRef.current = draw;
    draw(playbackMinuteRef.current);
    return () => { playbackDrawRef.current = () => {}; };
  }, [theme, image, currentPreviewMoves, currentPreviewTiming, previewMode, settings.workWidth, settings.workHeight, zoom, pan, validWorkArea]);

  useEffect(() => {
    if (previewMode !== 'toolpath') setPlaying(false);
  }, [previewMode]);

  useEffect(() => {
    if (vectorDocument && previewMode === 'processed') setPreviewMode('original');
  }, [vectorDocument, previewMode]);

  useEffect(() => {
    if (!playing || !currentPreviewTiming || !currentPreviewMoves?.length || previewMode !== 'toolpath' || playbackTotalMinutes <= 0) return;
    const generation = playbackGenerationRef.current;
    const key = currentPreviewTiming.key;
    let cancelled = false;
    const startedAt = performance.now();
    const startedMinutes = playbackMinuteRef.current;
    const animate = (now: number) => {
      if (cancelled || generation !== playbackGenerationRef.current || key !== currentJobKeyRef.current) return;
      const next = advancePlaybackMinutes(startedMinutes, now - startedAt, playbackSpeed, playbackTotalMinutes);
      playbackMinuteRef.current = next;
      playbackDrawRef.current(next);
      if (now - playbackUiUpdateRef.current >= 80 || next >= playbackTotalMinutes) {
        playbackUiUpdateRef.current = now;
        setPlaybackMinutes(next);
      }
      if (next >= playbackTotalMinutes) { setPlaying(false); return; }
      playbackFrameRef.current = requestAnimationFrame(animate);
    };
    playbackFrameRef.current = requestAnimationFrame(animate);
    return () => { cancelled = true; cancelAnimationFrame(playbackFrameRef.current); };
  }, [playing, currentPreviewMoves, currentPreviewTiming, previewMode, playbackSpeed, playbackTotalMinutes]);

  const upload = async (file: File) => {
    const uploadId = uploadRequestRef.current + 1;
    uploadRequestRef.current = uploadId;
    const hadSource = image !== null;
    documentRejectRef.current?.(); documentRejectRef.current = null; documentWorkerRef.current?.terminate(); documentWorkerRef.current = null;
    if (!hadSource) setPipeline({ label: 'Reading source…', value: 0, active: true });
    setWorkerError(null);
    const commitReplacement = () => {
      jobRef.current += 1;
      workerRef.current?.terminate(); workerRef.current = null;
      setImage(null); setSourcePixels(null); setVectorDocument(null); setProcessedPreview(null); setJobResult(null); setPreviewMoves(null); setPreviewTiming(null); setGcode(null); setGcodeState('idle'); setStats(null); setTimings(null);
      setPlacementUndo(null);
      setName(''); setPlaying(false); playbackMinuteRef.current = 0; setPlaybackMinutes(0); setCopyNotice(null);
    };
    try {
      if (documentMode) {
        const kind = validateDocumentFile(file);
        const data = await file.arrayBuffer();
        if (uploadId !== uploadRequestRef.current) return;
        const extracted = await new Promise<{ text: string; sourcePages: number; warnings: string[] }>((resolve, reject) => {
          let worker: Worker;
          try { worker = new Worker(new URL('./workers/document.worker.ts', import.meta.url), { type: 'module' }); }
          catch { reject(new Error('This browser could not start the local document importer.')); return; }
          documentWorkerRef.current = worker;
          documentRejectRef.current = () => reject(new Error('Document import was cancelled.'));
          worker.onmessage = (event: MessageEvent<unknown>) => {
            if (!event.data || typeof event.data !== 'object') {
              worker.terminate(); if (documentWorkerRef.current === worker) documentWorkerRef.current = null; documentRejectRef.current = null;
              reject(new Error('The document importer returned an invalid response.'));
              return;
            }
            const message = event.data as { type?: unknown; id?: unknown; document?: unknown; message?: unknown };
            if (message.id !== uploadId) return;
            worker.terminate(); if (documentWorkerRef.current === worker) documentWorkerRef.current = null; documentRejectRef.current = null;
            const documentValue = message.document as { text?: unknown; sourcePages?: unknown; warnings?: unknown } | undefined;
            if (message.type === 'result' && documentValue
              && typeof documentValue.text === 'string' && documentValue.text.length <= 500_000
              && Number.isInteger(documentValue.sourcePages) && Number(documentValue.sourcePages) >= 1 && Number(documentValue.sourcePages) <= 500
              && Array.isArray(documentValue.warnings) && documentValue.warnings.length <= 10_000
              && documentValue.warnings.every((warning) => typeof warning === 'string' && warning.length <= 16_384)) {
              resolve(documentValue as { text: string; sourcePages: number; warnings: string[] });
            } else reject(new Error(typeof message.message === 'string' ? message.message : 'The document importer returned an invalid response.'));
          };
          worker.onerror = () => { worker.terminate(); if (documentWorkerRef.current === worker) documentWorkerRef.current = null; documentRejectRef.current = null; reject(new Error('The local document importer stopped unexpectedly.')); };
          try { worker.postMessage({ type: 'extract', id: uploadId, kind, data }, [data]); }
          catch { worker.terminate(); if (documentWorkerRef.current === worker) documentWorkerRef.current = null; documentRejectRef.current = null; reject(new Error('The document could not be sent to the local importer.')); }
        });
        if (uploadId !== uploadRequestRef.current) return;
        commitReplacement();
        posthog.capture('source_imported', { source_kind: kind, workflow: 'document', conversion_mode: 'text', source_pages: extracted.sourcePages });
        nameRef.current = file.name; setName(file.name); setTextDraft(extracted.text); setTextContent(extracted.text);
        setDocumentSourcePages(extracted.sourcePages); setDocumentWarnings(extracted.warnings); setTextPage(0); setTextPageInfo(null);
        setImage({ naturalWidth: textLayout.pageWidthMm, naturalHeight: textLayout.pageHeightMm }); setPreviewMode('toolpath'); setZoom(1); setPan({ x: 0, y: 0 });
        setSourceRevision((current) => current + 1);
        return;
      }
      if (inputFileKind(file) === 'svg') {
        const source = await readSvgFile(file);
        if (uploadId !== uploadRequestRef.current) return;
        const documentValue = parseSvgText(source);
        const dimensions = { naturalWidth: documentValue.width, naturalHeight: documentValue.height };
        commitReplacement();
        posthog.capture('source_imported', { source_kind: 'svg', workflow: 'artwork', conversion_mode: 'vector' });
        posthog.logger.info('source imported', { source_kind: 'svg', workflow: 'artwork' });
        nameRef.current = file.name;
        setImage(dimensions); setVectorDocument(documentValue); setMode('vector'); setName(file.name); setPreviewMode('original'); setZoom(1); setPan({ x: 0, y: 0 });
        setSourceRevision((current) => current + 1);
        setSettings((current) => current.lockAspect
          ? { ...current, outputHeight: current.outputWidth * dimensions.naturalHeight / dimensions.naturalWidth }
          : current);
        return;
      }
      const decoded = await decodeImageFile(file);
      if (uploadId !== uploadRequestRef.current) { decoded.removeAttribute('src'); return; }
      const dimensions = { naturalWidth: decoded.naturalWidth, naturalHeight: decoded.naturalHeight };
      let pixels: ImageData;
      try { pixels = readImagePixels(decoded); }
      finally { decoded.removeAttribute('src'); }
      commitReplacement();
      posthog.capture('source_imported', { source_kind: 'raster', workflow: 'artwork', conversion_mode: lastRasterModeRef.current });
      nameRef.current = file.name;
      setImage(dimensions); setSourcePixels(pixels); setMode(lastRasterModeRef.current); setName(file.name); setZoom(1); setPan({ x: 0, y: 0 });
      setSourceRevision((current) => current + 1);
      setSettings((current) => current.lockAspect
        ? { ...current, outputHeight: current.outputWidth * dimensions.naturalHeight / dimensions.naturalWidth }
        : current);
    } catch (error) {
      if (uploadId !== uploadRequestRef.current) return;
      if (!hadSource) setPipeline({ label: 'Source loading failed', value: 0, active: false });
      throw error;
    }
  };
  const selectWorkflow = (workflow: 'artwork' | 'document') => {
    posthog.capture('workflow_selected', { workflow });
    resetPlayback();
    uploadRequestRef.current += 1; jobRef.current += 1; workerRef.current?.terminate(); documentRejectRef.current?.(); documentRejectRef.current = null; documentWorkerRef.current?.terminate();
    setImage(null); setSourcePixels(null); setVectorDocument(null); setProcessedPreview(null); setJobResult(null); setPreviewMoves(null); setPreviewTiming(null); setGcode(null); setGcodeState('idle'); setStats(null); setTimings(null); setWorkerError(null); setTextPageInfo(null);
    setPipeline({ label: workflow === 'document' ? 'Waiting for text or document…' : 'Waiting for image or SVG…', value: 0, active: false });
    setPlacementUndo(null);
    if (workflow === 'document') {
      artworkPlacement.current = { values: placementSettings(settings), units: settings.units };
      const previous = documentPlacement.current;
      setMode('text'); setTextPage(0); setPreviewMode('toolpath'); setName(textContent ? 'typed-text.txt' : '');
      setSettings((current) => ({
        ...current,
        ...(previous ? convertPlacement(previous.values, previous.units, current.units) : {
          outputWidth: fromMillimetres(textLayout.pageWidthMm, current.units),
          outputHeight: fromMillimetres(textLayout.pageHeightMm, current.units), lockAspect: false,
        }),
      }));
    } else {
      documentPlacement.current = { values: placementSettings(settings), units: settings.units };
      const previous = artworkPlacement.current;
      if (previous) setSettings((current) => ({ ...current, ...convertPlacement(previous.values, previous.units, current.units) }));
      setMode(lastRasterModeRef.current); setName('');
    }
    setSourceRevision((current) => current + 1);
  };
  const updateTextLayout = (change: Partial<TextLayoutSettings>) => {
    setTextLayout((current) => ({ ...current, ...change }));
    setTextPage(0); setSourceRevision((current) => current + 1);
  };
  const selectTextPage = (page: number) => { if (page < 0) return; setTextPage(page); setSourceRevision((current) => current + 1); setGcode(null); };
  const changeUnits = (units: Settings['units']) => {
    const converted = convertUnitsRef.current(settings, units);
    setSettings(converted);
    setStablePlacement(placementValues(converted));
  };
  const set = (key: keyof Settings, value: unknown) => setSettings((current) => {
    if (typeof current[key] === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) return current;
    const next = { ...current, [key]: value };
    if (current.lockAspect && image) {
      if (key === 'outputWidth') next.outputHeight = Number(value) * image.naturalHeight / image.naturalWidth;
      if (key === 'outputHeight') next.outputWidth = Number(value) * image.naturalWidth / image.naturalHeight;
    }
    return next;
  });
  const updateTransform = (values: Partial<Settings>) => {
    if (Object.values(values).some((value) => typeof value === 'number' && !Number.isFinite(value))) return;
    setSettings((current) => ({ ...current, ...values }));
  };
  const applyPaperPlacement = (values: Partial<PlacementSettings>, frame?: ReturnType<typeof textFrame>) => {
    setPlacementUndo({ settings, keys: Object.keys(values) as (keyof PlacementSettings)[], ...(frame ? { frame: textFrame(textLayout) } : {}) });
    if (frame) updateTextLayout(frame);
    updateTransform(values);
    setStablePlacement(placementValues({ ...settings, ...values }));
    setPreviewMode('toolpath');
  };
  const undoPaperPlacement = () => {
    if (!placementUndo) return;
    const { settings: previous, keys, frame } = placementUndo;
    const values = Object.fromEntries(keys.map((key) => [key, previous[key]])) as Partial<PlacementSettings>;
    const restored = convertPlacement(values, previous.units, settings.units);
    updateTransform(restored);
    setStablePlacement(placementValues({ ...settings, ...restored }));
    if (frame) updateTextLayout(frame);
    setPlacementUndo(null);
  };
  const applySetupPreset = (preset: SetupPreset, includePlacement: boolean) => {
    updatePaper(preset.paper);
    setProfileId(preset.profileId);
    if (includePlacement) applyPaperPlacement(presetPlacement(preset, settings.units));
  };
  const saveCustomProfiles = (next: MachineProfile[]) => {
    writeLocalSetting('i2g-profiles', JSON.stringify(next.filter((item) => !builtInProfileIds.has(item.id))));
  };
  const updateProfile = (values: Partial<MachineProfile>) => setProfiles((current) => {
    const next = current.map((item) => item.id === profile.id ? { ...item, ...values } : item);
    saveCustomProfiles(next);
    return next;
  });
  const duplicateProfile = () => {
    const custom = { ...profile, id: crypto.randomUUID(), name: `Custom ${profile.name}` };
    posthog.capture('machine_profile_duplicated', { profile_kind: profile.kind });
    setProfiles((current) => {
      const next = [...current, custom];
      saveCustomProfiles(next);
      return next;
    });
    setProfileId(custom.id);
  };
  const queuePan = (next: { x: number; y: number }) => {
    pendingPanRef.current = next;
    if (panFrameRef.current) return;
    panFrameRef.current = requestAnimationFrame(() => {
      panFrameRef.current = 0;
      if (pendingPanRef.current) setPan(pendingPanRef.current);
    });
  };
  const queueViewport = (next: Viewport) => {
    pendingViewportRef.current = next;
    if (viewportFrameRef.current) return;
    viewportFrameRef.current = requestAnimationFrame(() => {
      viewportFrameRef.current = 0;
      const pending = pendingViewportRef.current;
      pendingViewportRef.current = null;
      if (pending) { setZoom(pending.zoom); setPan(pending.pan); }
    });
  };
  const viewportCanvas = () => {
    const element = canvas.current;
    return element ? { element, width: element.width, height: element.height } : null;
  };
  const canvasPoint = (clientX: number, clientY: number) => {
    const target = viewportCanvas();
    return target ? containedCanvasPoint({ x: clientX, y: clientY }, target.element.getBoundingClientRect(), target) : null;
  };
  const zoomPreview = (factor: number, clientX?: number, clientY?: number) => {
    if (!validWorkArea) return;
    const target = viewportCanvas();
    if (!target) return;
    const cursor = clientX === undefined || clientY === undefined
      ? { x: target.width / 2, y: target.height / 2 } : canvasPoint(clientX, clientY);
    if (!cursor) return;
    const current = pendingViewportRef.current ?? { zoom, pan };
    queueViewport(zoomAtCursor(current, cursor, factor, target, { width: settings.workWidth, height: settings.workHeight }));
  };
  const fitPreview = useCallback(() => {
    if (!validWorkArea) return;
    const target = viewportCanvas();
    if (!target) return;
    const original = previewMode === 'toolpath' && currentStats?.bounds ? null : imagePreviewBounds;
    const drawing = unionBounds(currentStats?.bounds ?? null, original);
    const bounds = unionBounds(unionBounds(machineArea, areas.sheet), drawing);
    const next = fitViewport(bounds, target, { width: settings.workWidth, height: settings.workHeight });
    pendingViewportRef.current = null;
    setZoom(next.zoom); setPan(next.pan);
  }, [previewMode, currentStats?.bounds, imagePreviewBounds, machineArea, areas.sheet, settings.workWidth, settings.workHeight, validWorkArea]);
  useLayoutEffect(() => {
    previewWheel.current = (event) => {
      event.preventDefault();
      const unit = event.deltaMode;
      const pixelsPerUnit = unit === WheelEvent.DOM_DELTA_LINE ? 16
        : unit === WheelEvent.DOM_DELTA_PAGE ? (preview.current?.clientHeight || 100) : 1;
      const delta = Math.max(-100, Math.min(100, event.deltaY * pixelsPerUnit));
      if (delta) zoomPreview(Math.exp(-delta * .0025), event.clientX, event.clientY);
    };
  });
  useEffect(() => {
    const element = preview.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => previewWheel.current(event);
    // React's delegated wheel listener is passive in browsers. The preview owns this gesture.
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, []);
  const pointerMachinePoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!validWorkArea) return null;
    const target = viewportCanvas();
    if (!target) return null;
    const point = canvasPoint(event.clientX, event.clientY);
    if (!point) return null;
    const { x, y } = point;
    const scale = Math.min((target.width - 40) / settings.workWidth, (target.height - 40) / settings.workHeight) * zoom;
    const originX = (target.width - settings.workWidth * scale) / 2 + pan.x;
    const originY = (target.height - settings.workHeight * scale) / 2 + pan.y;
    return { x: (x - originX) / scale, y: settings.workHeight - (y - originY) / scale, scale };
  };
  const startPreviewPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const point = pointerMachinePoint(event);
    if (editPlacement && !documentMode && point) {
      const bounds = transformedBounds(settings);
      const corners = [{ x: 0, y: 0 }, { x: settings.outputWidth, y: 0 }, { x: settings.outputWidth, y: settings.outputHeight }, { x: 0, y: settings.outputHeight }].map((corner) => machinePoint(corner, settings));
      const handle = corners.some((corner) => Math.hypot(corner.x - point.x, corner.y - point.y) <= 8 / point.scale);
      const within = point.x >= bounds.minX && point.x <= bounds.maxX && point.y >= bounds.minY && point.y <= bounds.maxY;
      if (handle || within) {
        event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.classList.add('is-placing');
        placementDrag.current = { pointerId: event.pointerId, action: handle ? 'resize' : 'move', x: point.x, y: point.y, offsetX: settings.offsetX, offsetY: settings.offsetY, width: settings.outputWidth, height: settings.outputHeight, centerX: (bounds.minX + bounds.maxX) / 2, centerY: (bounds.minY + bounds.maxY) / 2 };
        return;
      }
    }
    const start = canvasPoint(event.clientX, event.clientY);
    if (!start) return;
    event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.classList.add('is-panning');
    drag.current = { pointerId: event.pointerId, ...start, panX: pan.x, panY: pan.y };
  };
  const movePreviewPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (placementDrag.current && placementDrag.current.pointerId === event.pointerId) {
      const point = pointerMachinePoint(event); const active = placementDrag.current;
      if (!point) return;
      if (active.action === 'move') updateTransform({ offsetX: active.offsetX + point.x - active.x, offsetY: active.offsetY + point.y - active.y });
      else {
        const startRadius = Math.max(.001, Math.hypot(active.x - active.centerX, active.y - active.centerY));
        const factor = Math.max(.02, Math.hypot(point.x - active.centerX, point.y - active.centerY) / startRadius);
        const aspect = image ? image.naturalWidth / image.naturalHeight : active.width / active.height;
        updateTransform(settings.lockAspect ? { outputWidth: active.width * factor, outputHeight: active.width * factor / aspect } : { outputWidth: active.width * factor, outputHeight: active.height * factor });
      }
      return;
    }
    if (drag.current && drag.current.pointerId === event.pointerId) {
      const point = canvasPoint(event.clientX, event.clientY);
      if (point) queuePan({ x: drag.current.panX + point.x - drag.current.x, y: drag.current.panY + point.y - drag.current.y });
    }
  };
  const endPreviewPointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current && drag.current.pointerId === event.pointerId) drag.current = null;
    if (placementDrag.current && placementDrag.current.pointerId === event.pointerId) placementDrag.current = null;
    if (!drag.current && !placementDrag.current) event.currentTarget.classList.remove('is-panning', 'is-placing');
  };
  useEffect(() => {
    if (!image) fitPreview();
  }, [image, fitPreview]);
  useEffect(() => {
    if (!currentJobResult || !currentStats?.bounds || fittedJobRef.current === currentJobResult.id) return;
    fittedJobRef.current = currentJobResult.id;
    fitPreview();
  }, [previewMode, currentJobResult, currentStats?.bounds, fitPreview]);
  const saveGcode = (code: string) => {
    try {
      downloadGcodeDocument(code, gcodeFilename(documentMode ? `${name || 'document'}-page-${textPage + 1}` : name, mode));
    } catch {
      setWorkerError('The browser could not create the G-code download.');
    }
  };
  const closePreflight = () => {
    setReviewOpen(false);
    const target = reviewReturnFocus.current;
    window.requestAnimationFrame(() => target?.focus());
  };
  const openPreflight = (action: PreflightExportAction) => {
    reviewReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    posthog.capture('preflight_opened', { export_action: action, preflight_status: preflight.status, warning_count: preflight.warningCount, blocking_count: preflight.blockingCount });
    setReviewAction(action);
    setReviewKey(outputKey);
    setReviewOpen(true);
  };
  const requestGcode = (action: 'inspect' | 'copy' | 'download', expectedKey?: string | null, reviewedWarnings = false) => {
    if (!currentJobResult || !outputKey || placementPending || (expectedKey !== undefined && expectedKey !== outputKey)) return;
    if (action === 'inspect') {
      if (preflight.blockingCount > 0) {
        setWorkerError('Resolve blocking preflight issues before inspecting generated G-code.');
        return;
      }
    } else {
      const authorization = authorizeExport(preflight, action, reviewedWarnings);
      if (!authorization.allowed) {
        setWorkerError(authorization.reason ?? 'Preflight did not authorize this export.');
        return;
      }
    }
    if (currentGcode) {
      if (action === 'copy') void copyGcodeDocument(currentGcode.code).then(() => {
        setCopyNotice('G-code copied to the clipboard.');
        setWorkerError((current) => current === 'The browser could not copy G-code to the clipboard.' ? null : current);
      }, () => { setCopyNotice(null); setWorkerError('The browser could not copy G-code to the clipboard.'); });
      if (action === 'download') saveGcode(currentGcode.code);
      return;
    }
    const requestId = gcodeRequestRef.current + 1;
    gcodeRequestRef.current = requestId;
    pendingGcodeAction.current = { action, key: outputKey };
    setGcodeState('generating');
    setPipeline({ label: 'Generating G-code…', value: 0, active: true });
    try {
      workerRef.current?.postMessage({ type: 'serialize-gcode', id: currentJobResult.id, requestId, outputKey, profile });
    } catch {
      pendingGcodeAction.current = null;
      setGcodeState('error');
      setPipeline({ label: 'G-code generation failed', value: 0, active: false });
      setWorkerError('The G-code request could not be sent to the worker.');
    }
  };
  const gcodeLines = useMemo(() => currentGcode ? visibleGcodeLines(currentGcode.code, search) : null, [currentGcode, search]);
  const timingTitle = currentTimings && `${documentMode ? `Text ${currentTimings.sourceSegmentCount.toLocaleString()} strokes · ${currentTimings.flattenedPointCount.toLocaleString()} points` : vectorDocument ? `SVG ${currentTimings.sourceSegmentCount.toLocaleString()} segments · flattened ${currentTimings.flattenedPointCount.toLocaleString()} points` : `Image ${currentTimings.imageMs.toFixed(0)}ms · machine resolution ${currentTimings.reductionMs.toFixed(0)}ms`} · extraction ${currentTimings.extractionMs.toFixed(0)}ms · ordering ${currentTimings.orderingMs.toFixed(0)}ms · movements ${currentTimings.movementMs.toFixed(0)}ms · G-code ${currentTimings.gcodeMs.toFixed(0)}ms · stats ${currentTimings.statisticsMs.toFixed(0)}ms · transfer ${currentTimings.transferMs.toFixed(0)}ms${currentTimings.previewPreparationMs === null ? '' : ` · preview prep ${currentTimings.previewPreparationMs.toFixed(0)}ms`}${currentTimings.previewMs === null ? '' : ` · preview render ${currentTimings.previewMs.toFixed(0)}ms`}`;

  function focusInspector() {
    codePanel.current?.scrollIntoView?.({ block: 'nearest' });
    codePanel.current?.focus({ preventScroll: true });
  }

  const progressIsIndeterminate = pipeline.active && (pipeline.label === 'Reading source…' || (pipeline.label === 'Generating G-code…' && pipeline.value === 0));
  return <div className={`app${railCollapsed ? ' compact-rail' : ''}`}>
    <header className="editor-header">
      <a className="brand" href="/"><Cable size={20} /> <span>Image to G-code</span></a>
      <div className="toolbar"><a className="guide-link" href="#about-converter">Guides</a><ThemeToggle /><ImageInput variant="toolbar" sourceType={documentMode ? 'document' : 'artwork'} clearErrorKey={sourceRevision} onFile={upload} /><span className={`preflight-compact ${image ? preflight.status : ''}`} role="status">{!image ? 'Preflight waiting' : preflight.status === 'passed' ? '✓ Preflight passed' : preflight.status === 'warnings' ? `⚠ ${preflight.warningCount} warning${preflight.warningCount === 1 ? '' : 's'}` : `✕ ${preflight.blockingCount} blocking`}</span><button className="header-export" disabled={!image || placementPending} title={placementPending ? 'Waiting for placement update' : preflight.status === 'blocked' ? 'Review blocking preflight issues' : undefined} onClick={() => openPreflight('download')}><Download size={16} /> {documentMode ? `Download page ${textPage + 1}` : 'Download G-code'}</button></div>
    </header>
    <main className="layout">
      <aside className="work-rail" aria-label="Workspace navigation">
        <div className="rail-head"><strong>Workspace</strong><button type="button" aria-label={railCollapsed ? 'Expand workspace navigation' : 'Collapse workspace navigation'} aria-expanded={!railCollapsed} onClick={() => setRailCollapsed((value) => !value)}><PanelLeft size={17} /></button></div>
        <div className="rail-workflow">
          <label>Source workflow<select aria-label="Source workflow" value={documentMode ? 'document' : 'artwork'} onChange={(event) => selectWorkflow(event.target.value as 'artwork' | 'document')}><option value="artwork">Image / vector</option><option value="document">Text / document</option></select></label>
        </div>
        {railCollapsed && <div className="rail-formats" role="group" aria-label="Source workflow">
          <button type="button" title="Image / vector" aria-label="Image or vector workflow" aria-pressed={!documentMode} onClick={() => selectWorkflow('artwork')}><Image size={17} /></button>
          <button type="button" title="Text / document" aria-label="Text or document workflow" aria-pressed={documentMode} onClick={() => selectWorkflow('document')}><FileText size={17} /></button>
        </div>}
        <button type="button" className="rail-link" aria-label="Go to job settings" title="Go to job settings" onClick={() => {
          setSettingsCollapsed(false);
          settingsPanel.current?.scrollIntoView?.({ block: 'nearest' });
          settingsPanel.current?.focus({ preventScroll: true });
        }}><Settings2 size={17} /><span>Job setup</span></button>
        <button type="button" className="rail-link" aria-label="Go to G-code inspector" title="Go to G-code inspector" onClick={focusInspector}><Code2 size={17} /><span>G-code inspector</span></button>
      </aside>
      <section className="workspace">
        <div className="workspace-head">
          <div className="file-meta">{image ? <><b>{name || 'Typed text'}</b> · {documentMode ? <><span className="vector-badge">TEXT PATHS</span> · page {textPage + 1} of {textPageInfo?.pageCount ?? 1}</> : <>{vectorDocument && <><span className="vector-badge">VECTOR</span> · </>}{Number(image.naturalWidth.toFixed(2))} × {Number(image.naturalHeight.toFixed(2))}{vectorDocument ? ' SVG units' : ' px'} · {(image.naturalWidth / image.naturalHeight).toFixed(2)}:1</>}</> : documentMode ? 'Type text or import a DOCX / text PDF' : 'No source loaded — import a file or drop it below'}</div>
          <div className="preview-tools">
            <div className="preview-modes" role="group" aria-label="Preview mode">
              {((documentMode ? ['toolpath'] : vectorDocument ? ['original', 'toolpath'] : ['original', 'processed', 'toolpath']) as PreviewMode[]).map((candidate) => <button key={candidate} type="button" disabled={!image} className={previewMode === candidate ? 'selected' : ''} aria-pressed={previewMode === candidate} onClick={() => setPreviewMode(candidate)}>{candidate[0].toUpperCase()}{candidate.slice(1)}</button>)}
            </div>
            <div className="iconbar" aria-label="Viewport controls">
              {image && !documentMode && <button type="button" className={editPlacement ? 'selected' : ''} aria-pressed={editPlacement} title="Edit image placement" onClick={() => setEditPlacement((value) => !value)}>Edit placement</button>}
              <button type="button" title="Zoom out" aria-label="Zoom out" disabled={!image} onClick={() => zoomPreview(1 / 1.2)}><ZoomOut size={16} /></button>
              <output className="zoom-readout" aria-live="polite">{Math.round(zoom * 100)}%</output>
              <button type="button" title="Zoom in" aria-label="Zoom in" disabled={!image} onClick={() => zoomPreview(1.2)}><ZoomIn size={16} /></button>
              <button type="button" title="Fit current preview" aria-label="Fit current preview" disabled={!validWorkArea} onClick={fitPreview}><RotateCcw size={16} /></button>
            </div>
          </div>
        </div>
        <div className="job-progress" title={timingTitle || undefined} role="status" aria-live="polite"><div className="progress-copy"><span>{pipeline.label}</span><b>{!progressIsIndeterminate && (pipeline.active || pipeline.value === 1) ? `${Math.round(pipeline.value * 100)}%` : null}</b></div><div className="progress-track"><progress aria-label="Toolpath processing progress" max="1" value={progressIsIndeterminate ? undefined : pipeline.value} /></div>{currentTimings && <small>{currentTimings.movementCount.toLocaleString()} moves · {Math.round(currentTimings.packedMovementBytes / 1024).toLocaleString()} KiB packed · worker {(currentTimings.totalMs / 1000).toFixed(2)} s{currentTimings.previewMs === null ? '' : ` · preview ${(currentTimings.previewMs / 1000).toFixed(2)} s`}</small>}</div>
        <div className="canvas-wrap" ref={preview}><ImageInput variant="dropzone" sourceType={documentMode ? 'document' : 'artwork'} clearErrorKey={sourceRevision} browseOnClick={!image} onFile={upload}><div className="toolpath-canvases" onClick={image ? (event) => event.stopPropagation() : undefined}>
          <canvas ref={canvas} width="1100" height="700" role="img" aria-label={!image ? 'Paper and machine work area' : editPlacement && !documentMode ? 'Drawing placement preview. Numeric placement controls are available in Job setup.' : `${previewMode[0].toUpperCase()}${previewMode.slice(1)} preview. Viewport buttons provide keyboard-accessible zoom and fit controls.`} aria-describedby="paper-preview-key" onDoubleClick={image ? fitPreview : undefined} onPointerDown={image ? startPreviewPointer : undefined} onPointerMove={movePreviewPointer} onPointerUp={endPreviewPointer} onPointerCancel={endPreviewPointer} onLostPointerCapture={endPreviewPointer} />
          <canvas ref={playbackCanvas} className="playback-canvas" width="1100" height="700" aria-hidden="true" />
          {image && <><div className="preview-status"><span>{previewMode}</span><span>{Math.round(zoom * 100)}%</span><span>{settings.outputWidth.toFixed(1)} × {settings.outputHeight.toFixed(1)} {settings.units}</span>{previewMode === 'toolpath' && currentTimings?.previewSegments ? <span>{currentTimings.previewSegments.toLocaleString()} segments</span> : null}</div>
          <div className="preview-hint">{editPlacement && !documentMode ? 'Drag to move · Drag corners to resize · Scroll to zoom' : previewMode === 'toolpath' ? 'Scroll to zoom · Drag to pan · Double-click to fit' : 'Preview only · Scroll to zoom · Drag to pan · Double-click to fit'}</div>
        </>}{!image && <div className="preview-empty"><b>Toolpath preview</b><span>{documentMode ? 'Type text in the sidebar or import a DOCX / text PDF.' : 'Upload an image or SVG to generate a preview.'}</span></div>}</div></ImageInput></div>
        <PaperPreviewLegend work={machineArea} sheet={areas.sheet} inner={areas.inner} drawable={areas.drawable}
          working={workingBounds} travel={travelBounds} toolpath={previewMode === 'toolpath' && Boolean(image)} />
      </section>

      <div className={`right-dock${settingsCollapsed ? ' settings-collapsed' : ''}`}>
      <aside className="sidebar" tabIndex={-1} ref={settingsPanel}>
        <div className="settings-head"><h2>Job setup</h2><button type="button" aria-expanded={!settingsCollapsed} aria-label={settingsCollapsed ? 'Expand job settings' : 'Collapse job settings'} onClick={() => setSettingsCollapsed((value) => !value)}><PanelRight size={17} /></button></div>
        <div className="settings-body" hidden={settingsCollapsed}>
        <div className="control-group source-controls">
          {!documentMode && <label>Conversion mode<select value={mode} disabled={Boolean(vectorDocument)} onChange={(event) => { const next = event.target.value as Exclude<ConversionMode, 'vector' | 'text'>; lastRasterModeRef.current = next; setMode(next); }}>{vectorDocument ? <option value="vector">Native SVG vectors</option> : <><option value="raster">Raster / scanline</option><option value="contour">Contour / outline</option><option value="grayscale">Grayscale engraving</option></>}</select></label>}
          <label>Output profile<select value={profileId} onChange={(event) => setProfileId(event.target.value)}>{profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <button className="minor" type="button" onClick={duplicateProfile}>Duplicate profile</button>
          <small className="field-help">Output profiles select controller commands. Work area, speeds, and Z limits remain job settings. Duplicate a built-in profile to save command edits.</small>
        </div>
        <PaperControls paper={paper} areas={areas} settings={settings} profiles={profiles} profileId={profileId}
          storageNotice={paperNotice} onPaper={updatePaper} onApply={applySetupPreset} />
        {documentMode && <TextControls text={textDraft} layout={textLayout} units={settings.units} scale={textScale} page={textPage}
          pageCount={textPageInfo?.pageCount ?? 1} sourcePages={documentSourcePages} importWarnings={documentWarnings}
          onText={(value) => {
            resetPlayback(); setTextDraft(value);
            if (!value) { setTextContent(''); setImage(null); }
            setDocumentSourcePages(1); setDocumentWarnings([]);
            if (!name) { setName('typed-text.txt'); nameRef.current = 'typed-text.txt'; }
          }} onLayout={updateTextLayout} onPage={selectTextPage} />}
        {image && documentMode && <details className="settings-disclosure page-position">
          <summary>Drawing position</summary>
          <div className="grid">
            <label>X position ({settings.units})<NumberInput step="any" value={settings.offsetX} onValue={(value) => updateTransform({ offsetX: value })} /></label>
            <label>Y position ({settings.units})<NumberInput step="any" value={settings.offsetY} onValue={(value) => updateTransform({ offsetY: value })} /></label>
            <label>Rotation (°)<NumberInput step="any" value={settings.rotationDeg} onValue={(value) => updateTransform({ rotationDeg: normalizeRotation(value) })} /></label>
          </div>
        </details>}
        {image && !documentMode && <PlacementControls settings={settings} aspectRatio={image.naturalWidth / image.naturalHeight} update={updateTransform} />}
        {(image || textDraft) && <PaperPlacement key={documentMode ? 'text' : 'artwork'} units={settings.units} loaded={Boolean(image)} ready={hasWorkingGeometry}
          canCentre={Boolean(areas.sheet)} canUndo={Boolean(placementUndo)} fit={fit}
          textSize={documentMode ? fromMillimetres(textLayout.fontSizeMm * textScale, settings.units) : undefined}
          reflow={reflowTarget ? { width: boundsWidth(reflowTarget), height: boundsHeight(reflowTarget), canApply: Boolean(textDraft) && !placementPending && !reflowIssue } : undefined}
          onFit={() => { if (fit && hasWorkingGeometry) applyPaperPlacement(fit.placement); }}
          onCentre={() => { if (workingBounds && areas.sheet && hasWorkingGeometry) applyPaperPlacement(centreOnBounds(settings, workingBounds, areas.sheet)); }}
          onReflow={() => { if (reflow && !reflowIssue) applyPaperPlacement(reflow.placement, reflow.frame); }}
          onUndo={undoPaperPlacement} />}
        {areas.drawable && !placementTarget && <p className="inline-warning">No drawable rectangle is available at the current G-code precision.</p>}
        {reflowIssue && <p className="inline-warning">{reflowIssue}</p>}
        <MachineControls settings={settings} profile={profile} rasterSource={Boolean(sourcePixels)} onSetting={set} onUnits={changeUnits} onProfile={updateProfile} />
        <section className="quality-controls" aria-labelledby="quality-controls-title"><h3 id="quality-controls-title">{documentMode ? 'Preview' : 'Toolpath quality'}</h3>
          {!documentMode && <div className="detail-control">
            <label htmlFor="toolpath-detail">Toolpath Detail <b>{detailLabel(settings.toolpathDetail)}</b></label>
            <output>{detailText(settings.toolpathDetail)}</output>
            <input id="toolpath-detail" aria-describedby="toolpath-detail-help" type="range" min="0.025" max="1" step="0.025" value={Math.min(1, Math.max(0.025, settings.toolpathDetail))} onChange={(event) => set('toolpathDetail', Number(event.target.value))} />
            <NumberInput aria-label="Toolpath detail in millimetres" min="0.025" max="2" step="0.025" value={settings.toolpathDetail} onValue={(value) => { if (value >= 0.025 && value <= 2) set('toolpathDetail', value); }} />
            <small id="toolpath-detail-help">{vectorDocument ? 'Maximum physical curve deviation in millimetres. SVG geometry stays vector-native until this worker-side flattening step.' : 'Controls physical detail. Very fine values can greatly increase processing time and G-code size; machine resolution may be lower.'}</small>
          </div>}
          {currentTimings && <div className="complexity">{vectorDocument && <>{vectorDocument.paths.length.toLocaleString()} vector paths · {currentTimings.sourceSegmentCount.toLocaleString()} SVG segments → {currentTimings.flattenedPointCount.toLocaleString()} points<br /></>}{currentTimings.movementCount.toLocaleString()} movements<br />{Math.round(currentTimings.packedMovementBytes / 1024).toLocaleString()} KiB worker-packed<br />{currentGcode ? `${(currentGcode.characters / 1_000_000).toFixed(2)} MB G-code` : 'G-code generated on demand'}</div>}
          <div className="preview-quality"><span>Preview Quality</span><small>Canvas only — never changes G-code or statistics.</small><div role="group" aria-label="Preview Quality">{(['low', 'balanced', 'high', 'full'] as PreviewQuality[]).map((quality) => <button key={quality} type="button" className={settings.previewQuality === quality ? 'selected' : ''} aria-pressed={settings.previewQuality === quality} onClick={() => set('previewQuality', quality)}>{quality}</button>)}</div></div>
        </section>
        </div>
      </aside>
      <aside className="code" aria-label="G-code inspector" ref={codePanel} tabIndex={-1}><div className="code-head"><h2>G-code inspector</h2><button disabled={!image || placementPending || gcodeState === 'generating'} title={preflight.status === 'blocked' ? 'Open preflight to review blocking export issues' : 'Review preflight before copying'} onClick={() => openPreflight('copy')}><Copy size={15} /> {gcodeState === 'generating' ? 'Generating…' : 'Copy'}</button></div>{currentGcode ? <><input aria-label="Search G-code" aria-describedby="gcode-search-status" placeholder="Search G-code" value={search} onChange={(event) => setSearch(event.target.value)} /><p className="code-limit" id="gcode-search-status" role="status" aria-live="polite">{gcodeLines?.summary}</p><pre aria-label="G-code search results">{gcodeLines?.lines.map((line, index) => <div key={index} className={search && line.toLowerCase().includes(search.toLowerCase()) ? 'match' : ''}><i>{String((gcodeLines?.start ?? 1) + index).padStart(4, '0')}</i>{line}</div>)}</pre></> : <div className="gcode-empty"><p>{placementPending ? 'Updating placement…' : preflight.status === 'blocked' && currentJobResult ? 'Resolve blocking preflight issues before inspecting G-code.' : currentJobResult ? `G-code for ${documentMode ? `page ${textPage + 1}` : 'this job'} is ready to generate on demand.` : image ? 'Toolpath is still processing or requires correction.' : documentMode ? 'Type text or import a document to prepare G-code.' : 'Import an image to prepare G-code.'}</p><button disabled={!currentJobResult || placementPending || preflight.status === 'blocked' || gcodeState === 'generating'} onClick={() => requestGcode('inspect')}>{gcodeState === 'generating' ? 'Generating G-code…' : 'Open G-code inspector'}</button></div>}</aside>
      </div>
    </main>
    <section className="playback" aria-labelledby="playback-heading">
      <div className="playback-view">
        <h2 id="playback-heading">Playback</h2>
        {previewMode === 'toolpath' && <div className="preview-overlays" role="group" aria-label="Toolpath overlays">
          <button type="button" className={showTravel ? 'selected' : ''} aria-pressed={showTravel} title="Show or hide tool-inactive travel moves" onClick={() => setShowTravel((value) => !value)}>Travel</button>
          <button type="button" className={showEndpoints ? 'selected' : ''} aria-pressed={showEndpoints} title="Show or hide active-path start and end markers" onClick={() => setShowEndpoints((value) => !value)}>Start / end</button>
        </div>}
      </div>
      <div className="playback-controls">
        <button aria-label={playing ? 'Pause toolpath playback' : 'Play toolpath playback'} disabled={!currentPreviewTiming || previewMode !== 'toolpath'} onClick={() => setPlaying((value) => {
          if (!value && playbackMinuteRef.current >= playbackTotalMinutes) {
            playbackMinuteRef.current = 0;
            setPlaybackMinutes(0);
            playbackDrawRef.current(0);
          }
          return !value;
        })}>{playing ? <Pause /> : <Play />}</button>
        <input aria-label="Toolpath playback" disabled={!currentPreviewTiming || previewMode !== 'toolpath'} type="range" min="0" max="1" step=".001" value={playbackProgress} onChange={(event) => {
          const next = Number(event.target.value) * playbackTotalMinutes;
          setPlaying(false);
          playbackMinuteRef.current = next;
          setPlaybackMinutes(next);
          playbackDrawRef.current(next);
        }} />
        <button aria-label="Restart toolpath playback" disabled={!currentPreviewTiming || previewMode !== 'toolpath'} onClick={() => {
          setPlaying(false);
          playbackMinuteRef.current = 0;
          setPlaybackMinutes(0);
          playbackDrawRef.current(0);
        }}><RotateCcw /></button>
        <label className="playback-speed">
          Speed
          <select aria-label="Playback speed" disabled={!currentPreviewTiming || previewMode !== 'toolpath'} value={playbackSpeed} onChange={(event) => setPlaybackSpeed(Number(event.target.value))}>
            {[0.25, 0.5, 1, 2, 5, 10].map((speed) => <option key={speed} value={speed}>{speed}×</option>)}
          </select>
        </label>
        <span className="playback-time">{formatPlaybackClock(currentPreviewTiming ? playbackMinutes : 0)} / {formatPlaybackClock(playbackTotalMinutes)}</span>
      </div>
    </section>
    {reviewOpen && <PreflightDialog result={preflight} settings={settings} profile={profile} mode={mode} action={reviewAction} generating={gcodeState === 'generating'} gcodeMegabytes={currentGcode ? currentGcode.characters / 1_000_000 : null} closeButtonRef={reviewCloseButton} onClose={closePreflight} onConfirm={() => { const approvedKey = reviewKey; const approvedAction = reviewAction; closePreflight(); requestGcode(approvedAction, approvedKey, true); }} />}
    {gcodeState === 'ready' && <div className="completion-spark" aria-hidden="true"><i /><i /><i /><i /></div>}
    <section className="job-status" aria-label="Job status and safety">{complexity?.level === 'extreme' && approvedExtremeKey !== complexityKey && <div className="warning complexity-warning" role="alert"><AlertTriangle size={15} />This setting estimates {complexity.movements.toLocaleString()} movements and may use significant memory. Recommended: ≥ {complexity.recommendedDetail.toFixed(2)} mm.<button onClick={() => setApprovedExtremeKey(complexityKey)}>Process anyway</button></div>}{workerError && <div className="warning" role="alert"><AlertTriangle size={15} />{workerError}</div>}{copyNotice && <div className="copy-status" role="status">{copyNotice}</div>}<JobWarnings warnings={currentJobResult?.warnings ?? []} />{currentStats && currentJobResult && <div className="stats" aria-label="Toolpath statistics"><span>{currentStats.movementCount} movements</span><span>{currentStats.working} working / {currentStats.travels} travel moves</span><span>{currentStats.work.toFixed(1)} {settings.units} drawing</span><span>{currentStats.travel.toFixed(1)} {settings.units} travel</span><span>{Math.round(currentStats.travelEfficiency * 100)}% efficient · {currentStats.toolLifts} lifts</span><span title="Approximate. Controller acceleration, dwell, and custom commands may change real runtime.">Estimated time: {formatEstimatedDuration(currentStats.estimate.totalMinutes)}</span><span>{currentStats.bounds ? `X ${currentStats.bounds.minX.toFixed(1)}–${currentStats.bounds.maxX.toFixed(1)} · Y ${currentStats.bounds.minY.toFixed(1)}–${currentStats.bounds.maxY.toFixed(1)}` : 'No movement bounds'}</span></div>}<div className="safety"><AlertTriangle aria-hidden="true" size={15} /><span>Always inspect G-code and verify your machine configuration. Previewing does not guarantee safe operation.</span></div></section>
  </div>;
}

initializeMonitoring();
createRoot(document.getElementById('root')!).render(
  <>
    <AppErrorBoundary><App /></AppErrorBoundary>
    <SitePrivacy footerHost={document.getElementById('site-footer')!} bannerHost={document.getElementById('cookie-consent')!} />
  </>,
);

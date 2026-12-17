import { MAX_DIMENSION } from './machine';
import { defaultPaper, paperError, type PaperSetup } from './paper';
import { normalizeRotation } from './transform';
import type { Settings } from './types';
import { fromMillimetres, toMillimetres } from './units';

const PAPER_KEY = 'i2g-paper-v1';
const PRESETS_KEY = 'i2g-setup-presets-v1';
export const MAX_SETUP_PRESETS = 100;
export const MAX_SETUP_NAME = 80;

type PlacementDefaults = { offsetXMm: number; offsetYMm: number; rotationDeg: number; lockAspect: boolean };
export type SetupPreset = { id: string; name: string; paper: PaperSetup; profileId: string; placement: PlacementDefaults };

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const bounded = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const shortText = (value: unknown, max: number): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= max;

function parsePaper(value: unknown): PaperSetup | null {
  if (!record(value)) return null;
  const { size, orientation, customWidthMm, customHeightMm, leftMm, rightMm, topMm, bottomMm, xMm, yMm } = value;
  if ((size !== 'a4' && size !== 'letter' && size !== 'custom')
    || (orientation !== 'portrait' && orientation !== 'landscape')
    || !bounded(leftMm, 0, MAX_DIMENSION) || !bounded(rightMm, 0, MAX_DIMENSION)
    || !bounded(topMm, 0, MAX_DIMENSION) || !bounded(bottomMm, 0, MAX_DIMENSION)
    || !bounded(xMm, -MAX_DIMENSION, MAX_DIMENSION) || !bounded(yMm, -MAX_DIMENSION, MAX_DIMENSION)) return null;
  const validWidth = bounded(customWidthMm, Number.MIN_VALUE, MAX_DIMENSION);
  const validHeight = bounded(customHeightMm, Number.MIN_VALUE, MAX_DIMENSION);
  if (size === 'custom' && (!validWidth || !validHeight)) return null;
  const paper: PaperSetup = {
    size, orientation, leftMm, rightMm, topMm, bottomMm, xMm, yMm,
    customWidthMm: validWidth ? customWidthMm : defaultPaper.customWidthMm,
    customHeightMm: validHeight ? customHeightMm : defaultPaper.customHeightMm,
  };
  return paperError(paper) ? null : paper;
}

function parsePreset(value: unknown): SetupPreset | null {
  if (!record(value) || !shortText(value.id, 128) || !shortText(value.name, MAX_SETUP_NAME)
    || !shortText(value.profileId, 128) || !record(value.placement)) return null;
  const paper = parsePaper(value.paper);
  const { offsetXMm, offsetYMm, rotationDeg, lockAspect } = value.placement;
  const maxOffsetMm = toMillimetres(MAX_DIMENSION, 'in');
  if (!paper || !bounded(offsetXMm, -maxOffsetMm, maxOffsetMm) || !bounded(offsetYMm, -maxOffsetMm, maxOffsetMm)
    || !bounded(rotationDeg, -180, 180) || typeof lockAspect !== 'boolean') return null;
  return { id: value.id, name: value.name.trim(), profileId: value.profileId, paper, placement: { offsetXMm, offsetYMm, rotationDeg, lockAspect } };
}

export function capturePlacementDefaults(settings: Settings): PlacementDefaults {
  return {
    offsetXMm: toMillimetres(settings.offsetX, settings.units),
    offsetYMm: toMillimetres(settings.offsetY, settings.units),
    rotationDeg: normalizeRotation(settings.rotationDeg), lockAspect: settings.lockAspect,
  };
}

export function presetPlacement(preset: SetupPreset, units: Settings['units']) {
  const { offsetXMm, offsetYMm, rotationDeg, lockAspect } = preset.placement;
  return { offsetX: fromMillimetres(offsetXMm, units), offsetY: fromMillimetres(offsetYMm, units), rotationDeg, lockAspect };
}

export function loadPaper() {
  try {
    const value = localStorage.getItem(PAPER_KEY);
    if (value === null) return { paper: defaultPaper, notice: '' };
    const paper = parsePaper(JSON.parse(value));
    return paper ? { paper, notice: '' } : { paper: defaultPaper, notice: 'Saved paper settings were invalid. Showing default paper.' };
  } catch {
    return { paper: defaultPaper, notice: 'Saved paper settings could not be read. Showing default paper.' };
  }
}

export function savePaper(paper: PaperSetup): string {
  const safe = parsePaper(paper);
  if (!safe) return '';
  try {
    localStorage.setItem(PAPER_KEY, JSON.stringify(safe));
    return '';
  } catch {
    return 'Paper settings could not be saved locally. The current setup is still available for this session.';
  }
}

export function loadSetupPresets(): { presets: SetupPreset[]; notice: string } {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? '[]');
    if (!Array.isArray(values)) throw new Error();
    const presets: SetupPreset[] = [];
    const ids = new Set<string>();
    let skipped = false;
    for (const value of values) {
      const preset = parsePreset(value);
      if (!preset || ids.has(preset.id) || presets.length >= MAX_SETUP_PRESETS) { skipped = true; continue; }
      ids.add(preset.id);
      presets.push(preset);
    }
    return { presets, notice: skipped ? 'Some saved setup presets were invalid or exceeded the storage limit.' : '' };
  } catch {
    return { presets: [], notice: 'Saved setup presets could not be read.' };
  }
}

export function saveSetupPresets(presets: SetupPreset[]) {
  if (presets.length > MAX_SETUP_PRESETS) return 'Delete a setup preset before saving another.';
  const safe = presets.map(parsePreset);
  if (safe.some((preset) => !preset)) return 'This setup preset contains invalid settings.';
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(safe));
    return '';
  } catch {
    return 'Setup presets could not be saved locally. The saved list was not changed.';
  }
}

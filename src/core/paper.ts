import { MAX_DIMENSION } from './machine';
import { centreOnBounds, transformedBounds, type Bounds } from './transform';
import type { Settings } from './types';
import { fromMillimetres } from './units';

export const paperSizes = { a4: [210, 297], letter: [215.9, 279.4] } as const;
export type PaperSetup = {
  size: keyof typeof paperSizes | 'custom';
  orientation: 'portrait' | 'landscape';
  customWidthMm: number;
  customHeightMm: number;
  leftMm: number;
  rightMm: number;
  topMm: number;
  bottomMm: number;
  xMm: number;
  yMm: number;
};

export const defaultPaper: PaperSetup = {
  size: 'a4', orientation: 'portrait', customWidthMm: 210, customHeightMm: 297,
  leftMm: 15, rightMm: 15, topMm: 15, bottomMm: 15, xMm: 0, yMm: 0,
};

export function paperDimensions(paper: PaperSetup) {
  const [width, height] = paper.size === 'custom'
    ? [paper.customWidthMm, paper.customHeightMm] : paperSizes[paper.size];
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  return paper.orientation === 'landscape' ? { width: long, height: short } : { width: short, height: long };
}

export function paperError(paper: PaperSetup): string | null {
  const { width, height } = paperDimensions(paper);
  if (![width, height].every((value) => Number.isFinite(value) && value > 0 && value <= MAX_DIMENSION)) {
    return 'Paper dimensions must be greater than zero and no more than 1,000,000 mm.';
  }
  if (![paper.xMm, paper.yMm].every((value) => Number.isFinite(value) && Math.abs(value) <= MAX_DIMENSION)) {
    return 'Paper position must be within ±1,000,000 mm.';
  }
  if (![paper.leftMm, paper.rightMm, paper.topMm, paper.bottomMm].every((value) => Number.isFinite(value) && value >= 0)) {
    return 'Paper margins must be zero or greater.';
  }
  if (paper.leftMm + paper.rightMm >= width || paper.topMm + paper.bottomMm >= height) {
    return 'The margins leave no inner paper area. Reduce the margins or choose larger paper.';
  }
  return null;
}

export const boundsWidth = (bounds: Bounds) => bounds.maxX - bounds.minX;
export const boundsHeight = (bounds: Bounds) => bounds.maxY - bounds.minY;

export function unionBounds(a: Bounds | null, b: Bounds | null): Bounds | null {
  if (!a || !b) return a ?? b;
  return {
    minX: Math.min(a.minX, b.minX), maxX: Math.max(a.maxX, b.maxX),
    minY: Math.min(a.minY, b.minY), maxY: Math.max(a.maxY, b.maxY),
  };
}

export function containsBounds(outer: Bounds, inner: Bounds, tolerance = 0) {
  return outer.minX - tolerance <= inner.minX && outer.maxX + tolerance >= inner.maxX
    && outer.minY - tolerance <= inner.minY && outer.maxY + tolerance >= inner.maxY;
}

export function workBounds(settings: Pick<Settings, 'workWidth' | 'workHeight'>): Bounds {
  return { minX: 0, maxX: settings.workWidth, minY: 0, maxY: settings.workHeight };
}

export function paperAreas(paper: PaperSetup, settings: Pick<Settings, 'units' | 'workWidth' | 'workHeight'>) {
  const issue = paperError(paper);
  const { width, height } = paperDimensions(paper);
  const units = (value: number) => fromMillimetres(value, settings.units);
  const work = workBounds(settings);
  const sheet = width > 0 && height > 0 && width <= MAX_DIMENSION && height <= MAX_DIMENSION
    && Math.abs(paper.xMm) <= MAX_DIMENSION && Math.abs(paper.yMm) <= MAX_DIMENSION ? {
      minX: units(paper.xMm), maxX: units(paper.xMm + width),
      minY: units(paper.yMm), maxY: units(paper.yMm + height),
    } : null;
  if (issue || !sheet) return { sheet, inner: null, drawable: null, issue };
  const inner = {
    minX: units(paper.xMm + paper.leftMm), maxX: units(paper.xMm + width - paper.rightMm),
    minY: units(paper.yMm + paper.bottomMm), maxY: units(paper.yMm + height - paper.topMm),
  };
  if (![settings.workWidth, settings.workHeight].every((value) => Number.isFinite(value) && value > 0 && value <= MAX_DIMENSION)) {
    return { sheet, inner, drawable: null, issue: 'Enter valid machine work area dimensions to calculate the drawable area.' };
  }
  const drawable = {
    minX: Math.max(inner.minX, work.minX), maxX: Math.min(inner.maxX, work.maxX),
    minY: Math.max(inner.minY, work.minY), maxY: Math.min(inner.maxY, work.maxY),
  };
  if (!(boundsWidth(drawable) > 0 && boundsHeight(drawable) > 0)) {
    return { sheet, inner, drawable: null, issue: 'The paper margins do not overlap the machine work area. Move the paper or adjust the margins.' };
  }
  return { sheet, inner, drawable, issue: null };
}

export type Placement = Pick<Settings, 'outputWidth' | 'outputHeight' | 'offsetX' | 'offsetY' | 'rotationDeg'>;

/** The drawable rectangle may end between two coordinates the controller can represent. */
export function drawableAtPrecision(drawable: Bounds, precision: number): Bounds | null {
  if (!Number.isInteger(precision) || precision < 0 || precision > 8) return null;
  const grid = 10 ** precision;
  const inward = (value: number, ceil: boolean) => {
    const gridValue = value * grid;
    // Reuse a representable point if multiplying back by the grid introduced roundoff.
    const nearest = Math.round(gridValue) / grid;
    if (nearest === value) return nearest;
    return (ceil ? Math.ceil(gridValue) : Math.floor(gridValue)) / grid;
  };
  const target = {
    minX: inward(drawable.minX, true), maxX: inward(drawable.maxX, false),
    minY: inward(drawable.minY, true), maxY: inward(drawable.maxY, false),
  };
  return boundsWidth(target) > 0 && boundsHeight(target) > 0 ? target : null;
}

/** Uniformly scaling the output frame scales transformed XY about its existing offset. */
export function fitToDrawable(settings: Settings, drawing: Bounds | null, drawable: Bounds | null) {
  if (!drawing || !drawable) return null;
  const target = drawableAtPrecision(drawable, settings.precision);
  if (!target || settings.outputWidth <= 0 || settings.outputHeight <= 0) return null;
  const frame = transformedBounds(settings);
  const bounds = unionBounds(frame, drawing) ?? frame;
  const scale = Math.min(1, boundsWidth(target) / boundsWidth(bounds), boundsHeight(target) / boundsHeight(bounds));
  if (!(scale > 0)) return null;
  const scaled = {
    minX: settings.offsetX + (bounds.minX - settings.offsetX) * scale,
    maxX: settings.offsetX + (bounds.maxX - settings.offsetX) * scale,
    minY: settings.offsetY + (bounds.minY - settings.offsetY) * scale,
    maxY: settings.offsetY + (bounds.maxY - settings.offsetY) * scale,
  };
  const placement = {
    outputWidth: settings.outputWidth * scale,
    outputHeight: settings.outputHeight * scale,
    ...centreOnBounds(settings, scaled, target),
  };
  return { placement, scale, footprint: { width: boundsWidth(scaled), height: boundsHeight(scaled) } };
}

/** Reflow binds the writing frame to this rectangle until the user reflows again. */
export function placeTextFrame(settings: Settings, drawable: Bounds): Placement {
  const outputWidth = boundsWidth(drawable);
  const outputHeight = boundsHeight(drawable);
  const resized = { ...settings, outputWidth, outputHeight, rotationDeg: 0 };
  return {
    outputWidth, outputHeight, rotationDeg: 0,
    ...centreOnBounds(resized, transformedBounds(resized), drawable),
  };
}

import type { Move, PreviewQuality } from '../core/types';
import { movementDurationMinutes } from '../core/runtime';
import { previewBudgets, type PreviewProgress } from './preview';

const WORKING = 1;
const G1 = 2;
const PATH_START = 4;

export type PackedMoves = {
  coordinates: Float64Array;
  /** Canonical XYZ/feed time for each move, kept worker-side until preview preparation. */
  durations: Float64Array;
  flags: Uint8Array;
  count: number;
};

export function packMoves(moves: readonly Move[]): PackedMoves {
  const coordinates = new Float64Array(moves.length * 4);
  const durations = new Float64Array(moves.length);
  const flags = new Uint8Array(moves.length);
  let previousPath: string | undefined;
  for (let index = 0; index < moves.length; index += 1) {
    const move = moves[index];
    const offset = index * 4;
    coordinates[offset] = move.from.x;
    coordinates[offset + 1] = move.from.y;
    coordinates[offset + 2] = move.to.x;
    coordinates[offset + 3] = move.to.y;
    durations[index] = movementDurationMinutes(move);
    if (![move.from.x, move.from.y, move.to.x, move.to.y].every(Number.isFinite)) {
      throw new Error('Cannot pack a movement with non-finite XY coordinates.');
    }
    flags[index] = (move.working ? WORKING : 0) | (move.command === 'G1' ? G1 : 0) | (index === 0 || move.pathId !== previousPath ? PATH_START : 0);
    previousPath = move.pathId;
  }
  return { coordinates, durations, flags, count: moves.length };
}

export function assertPackedMoves(packed: PackedMoves): void {
  if (!Number.isInteger(packed.count) || packed.count < 0 || packed.coordinates.length !== packed.count * 4 || packed.durations.length !== packed.count || packed.flags.length !== packed.count) {
    throw new Error('Packed movement buffers have inconsistent lengths.');
  }
}

export function packedMoveBytes(packed: PackedMoves): number {
  return packed.coordinates.byteLength + packed.durations.byteLength + packed.flags.byteLength;
}

function sameVisualRun(flagsA: number, flagsB: number): boolean {
  return (flagsA & (WORKING | G1)) === (flagsB & (WORKING | G1)) && !(flagsB & PATH_START);
}

/** Decimates directly from packed data, avoiding an intermediate full object array. */
type PreviewRange = { move: Move; endIndex: number };

function previewRangesFromPacked(packed: PackedMoves, quality: PreviewQuality, onProgress?: PreviewProgress): PreviewRange[] {
  assertPackedMoves(packed);
  const budget = previewBudgets[quality];
  if (!packed.count) return [];
  // Preserve the canonical excursions in each direction, even at low quality.
  // An ordinary stride can hide a short spike beyond the machine or paper.
  const extrema = Array.from({ length: 8 }, () => ({ coordinate: -Infinity, index: 0 }));
  let runCount = 1;
  for (let index = 0; index < packed.count; index += 1) {
    if (index > 0 && !sameVisualRun(packed.flags[index - 1], packed.flags[index])) runCount += 1;
    if (packed.count <= budget) continue;
    const group = packed.flags[index] & WORKING ? 0 : 4;
    const offset = index * 4;
    for (let axis = 0; axis < 2; axis += 1) {
      const from = packed.coordinates[offset + axis];
      const to = packed.coordinates[offset + axis + 2];
      const maximum = Math.max(from, to);
      const minimum = -Math.min(from, to);
      const high = extrema[group + axis * 2];
      const low = extrema[group + axis * 2 + 1];
      if (maximum > high.coordinate) { high.coordinate = maximum; high.index = index; }
      if (minimum > low.coordinate) { low.coordinate = minimum; low.index = index; }
    }
  }
  const protectedEnds = new Set<number>([packed.count - 1]);
  let firstWorking = -1;
  let lastWorking = -1;
  for (let index = 0; index < packed.count; index += 1) {
    if (!(packed.flags[index] & WORKING)) continue;
    if (firstWorking === -1) firstWorking = index;
    lastWorking = index;
  }
  if (firstWorking !== -1) protectedEnds.add(firstWorking);
  if (lastWorking !== -1) protectedEnds.add(lastWorking);
  for (const { index, coordinate } of extrema) {
    if (!Number.isFinite(coordinate)) continue;
    protectedEnds.add(index);
    if (index > 0) protectedEnds.add(index - 1);
  }
  const breakpoints = [...protectedEnds].sort((a, b) => a - b);
  let breakpoint = 0;
  const stride = packed.count <= budget ? 1
    : Math.max(1, Math.ceil((packed.count - runCount) / Math.max(1, budget - runCount - protectedEnds.size)));
  const preview: PreviewRange[] = [];
  let runStart = 0;
  const point = (index: number, target: boolean) => {
    const offset = index * 4 + (target ? 2 : 0);
    return { x: packed.coordinates[offset], y: packed.coordinates[offset + 1] };
  };
  while (runStart < packed.count) {
    let runEnd = runStart + 1;
    while (runEnd < packed.count && sameVisualRun(packed.flags[runEnd - 1], packed.flags[runEnd])) runEnd += 1;
    let from = point(runStart, false);
    for (let index = runStart; index < runEnd;) {
      const end = Math.min(runEnd - 1, index + stride - 1, breakpoints[breakpoint]);
      if (end === breakpoints[breakpoint]) breakpoint += 1;
      index = end + 1;
      const flag = packed.flags[end];
      const to = point(end, true);
      preview.push({ move: { command: flag & G1 ? 'G1' : 'G0', from, to, working: Boolean(flag & WORKING) }, endIndex: end });
      from = to;
    }
    runStart = runEnd;
    if (runStart % 4096 === 0) onProgress?.(runStart, packed.count);
  }
  onProgress?.(packed.count, packed.count);
  if (preview.length <= budget) return preview;
  // Sample working and travel moves independently so an even stride can never
  // alias onto only travel moves in alternating single-segment jobs.
  let workingTotal = 0;
  let travelTotal = 0;
  for (let index = 0; index < preview.length; index += 1) {
    if (preview[index].move.working) workingTotal += 1;
    else travelTotal += 1;
  }
  const available = Math.max(1, budget - protectedEnds.size);
  const workingBudget = workingTotal === 0 ? 0 : Math.max(1, Math.round(available * (workingTotal / preview.length)));
  const travelBudget = travelTotal === 0 ? 0 : Math.max(1, available - workingBudget);
  const workingStride = workingTotal > 0 ? Math.max(1, Math.ceil(workingTotal / workingBudget)) : 1;
  const travelStride = travelTotal > 0 ? Math.max(1, Math.ceil(travelTotal / travelBudget)) : 1;
  const limited: PreviewRange[] = [];
  let workingSeen = 0;
  let travelSeen = 0;
  for (let index = 0; index < preview.length; index += 1) {
    const item = preview[index];
    const isWorking = item.move.working;
    const keepByStride = isWorking ? (workingSeen++ % workingStride === 0) : (travelSeen++ % travelStride === 0);
    if (keepByStride || protectedEnds.has(item.endIndex)) limited.push(item);
  }
  return limited;
}

/** Decimates directly from packed data, avoiding an intermediate full object array. */
export function previewFromPacked(packed: PackedMoves, quality: PreviewQuality, onProgress?: PreviewProgress): Move[] {
  return previewRangesFromPacked(packed, quality, onProgress).map((range) => range.move);
}

export type TimedPreview = { moves: Move[]; endMinutes: Float64Array; totalMinutes: number };

/**
 * Builds bounded preview geometry plus a compact cumulative timing vector. Each
 * value is derived from canonical XYZ/feed durations, so simulation duration is
 * independent of preview quality and never requires full movements in React.
 */
export function timedPreviewFromPacked(packed: PackedMoves, quality: PreviewQuality, onProgress?: PreviewProgress): TimedPreview {
  const ranges = previewRangesFromPacked(packed, quality, onProgress);
  let totalMinutes = 0;
  const endMinutes = new Float64Array(ranges.length);
  let rangeIndex = 0;
  for (let index = 0; index < packed.count; index += 1) {
    const duration = packed.durations[index];
    totalMinutes += Number.isFinite(duration) && duration > 0 ? duration : 0;
    while (rangeIndex < ranges.length && ranges[rangeIndex].endIndex === index) {
      endMinutes[rangeIndex] = totalMinutes;
      rangeIndex += 1;
    }
  }
  return { moves: ranges.map((range) => range.move), endMinutes, totalMinutes };
}

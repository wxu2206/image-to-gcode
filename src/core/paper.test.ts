import { describe, expect, it } from 'vitest';
import { convert } from './conversion';
import { processImage } from './image';
import { resampleForToolpath } from './detail';
import { flattenVectorDocument } from '../vector/flatten';
import { parseSvgText } from '../vector/parseSvg';
import svgFixture from '../vector/fixtures/golden.svg?raw';
import { authorizeExport, buildPreflight } from './exportReview';
import { buildMovements, generate, statistics } from './gcode';
import { defaults, profiles } from './machine';
import { boundsHeight, boundsWidth, containsBounds, defaultPaper, drawableAtPrecision, fitToDrawable, paperAreas, paperDimensions, workBounds } from './paper';
import { centreOnBounds, transformedBounds } from './transform';
import type { Settings, Toolpath } from './types';
import { convertSettingsUnits, toMillimetres } from './units';
import { packMoves, previewFromPacked } from '../workers/packedMoves';

const drawing: Toolpath = {
  mode: 'vector', width: 10, height: 5, paths: [
    { id: 'perimeter', kind: 'work', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 }] },
  ],
};
const pen = { ...profiles[1], toolOn: 'M3', toolOff: 'M5' };
const movesFor = (settings: Settings) => statistics(buildMovements(drawing, settings, pen).moves);

describe('paper geometry', () => {
  it('supports standard and custom sizes in either orientation', () => {
    expect(paperDimensions(defaultPaper)).toEqual({ width: 210, height: 297 });
    expect(paperDimensions({ ...defaultPaper, orientation: 'landscape' })).toEqual({ width: 297, height: 210 });
    expect(paperDimensions({ ...defaultPaper, size: 'letter' })).toEqual({ width: 215.9, height: 279.4 });
    expect(paperDimensions({ ...defaultPaper, size: 'letter', orientation: 'landscape' })).toEqual({ width: 279.4, height: 215.9 });
    const custom = { ...defaultPaper, size: 'custom' as const, customWidthMm: 110, customHeightMm: 75 };
    expect(paperDimensions(custom)).toEqual({ width: 75, height: 110 });
    expect(paperDimensions({ ...custom, orientation: 'landscape' })).toEqual({ width: 110, height: 75 });
  });

  it('intersects asymmetric physical margins with reachable machine XY in both units', () => {
    const setup = { ...defaultPaper, xMm: -30, yMm: -15, leftMm: 7, rightMm: 25, bottomMm: 18, topMm: 22 };
    const settings = { ...defaults, workWidth: 190, workHeight: 160, origin: 'center' as const, invertX: true, invertY: true, offsetX: 77, offsetY: 83 };
    const areas = paperAreas(setup, settings);
    expect(areas.sheet).toEqual({ minX: -30, maxX: 180, minY: -15, maxY: 282 });
    expect(areas.inner).toEqual({ minX: -23, maxX: 155, minY: 3, maxY: 260 });
    expect(areas.drawable).toEqual({ minX: 0, maxX: 155, minY: 3, maxY: 160 });
    const drawableIn = paperAreas(setup, convertSettingsUnits(settings, 'in')).drawable!;
    expect(toMillimetres(boundsWidth(drawableIn), 'in')).toBeCloseTo(155);
    expect(toMillimetres(boundsHeight(drawableIn), 'in')).toBeCloseTo(157);
  });

  it('reports invalid sizes, excessive margins and missing overlap, including an edge-only intersection', () => {
    expect(paperAreas({ ...defaultPaper, size: 'custom', customWidthMm: 0 }, defaults).issue).toMatch(/dimensions/i);
    expect(paperAreas({ ...defaultPaper, leftMm: -1 }, defaults).issue).toMatch(/zero or greater/i);
    expect(paperAreas({ ...defaultPaper, leftMm: 195 }, defaults).issue).toMatch(/no inner paper/i);
    expect(paperAreas({ ...defaultPaper, xMm: 285 }, defaults)).toMatchObject({ drawable: null, issue: expect.stringMatching(/overlap/i) });
    expect(paperAreas({ ...defaultPaper, yMm: -400 }, defaults)).toMatchObject({ drawable: null, issue: expect.stringMatching(/overlap/i) });
    expect(drawableAtPrecision({ minX: 0.1, maxX: 0.9, minY: 1, maxY: 2 }, 0)).toBeNull();
  });

  it.each([
    ['bottom-left', 35, false, false], ['top-left', 90, true, false], ['center', -27, true, true],
  ] as const)('fits and centres %s at %d° with its existing axis conventions', (origin, rotationDeg, invertX, invertY) => {
    const settings = { ...defaults, origin, rotationDeg, invertX, invertY, outputWidth: 400, outputHeight: 200, offsetX: -22, offsetY: 39 };
    const areas = paperAreas({ ...defaultPaper, size: 'letter', xMm: 20, yMm: 30 }, settings);
    const current = movesFor(settings).workingBounds!;
    const fitted = fitToDrawable(settings, current, areas.drawable)!;
    const next = { ...settings, ...fitted.placement };
    expect(fitted.scale).toBeLessThan(1);
    expect(next.outputWidth / next.outputHeight).toBe(2);
    expect(containsBounds(areas.drawable!, movesFor(next).workingBounds!)).toBe(true);
    const centred = centreOnBounds(settings, current, areas.sheet!);
    expect(Object.keys(centred)).toEqual(['offsetX', 'offsetY']);
    const centredWork = movesFor({ ...settings, ...centred }).workingBounds!;
    expect((centredWork.minX + centredWork.maxX) / 2).toBeCloseTo((areas.sheet!.minX + areas.sheet!.maxX) / 2, 3);
    expect((centredWork.minY + centredWork.maxY) / 2).toBeCloseTo((areas.sheet!.minY + areas.sheet!.maxY) / 2, 3);
    expect(containsBounds(workBounds(settings), centredWork)).toBe(false);
  });

  it('keeps smaller drawing dimensions and rejects empty geometry and missing targets', () => {
    const settings = { ...defaults, outputWidth: 10, outputHeight: 5, offsetX: 70, offsetY: 50 };
    const drawable = paperAreas(defaultPaper, settings).drawable!;
    const fitted = fitToDrawable(settings, movesFor(settings).workingBounds, drawable)!;
    expect(fitted).toMatchObject({ scale: 1, placement: { outputWidth: 10, outputHeight: 5 } });
    expect(fitToDrawable(settings, null, drawable)).toBeNull();
    expect(fitToDrawable(settings, transformedBounds(settings), null)).toBeNull();
  });

  it('fits inside controller precision, and verifies preview bounds and serialized XY', () => {
    const settings = { ...defaults, workWidth: 72.15, workHeight: 55.99, outputWidth: 170, outputHeight: 85, precision: 1, rotationDeg: 35 };
    const target = paperAreas(defaultPaper, settings).drawable!;
    const result = fitToDrawable(settings, movesFor(settings).workingBounds, target)!;
    const next = { ...settings, ...result.placement };
    const exported = generate(drawing, next, pen);
    const canonical = statistics(exported.moves);
    expect(containsBounds(target, canonical.workingBounds!)).toBe(true);
    expect(canonical.travelBounds).toMatchObject({ minX: 0, minY: 0 });
    const preview = statistics(previewFromPacked(packMoves(exported.moves), 'low'));
    expect(preview.workingBounds).toEqual(canonical.workingBounds);
    const outputXY = [...exported.code.matchAll(/^G1 X(-?[\d.]+) Y(-?[\d.]+)/gm)].map(([, x, y]) => [Number(x), Number(y)]);
    expect(outputXY).toEqual(exported.moves.filter((move) => move.working).map(({ to }) => [to.x, to.y]));
    const preflight = buildPreflight({ settings: next, stats: canonical, pathCount: 1, profile: pen, warnings: exported.warnings, placementPending: false, current: true });
    expect(authorizeExport(preflight, 'download', true).allowed).toBe(true);
    expect(containsBounds(target, canonical.travelBounds!)).toBe(false);
  });

  it.each(['raster', 'vector'] as const)('rebuilds a small %s fixture after fitting, with matching preview and output', (mode) => {
    const settings = { ...defaults, workWidth: 50, workHeight: 45, rotationDeg: -45, invertY: true };
    const target = paperAreas(defaultPaper, settings).drawable!;
    const gray = processImage({
      width: 4, height: 4,
      data: Uint8ClampedArray.from({ length: 64 }, (_, index) => index % 4 === 3 ? 255 : 0),
    }, settings);
    const vector = parseSvgText(svgFixture);
    const geometry = (config: Settings) => mode === 'raster'
      ? convert(resampleForToolpath(gray, config), config, 'raster')
      : flattenVectorDocument(vector, config).toolpath;
    const original = statistics(buildMovements(geometry(settings), settings, pen).moves);
    const fitted = fitToDrawable(settings, original.workingBounds, target)!;
    const next = { ...settings, ...fitted.placement };
    const exported = generate(geometry(next), next, pen);
    const working = statistics(exported.moves).workingBounds!;
    expect(containsBounds(target, working)).toBe(true);
    expect(statistics(previewFromPacked(packMoves(exported.moves), 'low')).workingBounds).toEqual(working);
    expect(exported.code).toContain(`; mode: ${mode}`);
    expect(exported.code).toMatch(/^G1 X.* Y/m);
  });
});

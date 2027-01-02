export type Viewport = { zoom: number; pan: { x: number; y: number } };
export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

export const MIN_ZOOM = .1;
export const MAX_ZOOM = 20;
export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(zoom) ? zoom : 1));

const baseScale = (canvasWidth: number, canvasHeight: number, workWidth: number, workHeight: number) => (
  canvasWidth > 40 && canvasHeight > 40 && workWidth > 0 && workHeight > 0
    ? Math.min((canvasWidth - 40) / workWidth, (canvasHeight - 40) / workHeight)
    : 0
);

/** The preview canvases use object-fit: contain and can be letterboxed. */
export function containedCanvasPoint(
  client: { x: number; y: number },
  rect: { left: number; top: number; width: number; height: number },
  canvas: { width: number; height: number },
) {
  if (!(canvas.width > 0) || !(canvas.height > 0) || !(rect.width > 0) || !(rect.height > 0)) return null;
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  return {
    x: (client.x - rect.left - (rect.width - canvas.width * scale) / 2) / scale,
    y: (client.y - rect.top - (rect.height - canvas.height * scale) / 2) / scale,
  };
}

/** Zooms around a canvas point while leaving the world point below that cursor fixed. */
export function zoomAtCursor(viewport: Viewport, cursor: { x: number; y: number }, factor: number, canvas: { width: number; height: number }, work: { width: number; height: number }): Viewport {
  const base = baseScale(canvas.width, canvas.height, work.width, work.height);
  const currentZoom = clampZoom(viewport.zoom);
  const nextZoom = clampZoom(currentZoom * (Number.isFinite(factor) && factor > 0 ? factor : 1));
  if (!(base > 0) || !Number.isFinite(base)) return { zoom: nextZoom, pan: { x: 0, y: 0 } };
  const oldScale = base * currentZoom;
  const nextScale = base * nextZoom;
  const oldOriginX = (canvas.width - work.width * oldScale) / 2 + viewport.pan.x;
  const oldOriginY = (canvas.height - work.height * oldScale) / 2 + viewport.pan.y;
  const worldX = (cursor.x - oldOriginX) / oldScale;
  const worldY = (cursor.y - oldOriginY) / oldScale;
  const nextOriginX = (canvas.width - work.width * nextScale) / 2;
  const nextOriginY = (canvas.height - work.height * nextScale) / 2;
  return { zoom: nextZoom, pan: { x: cursor.x - nextOriginX - worldX * nextScale, y: cursor.y - nextOriginY - worldY * nextScale } };
}

/** Fits machine-coordinate geometry into the canvas with a restrained margin. */
export function fitViewport(bounds: Bounds | null, canvas: { width: number; height: number }, work: { width: number; height: number }): Viewport {
  const margin = 56;
  if (!bounds || bounds.maxX <= bounds.minX || bounds.maxY <= bounds.minY || canvas.width <= margin || canvas.height <= margin) {
    return { zoom: 1, pan: { x: 0, y: 0 } };
  }
  const base = baseScale(canvas.width, canvas.height, work.width, work.height);
  if (!(base > 0) || !Number.isFinite(base)) return { zoom: 1, pan: { x: 0, y: 0 } };
  const scale = Math.min((canvas.width - margin) / (bounds.maxX - bounds.minX), (canvas.height - margin) / (bounds.maxY - bounds.minY));
  if (!(scale > 0) || !Number.isFinite(scale)) return { zoom: 1, pan: { x: 0, y: 0 } };
  const zoom = clampZoom(scale / base);
  const actualScale = base * zoom;
  const originX = (canvas.width - work.width * actualScale) / 2;
  const originY = (canvas.height - work.height * actualScale) / 2;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  return { zoom, pan: { x: canvas.width / 2 - originX - centerX * actualScale, y: canvas.height / 2 - originY - (work.height - centerY) * actualScale } };
}

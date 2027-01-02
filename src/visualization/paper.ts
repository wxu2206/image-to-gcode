import type { Bounds } from '../core/transform';
import type { Point } from '../core/types';

export function drawPaper(
  context: CanvasRenderingContext2D,
  areas: { sheet: Bounds | null; inner: Bounds | null; drawable: Bounds | null },
  screen: (point: Point) => Point,
  scale: number,
) {
  function rect(bounds: Bounds, stroke: string, fill?: string, dash: number[] = []) {
    const corner = screen({ x: bounds.minX, y: bounds.maxY });
    const width = (bounds.maxX - bounds.minX) * scale;
    const height = (bounds.maxY - bounds.minY) * scale;
    if (fill) {
      context.fillStyle = fill;
      context.fillRect(corner.x, corner.y, width, height);
    }
    context.strokeStyle = stroke;
    context.setLineDash(dash);
    context.strokeRect(corner.x, corner.y, width, height);
  }
  context.save();
  context.lineWidth = 1.5;
  if (areas.sheet) rect(areas.sheet, '#9daec9', '#253142');
  if (areas.drawable) rect(areas.drawable, '#69c4dd', '#253f49');
  if (areas.inner) rect(areas.inner, '#bec9dc', undefined, [5, 4]);
  context.restore();
}

export function drawPathOverflow(
  context: CanvasRenderingContext2D, work: Path2D, travel: Path2D, overflow: { working: boolean; travel: boolean },
  machine: Bounds, inner: Bounds | null, visible: Bounds, scale: number,
) {
  const rect = (bounds: Bounds, canvasPath: Path2D) => {
    canvasPath.rect(bounds.minX, machine.maxY - bounds.maxY, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  };
  const outside = (bounds: Bounds) => {
    const clip = new Path2D();
    // Clip the hole to the visible canvas so even-odd fill never paints inside the boundary.
    rect(visible, clip);
    rect(bounds, clip);
    context.clip(clip, 'evenodd');
  };
  context.globalAlpha = 1;
  if (inner) {
    context.save();
    context.beginPath();
    context.rect(machine.minX, 0, machine.maxX - machine.minX, machine.maxY - machine.minY);
    context.clip();
    outside(inner);
    context.strokeStyle = '#f6c26a';
    context.lineWidth = 1.8 / scale;
    context.stroke(work);
    context.restore();
  }
  if (!overflow.working && !overflow.travel) return;
  context.save();
  outside(machine);
  context.strokeStyle = '#ff767d';
  context.lineWidth = 2 / scale;
  if (overflow.working) context.stroke(work);
  if (overflow.travel) {
    context.setLineDash([3 / scale, 3 / scale]);
    context.lineWidth = 1.4 / scale;
    context.stroke(travel);
  }
  context.restore();
}

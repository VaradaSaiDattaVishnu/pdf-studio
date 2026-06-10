/*
 * crispRender — pure helpers to rasterize a PDF page (or a sub-rect of it) at an
 * arbitrary pixel scale, off the main paint path, cancelably.
 *
 * Coordinate note (see types/index.ts): rects passed in are in LOGICAL
 * (BASE_SCALE) page coords. The logical→device factor is f = scale / BASE_SCALE,
 * so a logical length L rasterizes to L*f device px. The returned ImageBitmap is
 * blitted onto crispCanvas whose backing store = baseW*f × baseH*f and whose CSS
 * box stays baseW × baseH — the wrapper's transform:scale(cssScale) then lands it
 * pixel-aligned over the instant base layer.
 */
import type * as pdfjsLib from 'pdfjs-dist';
import {
  BASE_SCALE,
  SCALE_BUCKETS,
  TILE_SIZE,
  MAX_PIXEL_SCALE,
  type TileSpec,
  type VisibleRect,
} from '../types';

/** Snap a requested scale UP to the nearest quantized bucket (never render below request). */
export function scaleBucketFor(scale: number): number {
  const s = Math.min(MAX_PIXEL_SCALE, Math.max(BASE_SCALE, scale));
  for (const b of SCALE_BUCKETS) if (b >= s - 1e-3) return b;
  return SCALE_BUCKETS[SCALE_BUCKETS.length - 1];
}

// One in-flight render task per page — a fast zoom in→out must abort the
// superseded high-scale render before the next, or pdf.js throws
// "Cannot use the same canvas during multiple render() operations".
const activeTasks = new Map<number, { cancel: () => void }>();

function makeOffscreen(w: number, h: number): {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
} {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h);
    return { canvas: c, ctx: c.getContext('2d')! };
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { canvas: c, ctx: c.getContext('2d')! };
}

/**
 * Render the whole page (rect=null) or a logical sub-rect at `scale` device-px/pt.
 * Returns null if the render was cancelled/superseded.
 */
export async function renderPageRegion(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNum: number,
  rotation: number,
  scale: number,
  rect: VisibleRect | null
): Promise<ImageBitmap | null> {
  // Cancel any in-flight render for this page first.
  const prev = activeTasks.get(pageNum);
  if (prev) {
    prev.cancel();
    activeTasks.delete(pageNum);
  }

  const page = await pdfDoc.getPage(pageNum);
  const vp = page.getViewport({ scale, rotation });
  const f = scale / BASE_SCALE; // logical → device

  // Output canvas size + device offset (for sub-rect tiles).
  let cw: number;
  let ch: number;
  let offX = 0;
  let offY = 0;
  if (rect) {
    cw = Math.max(1, Math.round(rect.w * f));
    ch = Math.max(1, Math.round(rect.h * f));
    offX = rect.x * f;
    offY = rect.y * f;
  } else {
    cw = Math.round(vp.width);
    ch = Math.round(vp.height);
  }

  const { canvas, ctx } = makeOffscreen(cw, ch);

  // Additional transform shifts the page content so the rect's top-left lands at (0,0).
  const renderParams: Record<string, unknown> = {
    canvas: canvas as unknown as HTMLCanvasElement,
    canvasContext: ctx,
    viewport: vp,
  };
  if (rect) renderParams.transform = [1, 0, 0, 1, -offX, -offY];

  const task = page.render(renderParams as unknown as Parameters<typeof page.render>[0]);
  activeTasks.set(pageNum, { cancel: () => task.cancel() });

  try {
    await task.promise;
  } catch {
    // RenderingCancelledException (or superseded) → caller should ignore.
    if (activeTasks.get(pageNum)?.cancel === undefined) { /* noop */ }
    activeTasks.delete(pageNum);
    return null;
  }
  activeTasks.delete(pageNum);

  try {
    return await createImageBitmap(canvas as unknown as CanvasImageSource);
  } catch {
    return null;
  }
}

/** Split a logical visible rect into TILE_SIZE-logical tiles aligned to the page grid. */
export function tileGrid(rect: VisibleRect): TileSpec[] {
  const tiles: TileSpec[] = [];
  const tx0 = Math.floor(rect.x / TILE_SIZE);
  const ty0 = Math.floor(rect.y / TILE_SIZE);
  const tx1 = Math.floor((rect.x + rect.w - 1) / TILE_SIZE);
  const ty1 = Math.floor((rect.y + rect.h - 1) / TILE_SIZE);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      tiles.push({
        tx,
        ty,
        left: tx * TILE_SIZE,
        top: ty * TILE_SIZE,
        width: TILE_SIZE,
        height: TILE_SIZE,
        tileKey: `${tx}_${ty}`,
      });
    }
  }
  return tiles;
}

export function cancelPage(pageNum: number): void {
  const t = activeTasks.get(pageNum);
  if (t) {
    t.cancel();
    activeTasks.delete(pageNum);
  }
}

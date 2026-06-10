/*
 * Shared types + canonical constants for PDF Studio.
 *
 * THE LOAD-BEARING INVARIANT (read before touching anything):
 *   Every Fabric object coordinate is  fabric_unit = pdf_point * BASE_SCALE.
 *   The Fabric <canvas> backing store is ALWAYS baseW x baseH (= pageDims*BASE_SCALE,
 *   w/h swapped for rotation 90/270). NOTHING may call fc.setDimensions / change
 *   fc.width|height / set Fabric zoom or viewportTransform. Crisp rendering,
 *   text-edit, tools and export all depend on this. A dev assert guards it.
 *
 * BASE_SCALE lives HERE (a pure module) so the render/export/lib modules can
 * import it without pulling React in. PageRenderer re-exports it for compat.
 */
export const BASE_SCALE = 2; // render PDF at 2× for retina; the canonical Fabric scale

// ── Rendering engine tuning ──────────────────────────────────────────────
export const TILE_SIZE = 512;            // logical (BASE_SCALE) px per tile edge
export const MAX_PIXEL_SCALE = 8;        // cap on zoom*dpr raster scale (memory guard)
export const MAX_CANVAS_PIXELS = 16_000_000; // ~Chrome single-canvas area ceiling
export const MAX_CACHE_BYTES = 256 * 1024 * 1024; // 256MB raster LRU budget
export const SCALE_BUCKETS = [2, 3, 4, 6, 8] as const; // quantized crisp scales
export const TILE_THRESHOLD = 4;         // scaleBucket above which we tile the visible rect

export type ToolMode =
  | 'select'
  | 'pan'
  | 'freehand'
  | 'text'
  | 'edit-text'
  | 'sticky'
  | 'image'
  | 'rectangle'
  | 'circle'
  | 'arrow'
  | 'underline'
  | 'strikethrough'
  | 'eraser'
  | 'highlight'
  | 'measure-distance'
  | 'measure-area'
  | 'measure-perimeter';

export type MeasureUnit = 'px' | 'in' | 'cm' | 'mm' | 'pt';

// PDF coordinate space: 72 points = 1 inch
export const UNIT_FACTORS: Record<MeasureUnit, number> = {
  px: 1,
  pt: 1,
  in: 1 / 72,
  cm: 2.54 / 72,
  mm: 25.4 / 72,
};

export interface PageDims {
  width: number; // PDF points (at scale=1), UNROTATED
  height: number;
}

export interface PDFDocumentInfo {
  id: string;
  name: string;
  totalPages: number;
  pageAnnotations: Record<string, string>; // "pageNum" -> fabric JSON
  lastOpened: number;
}

// ── Rendering ─────────────────────────────────────────────────────────────
export type RasterKey = string; // `${docId}|${pageNum}|${rotation}|s${bucket}|${tileKey}`

export interface TileSpec {
  tx: number;
  ty: number;
  /** logical (BASE_SCALE) rect of this tile within the page */
  left: number;
  top: number;
  width: number;
  height: number;
  tileKey: string; // `${tx}_${ty}`
}

export interface VisibleRect {
  /** logical (BASE_SCALE) coords within the page */
  x: number;
  y: number;
  w: number;
  h: number;
}

// ── Text edit (overlay & redact) ────────────────────────────────────────────
/** The three PDF base-14 family roots we snap edited text to (1:1 with pdf-lib StandardFonts). */
export type StdFamily = 'Helvetica' | 'Times New Roman' | 'Courier New';

export interface FontInfo {
  family: StdFamily;
  bold: boolean;
  italic: boolean;
  sizePt: number; // POINTS (not BASE_SCALE px)
  color: string; // '#rrggbb'
}

export interface SrcTextData {
  _srcText: true;
  origBBox: { left: number; top: number; width: number; height: number }; // BASE_SCALE
  fontInfo: FontInfo;
  _edited: boolean;
}

export type ObjRole = 'redaction' | 'existing-text' | 'annotation' | 'image';

/** Toolbar text style; fontSize is in POINTS, multiplied by BASE_SCALE when applied to Fabric. */
export interface TextStyle {
  fontFamily: StdFamily;
  fontSize: number; // points
  bold: boolean;
  italic: boolean;
  color: string; // '#rrggbb'
}

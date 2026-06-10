/*
 * drawObjects — per-type VECTOR draw functions (rotation-0 only) + the
 * isVectorSafe heuristic + full-page raster image placement for all rotations.
 *
 * A page is drawn as vector ONLY when rotation===0 AND every object is
 * vector-safe. Otherwise the whole annotation layer is rasterized (see
 * rasterPage.ts) and stamped via placeFullPageImage so the SOURCE page stays
 * vector/crisp while the annotations become a transparent overlay.
 */
import { degrees, rgb, type PDFDocument, type PDFPage, type PDFImage } from 'pdf-lib';
import { BASE_SCALE } from '../types';
import { base64ToUint8 } from '../lib/imageUtil';
import {
  parseColor,
  mapStandardFont,
  sanitizeWinAnsi,
  isWinAnsiEncodable,
  ASCENT,
  type PDFFont,
} from './fabricToPdf';

const BS = BASE_SCALE;

// Loose shape of a serialized Fabric object (only the fields we read).
export interface FObj {
  type?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  radius?: number;
  rx?: number;
  ry?: number;
  scaleX?: number;
  scaleY?: number;
  angle?: number;
  skewX?: number;
  skewY?: number;
  flipX?: boolean;
  flipY?: boolean;
  fill?: unknown;
  stroke?: unknown;
  strokeWidth?: number;
  opacity?: number;
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: unknown;
  fontStyle?: string;
  lineHeight?: number;
  clipPath?: unknown;
  shadow?: unknown;
  data?: {
    _srcText?: boolean;
    _edited?: boolean;
    _redaction?: boolean;
    fontKey?: string;
    srcBytes?: string;
    mime?: string;
    [k: string]: unknown;
  };
}

export function isVectorSafe(o: FObj): boolean {
  if (!o || typeof o !== 'object') return false;
  if (o.clipPath || o.shadow) return false;
  if (o.fill && typeof o.fill === 'object') return false; // gradient/pattern
  if (o.skewX || o.skewY) return false;
  if (Math.abs(o.angle || 0) > 0.01) return false; // rotated object → raster (exact)
  if (o.flipX || o.flipY) return false;
  switch (o.type) {
    case 'rect':
    case 'circle':
    case 'ellipse':
      return true;
    case 'image':
      return !!o.data?.srcBytes;
    case 'textbox':
    case 'i-text':
      return isWinAnsiEncodable(String(o.text || ''));
    default:
      return false; // line, path (freehand), group (arrow/sticky), etc.
  }
}

export async function drawVectorObject(
  doc: PDFDocument,
  page: PDFPage,
  o: FObj,
  _W: number,
  H: number,
  getFont: (key: string) => Promise<PDFFont>
): Promise<void> {
  const op = o.opacity ?? 1;
  switch (o.type) {
    case 'rect': {
      const w = ((o.width || 0) * (o.scaleX || 1)) / BS;
      const h = ((o.height || 0) * (o.scaleY || 1)) / BS;
      const x = (o.left || 0) / BS;
      const y = H - (o.top || 0) / BS - h;
      page.drawRectangle({
        x,
        y,
        width: w,
        height: h,
        color: parseColor(o.fill),
        borderColor: parseColor(o.stroke),
        borderWidth: (o.strokeWidth || 0) / BS,
        opacity: op,
        borderOpacity: op,
      });
      break;
    }
    case 'circle': {
      const rx = ((o.radius || 0) * (o.scaleX || 1)) / BS;
      const ry = ((o.radius || 0) * (o.scaleY || 1)) / BS;
      const cx = (o.left || 0) / BS + rx;
      const cyTop = (o.top || 0) / BS + ry;
      page.drawEllipse({
        x: cx,
        y: H - cyTop,
        xScale: rx,
        yScale: ry,
        color: parseColor(o.fill),
        borderColor: parseColor(o.stroke),
        borderWidth: (o.strokeWidth || 0) / BS,
        opacity: op,
        borderOpacity: op,
      });
      break;
    }
    case 'ellipse': {
      const rx = ((o.rx || 0) * (o.scaleX || 1)) / BS;
      const ry = ((o.ry || 0) * (o.scaleY || 1)) / BS;
      const cx = (o.left || 0) / BS + rx;
      const cyTop = (o.top || 0) / BS + ry;
      page.drawEllipse({
        x: cx,
        y: H - cyTop,
        xScale: rx,
        yScale: ry,
        color: parseColor(o.fill),
        borderColor: parseColor(o.stroke),
        borderWidth: (o.strokeWidth || 0) / BS,
        opacity: op,
        borderOpacity: op,
      });
      break;
    }
    case 'textbox':
    case 'i-text': {
      const key = o.data?.fontKey ?? mapStandardFont(o.fontFamily, o.fontWeight, o.fontStyle);
      const font = await getFont(key);
      const sizePt = ((o.fontSize || 12) / BS) * (o.scaleY || 1);
      const x = (o.left || 0) / BS;
      const baselineY = H - (o.top || 0) / BS - sizePt * ASCENT;
      const maxWidth = ((o.width || 0) * (o.scaleX || 1)) / BS;
      page.drawText(sanitizeWinAnsi(o.text || ''), {
        x,
        y: baselineY,
        size: sizePt,
        font,
        color: parseColor(o.fill) || rgb(0, 0, 0),
        opacity: op,
        lineHeight: sizePt * (o.lineHeight || 1.16),
        maxWidth: maxWidth > 0 ? maxWidth : undefined,
      });
      break;
    }
    case 'image': {
      const b64 = o.data?.srcBytes;
      if (!b64) break;
      const bytes = base64ToUint8(b64);
      const img: PDFImage =
        o.data?.mime === 'image/jpeg' ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
      const w = ((o.width || 0) * (o.scaleX || 1)) / BS;
      const h = ((o.height || 0) * (o.scaleY || 1)) / BS;
      const x = (o.left || 0) / BS;
      const y = H - (o.top || 0) / BS - h;
      page.drawImage(img, { x, y, width: w, height: h, opacity: op });
      break;
    }
    default:
      break;
  }
}

/**
 * Place a full-page transparent annotation PNG so it lines up after the viewer
 * applies /Rotate. `img` is in DISPLAY orientation (dims swapped for 90/270);
 * W,H are the UNROTATED page point dims. Geometry derived from rotating the
 * image about (x,y) CCW to cancel the viewer's clockwise /Rotate.
 */
export function placeFullPageImage(page: PDFPage, img: PDFImage, W: number, H: number, rot: number): void {
  const r = ((rot % 360) + 360) % 360;
  switch (r) {
    case 90:
      page.drawImage(img, { x: W, y: 0, width: H, height: W, rotate: degrees(90) });
      break;
    case 180:
      page.drawImage(img, { x: W, y: H, width: W, height: H, rotate: degrees(180) });
      break;
    case 270:
      page.drawImage(img, { x: 0, y: H, width: H, height: W, rotate: degrees(270) });
      break;
    default:
      page.drawImage(img, { x: 0, y: 0, width: W, height: H });
      break;
  }
}

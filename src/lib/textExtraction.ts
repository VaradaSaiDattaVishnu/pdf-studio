/*
 * textExtraction — turn a page's pdf.js text content into editable LINES in
 * BASE_SCALE Fabric coordinates, the closest standard font, and sampled colors.
 *
 * Canonical PDF→Fabric import transform (shared contract):
 *   vp = page.getViewport({ scale: BASE_SCALE, rotation })   // bakes in Y-flip + rotation
 *   [dx,dy] = Util.applyTransform([m[4],m[5]], vp.transform)  // baseline, BASE_SCALE px
 *   fontPx  = hypot(Util.transform(vp.transform, m)[2..3])    // glyph height in px
 *   boxTop  = dy - fontPx * ASCENT                            // baseline → box top
 * Fabric units are exactly device px at BASE_SCALE, i.e. pdf_point * BASE_SCALE.
 */
import * as pdfjsLib from 'pdfjs-dist';
import { BASE_SCALE, type FontInfo, type StdFamily } from '../types';

const ASCENT = 0.86; // baseline→box-top fraction (provisional, fixture-tuned)

export interface EditableLine {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontInfo: FontInfo;
}

interface DevItem {
  str: string;
  dx: number; // baseline left, BASE_SCALE px
  dy: number; // baseline y (Y-down), BASE_SCALE px
  fontPx: number;
  widthPx: number;
  rawName: string;
}

interface RawItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}

export function matchFont(name: string, _fontPx: number): { family: StdFamily; bold: boolean; italic: boolean } {
  const n = (name || '').toLowerCase();
  const family: StdFamily = /times|serif|roman|georgia|minion|garamond|book antiqua/.test(n)
    ? 'Times New Roman'
    : /courier|mono|consol/.test(n)
      ? 'Courier New'
      : 'Helvetica';
  return {
    family,
    bold: /bold|black|heavy|semibold|[7-9]00/.test(n),
    italic: /italic|oblique/.test(n),
  };
}

function resolveFontName(page: pdfjsLib.PDFPageProxy, fontId: string): string {
  try {
    const f = (page.commonObjs as { get(id: string): { name?: string } | null }).get(fontId);
    return f?.name || fontId;
  } catch {
    return fontId;
  }
}

export function extractLines(
  textContent: { items: unknown[] },
  vp: { transform: number[]; scale: number },
  page: pdfjsLib.PDFPageProxy,
  pdfCanvas: HTMLCanvasElement | null
): EditableLine[] {
  const raw = (textContent.items as RawItem[]).filter((it) => it && typeof it.str === 'string' && it.str.trim());

  const dev: DevItem[] = raw.map((it) => {
    const m = it.transform;
    // pdfjs-dist@5 mistypes Util.applyTransform/transform as void; runtime returns number[].
    const applied = (pdfjsLib.Util.applyTransform as unknown as (p: number[], m: number[]) => number[])([m[4], m[5]], vp.transform);
    const [dx, dy] = applied;
    const tm = (pdfjsLib.Util.transform as unknown as (a: number[], b: number[]) => number[])(vp.transform, m);
    const fontPx = Math.hypot(tm[2], tm[3]) || Math.abs(m[3]) * vp.scale || 12 * BASE_SCALE;
    const widthPx = (it.width || 0) * vp.scale;
    return { str: it.str, dx, dy, fontPx, widthPx, rawName: resolveFontName(page, it.fontName) };
  });

  // top→bottom (dy asc, Y already flipped), then left→right within a line band
  dev.sort((a, b) => (Math.abs(a.dy - b.dy) > a.fontPx * 0.5 ? a.dy - b.dy : a.dx - b.dx));

  interface Cur {
    text: string;
    left: number;
    baseDy: number;
    right: number;
    fontPx: number;
    rawName: string;
  }
  const lines: EditableLine[] = [];
  let cur: Cur | null = null;

  const finalize = (c: Cur): EditableLine => {
    const top = c.baseDy - c.fontPx * ASCENT;
    const bbox = { left: c.left, top, width: Math.max(2, c.right - c.left), height: c.fontPx };
    const color = pdfCanvas ? sampleInkColor(pdfCanvas, bbox) : '#000000';
    return { text: c.text, ...bbox, fontInfo: { ...matchFont(c.rawName, c.fontPx), sizePt: c.fontPx / BASE_SCALE, color } };
  };

  for (const it of dev) {
    if (
      cur &&
      Math.abs(it.dy - cur.baseDy) <= cur.fontPx * 0.5 &&
      it.dx - cur.right < it.fontPx * 0.9
    ) {
      const gap = it.dx - cur.right;
      cur.text += (gap > it.fontPx * 0.25 ? ' ' : '') + it.str;
      cur.right = it.dx + it.widthPx;
      cur.fontPx = Math.max(cur.fontPx, it.fontPx);
    } else {
      if (cur) lines.push(finalize(cur));
      cur = { text: it.str, left: it.dx, baseDy: it.dy, right: it.dx + it.widthPx, fontPx: it.fontPx, rawName: it.rawName };
    }
  }
  if (cur) lines.push(finalize(cur));
  return lines;
}

type BBox = { left: number; top: number; width: number; height: number };

/** Lightest corner pixel ≈ page background, for the redaction cover fill. */
export function sampleBgColor(canvas: HTMLCanvasElement | null, b: BBox): string {
  if (!canvas) return 'rgb(255,255,255)';
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 'rgb(255,255,255)';
  const pts = [
    [b.left + 2, b.top + 2],
    [b.left + b.width - 2, b.top + 2],
    [b.left + 2, b.top + b.height - 2],
    [b.left + b.width - 2, b.top + b.height - 2],
  ];
  let best = [255, 255, 255];
  let bestLum = -1;
  for (const [x, y] of pts) {
    try {
      const d = ctx.getImageData(Math.max(0, x | 0), Math.max(0, y | 0), 1, 1).data;
      const lum = d[0] + d[1] + d[2];
      if (lum > bestLum) {
        bestLum = lum;
        best = [d[0], d[1], d[2]];
      }
    } catch { /* out of bounds */ }
  }
  return `rgb(${best[0]},${best[1]},${best[2]})`;
}

/** Darkest pixel along the x-height band ≈ ink color, for the replacement text. */
export function sampleInkColor(canvas: HTMLCanvasElement | null, b: BBox): string {
  if (!canvas) return '#000000';
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return '#000000';
  let best = [0, 0, 0];
  let darkest = Infinity;
  for (let i = 1; i < 8; i++) {
    const x = b.left + (b.width * i) / 8;
    const y = b.top + b.height * 0.55;
    try {
      const d = ctx.getImageData(Math.max(0, x | 0), Math.max(0, y | 0), 1, 1).data;
      const lum = d[0] + d[1] + d[2];
      if (lum < darkest) {
        darkest = lum;
        best = [d[0], d[1], d[2]];
      }
    } catch { /* out of bounds */ }
  }
  return `#${best.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

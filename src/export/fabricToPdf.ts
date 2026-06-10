/*
 * fabricToPdf — the CANONICAL inverse transform + style mapping for export.
 *
 * Fabric: top-left origin, Y-down, units = pt * BASE_SCALE.
 * pdf-lib: bottom-left origin, Y-up, units = pt. Page native (unrotated) size = pageDims.
 *
 * Vector drawing only ever runs at viewer rotation 0 (any non-zero rotation
 * routes the whole page to the raster fallback). So fabricPtToPdf needs only the
 * rotation-0 case. The 4-rotation canvas→pdf math (used to place the raster
 * overlay) was derived directly from pdf.js PageViewport matrices, not guessed.
 */
import { rgb, StandardFonts, type PDFFont, type Color } from 'pdf-lib';
import { BASE_SCALE } from '../types';

/** Rotation-0 Fabric point → PDF user-space point. pageH in POINTS. */
export function fabricPtToPdf(fx: number, fy: number, pageH: number): { x: number; y: number } {
  return { x: fx / BASE_SCALE, y: pageH - fy / BASE_SCALE };
}

/** Baseline ascent fraction — MUST match textExtraction.ASCENT so edited text
 *  lands on the original baseline. */
export const ASCENT = 0.86;

export function parseColor(c: unknown): Color | undefined {
  if (!c || typeof c !== 'string') return undefined;
  const s = c.trim().toLowerCase();
  if (s === '' || s === 'transparent' || s === 'none') return undefined;
  if (s.startsWith('#')) {
    let h = s.slice(1);
    if (h.length === 3) h = h.split('').map((ch) => ch + ch).join('');
    if (h.length !== 6) return undefined;
    const n = parseInt(h, 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(',').map((p) => parseFloat(p));
    if (parts.length >= 3) return rgb((parts[0] || 0) / 255, (parts[1] || 0) / 255, (parts[2] || 0) / 255);
  }
  return undefined;
}

type StandardFontKey = keyof typeof StandardFonts;

export function mapStandardFont(family: unknown, weight: unknown, style: unknown): StandardFontKey {
  const fam = String(family || '');
  const w = String(weight ?? '');
  const bold = w === 'bold' || /bold/i.test(w) || (Number(weight) >= 700);
  const italic = style === 'italic' || style === 'oblique';
  if (/times|serif|roman|georgia|garamond|minion/i.test(fam)) {
    return (bold && italic ? 'TimesRomanBoldItalic' : bold ? 'TimesRomanBold' : italic ? 'TimesRomanItalic' : 'TimesRoman') as StandardFontKey;
  }
  if (/courier|mono|consol/i.test(fam)) {
    return (bold && italic ? 'CourierBoldOblique' : bold ? 'CourierBold' : italic ? 'CourierOblique' : 'Courier') as StandardFontKey;
  }
  return (bold && italic ? 'HelveticaBoldOblique' : bold ? 'HelveticaBold' : italic ? 'HelveticaOblique' : 'Helvetica') as StandardFontKey;
}

/** Map common non-WinAnsi punctuation to ASCII; replace anything else risky with '?'. */
export function sanitizeWinAnsi(s: string): string {
  return (s || '')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—―]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
    .replace(/[•]/g, '*');
}

/** True if every char is representable in WinAnsi (≤ 0xFF). Non-encodable text → raster page. */
export function isWinAnsiEncodable(s: string): boolean {
  return !/[^\x00-\xFF]/.test(sanitizeWinAnsi(s));
}

export type { PDFFont };

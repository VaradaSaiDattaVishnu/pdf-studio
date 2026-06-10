/*
 * exportPdf — bake all annotations / text edits / images into a NEW PDF.
 *
 * Loads the ORIGINAL bytes with pdf-lib (source pages stay vector/crisp) and
 * draws on top. Per page: if rotation===0 and every drawable object is
 * vector-safe → vector ops (crisp, edited text stays selectable); otherwise →
 * a transparent raster overlay stamped over the still-vector source page.
 *
 * Un-edited existing-text overlays are skipped so original glyphs (incl.
 * CJK/Devanagari, which live untouched in the source content stream) render and
 * are never doubled.
 */
import { PDFDocument, StandardFonts, degrees, type PDFFont } from 'pdf-lib';
import type { PageDims } from '../types';
import { isVectorSafe, drawVectorObject, placeFullPageImage, type FObj } from './drawObjects';
import { rasterPagePng } from './rasterPage';

export async function exportPdf(
  originalBytes: ArrayBuffer | Uint8Array,
  pagesFabricJson: Record<number, string>,
  pageDims: PageDims[],
  rotation: number
): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(originalBytes, { updateMetadata: false });

  const fontCache = new Map<string, PDFFont>();
  const getFont = async (key: string): Promise<PDFFont> => {
    let f = fontCache.get(key);
    if (!f) {
      const std = (StandardFonts as Record<string, string>)[key] ?? StandardFonts.Helvetica;
      f = await pdf.embedFont(std);
      fontCache.set(key, f);
    }
    return f;
  };

  const pages = pdf.getPages();
  const rot = (((rotation || 0) % 360) + 360) % 360;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const dims = pageDims[i] || { width: page.getWidth(), height: page.getHeight() };
    if (rot !== 0) page.setRotation(degrees(rot)); // match the app's rotated view

    const json = pagesFabricJson[i + 1];
    if (!json) continue;

    let objs: FObj[];
    try {
      objs = (JSON.parse(json).objects ?? []) as FObj[];
    } catch {
      continue;
    }

    // Drop un-edited existing-text overlays (original glyphs come from the source).
    const drawable = objs.filter((o) => !(o.data?._srcText && !o.data?._edited));
    if (drawable.length === 0) continue;

    const allVector = rot === 0 && drawable.every(isVectorSafe);
    if (allVector) {
      for (const o of drawable) {
        // eslint-disable-next-line no-await-in-loop
        await drawVectorObject(pdf, page, o, dims.width, dims.height, getFont);
      }
    } else {
      const png = await rasterPagePng(json, dims, rot);
      const img = await pdf.embedPng(png);
      placeFullPageImage(page, img, dims.width, dims.height, rot);
    }
  }

  return pdf.save();
}

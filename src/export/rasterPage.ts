/*
 * rasterPage — render a page's Fabric annotation layer to a transparent PNG for
 * full-page stamping over the still-vector source page (the raster fallback).
 *
 * Un-edited existing-text overlays are dropped so we don't double the original
 * glyphs. Renders at EXPORT_DPI via Fabric's multiplier (a crisp vector
 * re-render, not a pixel upscale).
 */
import { StaticCanvas } from 'fabric';
import { BASE_SCALE, type PageDims } from '../types';
import { base64ToUint8 } from '../lib/imageUtil';

const EXPORT_DPI = 200;

export async function rasterPagePng(json: string, dims: PageDims, rotation: number): Promise<Uint8Array> {
  const swapped = rotation === 90 || rotation === 270;
  const baseW = Math.round((swapped ? dims.height : dims.width) * BASE_SCALE);
  const baseH = Math.round((swapped ? dims.width : dims.height) * BASE_SCALE);

  let parsed: { objects?: Array<{ data?: { _srcText?: boolean; _edited?: boolean } }>; background?: string };
  try {
    parsed = JSON.parse(json);
  } catch {
    parsed = { objects: [] };
  }
  parsed.objects = (parsed.objects || []).filter((o) => !(o.data?._srcText && !o.data?._edited));
  parsed.background = ''; // transparent overlay

  const el = document.createElement('canvas');
  const fc = new StaticCanvas(el, {
    width: baseW,
    height: baseH,
    enableRetinaScaling: false,
    backgroundColor: '',
  });
  try {
    await fc.loadFromJSON(parsed);
    fc.backgroundColor = '';
    fc.renderAll();
    const multiplier = EXPORT_DPI / 72 / BASE_SCALE;
    const dataUrl = fc.toDataURL({ format: 'png', multiplier });
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    return base64ToUint8(b64);
  } finally {
    fc.dispose();
  }
}

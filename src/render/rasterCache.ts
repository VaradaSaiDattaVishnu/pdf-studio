/*
 * rasterCache — byte-budgeted LRU of rendered page/tile ImageBitmaps.
 *
 * Replaces the old inline `Map<string, ImageBitmap>` in PDFViewer. Keyed by
 *   `${docId}|${pageNum}|${rotation}|s${scaleBucket}|${tileKey}`
 * where tileKey is 'full' for a whole-page raster or `${tx}_${ty}` for a tile.
 *
 * Eviction is by BYTES (w*h*4), not entry count — a single bucket-8 page can be
 * 200MB while a thumbnail tile is 256KB, so a count cap is meaningless. Pinned
 * keys (the visible pages' base 2× rasters) are NEVER evicted, guaranteeing the
 * instant low-res layer never blanks during a crisp re-render.
 *
 * This is a VIEW cache only. Export never reads it (its rasters are screen-res
 * and may be clipped to the visible rect).
 */
import { MAX_CACHE_BYTES } from '../types';

interface Entry {
  bmp: ImageBitmap;
  bytes: number;
}

// Insertion-ordered Map gives us LRU: delete+set on access moves to the end.
const entries = new Map<string, Entry>();
const pinned = new Set<string>();
let totalBytes = 0;

export function bytesFor(width: number, height: number): number {
  return Math.max(1, Math.round(width * height * 4));
}

export function get(key: string): ImageBitmap | undefined {
  const e = entries.get(key);
  if (!e) return undefined;
  // touch → most-recently-used
  entries.delete(key);
  entries.set(key, e);
  return e.bmp;
}

export function has(key: string): boolean {
  return entries.has(key);
}

export function set(key: string, bmp: ImageBitmap, bytes?: number): void {
  const prev = entries.get(key);
  if (prev) {
    totalBytes -= prev.bytes;
    if (prev.bmp !== bmp) prev.bmp.close?.();
    entries.delete(key);
  }
  const b = bytes ?? bytesFor(bmp.width, bmp.height);
  entries.set(key, { bmp, bytes: b });
  totalBytes += b;
  evictToCap();
}

export function pin(key: string): void {
  pinned.add(key);
}

export function unpin(key: string): void {
  pinned.delete(key);
}

/** Evict least-recently-used, never-pinned entries until under MAX_CACHE_BYTES. */
export function evictToCap(): void {
  if (totalBytes <= MAX_CACHE_BYTES) return;
  for (const key of entries.keys()) {
    if (totalBytes <= MAX_CACHE_BYTES) break;
    if (pinned.has(key)) continue;
    const e = entries.get(key)!;
    entries.delete(key);
    totalBytes -= e.bytes;
    e.bmp.close?.();
  }
}

/** Drop everything for a document (on doc switch / unmount). */
export function clearDoc(docId: string): void {
  const prefix = `${docId}|`;
  for (const key of [...entries.keys()]) {
    if (!key.startsWith(prefix)) continue;
    const e = entries.get(key)!;
    entries.delete(key);
    pinned.delete(key);
    totalBytes -= e.bytes;
    e.bmp.close?.();
  }
}

export function stats() {
  return { count: entries.size, totalBytes, pinned: pinned.size };
}

// Key builders keep the format in one place.
export function keyFor(
  docId: string,
  pageNum: number,
  rotation: number,
  scaleBucket: number,
  tileKey = 'full'
): string {
  return `${docId}|${pageNum}|${rotation}|s${scaleBucket}|${tileKey}`;
}

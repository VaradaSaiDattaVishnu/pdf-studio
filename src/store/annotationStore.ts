import localforage from 'localforage';
import type { PDFDocumentInfo } from '../types';

const store = localforage.createInstance({
  name: 'pdf-studio',
  storeName: 'documents',
});

export async function createOrGetDocument(
  docId: string,
  name: string,
  totalPages: number
): Promise<PDFDocumentInfo> {
  const existing = await store.getItem<PDFDocumentInfo>(docId);
  if (existing) {
    existing.lastOpened = Date.now();
    existing.totalPages = totalPages;
    await store.setItem(docId, existing);
    return existing;
  }
  const doc: PDFDocumentInfo = {
    id: docId,
    name,
    totalPages,
    pageAnnotations: {},
    lastOpened: Date.now(),
  };
  await store.setItem(docId, doc);
  return doc;
}

export async function savePageAnnotations(
  docId: string,
  pageNumber: number,
  canvasJSON: string
): Promise<void> {
  const doc = await store.getItem<PDFDocumentInfo>(docId);
  if (!doc) return;
  doc.pageAnnotations[String(pageNumber)] = canvasJSON;
  doc.lastOpened = Date.now();
  await store.setItem(docId, doc);
}

export async function loadPageAnnotations(
  docId: string,
  pageNumber: number
): Promise<string | null> {
  const doc = await store.getItem<PDFDocumentInfo>(docId);
  if (!doc) return null;
  return doc.pageAnnotations[String(pageNumber)] || null;
}

/**
 * Load EVERY page's Fabric JSON for a doc, keyed by numeric page. Used by PDF
 * export so unmounted pages (outside the virtualized window) are still baked in.
 * Note: persisted JSON now embeds per-object `data` metadata (role, _srcText,
 * _edited, srcBytes, fontInfo) — saved via fc.toJSON(['data']).
 */
export async function loadAllPageAnnotations(
  docId: string
): Promise<Record<number, string>> {
  const doc = await store.getItem<PDFDocumentInfo>(docId);
  if (!doc) return {};
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(doc.pageAnnotations)) {
    const n = Number(k);
    if (Number.isFinite(n) && v) out[n] = v;
  }
  return out;
}

export async function exportAllAnnotations(
  docId: string
): Promise<string | null> {
  const doc = await store.getItem<PDFDocumentInfo>(docId);
  if (!doc) return null;
  return JSON.stringify(doc.pageAnnotations, null, 2);
}

export async function importAllAnnotations(
  docId: string,
  json: string
): Promise<void> {
  const doc = await store.getItem<PDFDocumentInfo>(docId);
  if (!doc) return;
  const parsed = JSON.parse(json);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid annotation format: expected an object with page keys');
  }
  doc.pageAnnotations = parsed;
  await store.setItem(docId, doc);
}

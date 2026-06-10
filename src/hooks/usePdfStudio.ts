/*
 * usePdfStudio — single source of truth for the PDF Studio viewer state.
 *
 * Owns: pdfDoc, doc metadata, page dims, zoom/rotation/tool/style state,
 * the toolbar's TextStyle, viewer imperative ref, AND the cloned original
 * PDF bytes (kept for export). Standalone App, embedded host, future routes
 * all flow through this hook.
 *
 * The buffer-clone (data.slice(0)) MUST happen BEFORE pdfjs.getDocument
 * detaches the ArrayBuffer — see UPGRADE_PLAN.md "Known traps". Without it
 * Download PDF fails on the SECOND open because the source bytes are gone.
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFViewerHandle } from '../components/PDFViewer';
import type { ToolMode, MeasureUnit, PageDims, TextStyle } from '../types';
import {
  createOrGetDocument,
  exportAllAnnotations,
  importAllAnnotations,
  loadAllPageAnnotations,
} from '../store/annotationStore';
import { exportPdf } from '../export/exportPdf';

// pdf.js worker (once, on module load — safe for both SPA and lib entry)
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.mjs',
  import.meta.url
).toString();

export interface UsePdfStudioOptions {
  initialData?: ArrayBuffer;
  initialName?: string;
  onClose?: () => void;
}

export interface PdfStudioState {
  docId: string;
  docName: string;
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  totalPages: number;
  pageDims: PageDims[];
  currentPage: number;
  zoom: number;
  rotation: number;
  tool: ToolMode;
  color: string;
  strokeWidth: number;
  fontSize: number;
  opacity: number;
  measureUnit: MeasureUnit;
  textStyle: TextStyle;
  showSidebar: boolean;
  loadingDoc: boolean;
  importKey: number;
}

export interface PdfStudioSetters {
  setZoom: (z: number) => void;
  setRotation: (r: number) => void;
  setTool: (t: ToolMode) => void;
  setColor: (c: string) => void;
  setStrokeWidth: (w: number) => void;
  setFontSize: (s: number) => void;
  setOpacity: (o: number) => void;
  setMeasureUnit: (u: MeasureUnit) => void;
  setTextStyle: (s: TextStyle) => void;
  setCurrentPage: (n: number) => void;
  setShowSidebar: (v: boolean | ((p: boolean) => boolean)) => void;
}

export interface PdfStudioHandlers {
  handleFileLoad: (data: ArrayBuffer, name: string) => Promise<void>;
  handleExportJSON: () => Promise<void>;
  handleImport: () => Promise<void>;
  handleDownloadPdf: () => Promise<void>;
  handleKeyDown: (e: React.KeyboardEvent) => void;
  handleClose: () => Promise<void>;
  scrollToPage: (n: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onAddImage: (file: File) => void;
  onApplyTextStyle: (style: TextStyle) => void;
}

export interface PdfStudioApi {
  state: PdfStudioState;
  setters: PdfStudioSetters;
  handlers: PdfStudioHandlers;
  viewerRef: React.RefObject<PDFViewerHandle | null>;
}

const DEFAULT_TEXT_STYLE: TextStyle = {
  fontFamily: 'Helvetica',
  fontSize: 16,
  bold: false,
  italic: false,
  color: '#1E293B',
};

export default function usePdfStudio(opts: UsePdfStudioOptions = {}): PdfStudioApi {
  const { initialData, initialName, onClose } = opts;

  const [docId, setDocId] = useState('');
  const [docName, setDocName] = useState('');
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [pageDims, setPageDims] = useState<PageDims[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [tool, setTool] = useState<ToolMode>('select');
  const [color, setColor] = useState('#E8712A');
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [fontSize, setFontSize] = useState(16);
  const [opacity, setOpacity] = useState(1);
  const [measureUnit, setMeasureUnit] = useState<MeasureUnit>('in');
  const [textStyle, setTextStyle] = useState<TextStyle>(DEFAULT_TEXT_STYLE);
  const [showSidebar, setShowSidebar] = useState(true);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [importKey, setImportKey] = useState(0);

  const viewerRef = useRef<PDFViewerHandle>(null);
  const originalBytesRef = useRef<ArrayBuffer | null>(null);
  const autoLoadedRef = useRef(false);

  const handleFileLoad = useCallback(async (data: ArrayBuffer, name: string) => {
    setLoadingDoc(true);
    try {
      // CRITICAL: clone before pdfjs takes the buffer (it detaches the original).
      const original = data.slice(0);
      originalBytesRef.current = original;

      const doc = await pdfjsLib.getDocument({
        data,
        cMapUrl: './cmaps/',
        cMapPacked: true,
        standardFontDataUrl: './standard_fonts/',
      }).promise;

      const dims: PageDims[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 1, rotation: 0 });
        dims.push({ width: vp.width, height: vp.height });
      }

      const id = name.replace(/[^a-zA-Z0-9]/g, '_') + '_' + original.byteLength;
      await createOrGetDocument(id, name, doc.numPages);

      setPdfDoc(doc);
      setDocId(id);
      setDocName(name);
      setTotalPages(doc.numPages);
      setPageDims(dims);
      setCurrentPage(1);
      setRotation(0);
      setZoom(1);
      setTool('select');
    } catch (e) {
      console.error('Failed to load PDF:', e);
      alert('Failed to load PDF: ' + (e as Error).message);
    }
    setLoadingDoc(false);
  }, []);

  // One-shot auto-load when an initial buffer is provided (embedded mode).
  useEffect(() => {
    if (initialData && !autoLoadedRef.current) {
      autoLoadedRef.current = true;
      void handleFileLoad(initialData, initialName || 'document.pdf');
    }
  }, [initialData, initialName, handleFileLoad]);

  const handleExportJSON = useCallback(async () => {
    if (!docId) return;
    await viewerRef.current?.saveAll();
    const json = await exportAllAnnotations(docId);
    if (!json) return;
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = `${docName.replace(/\.pdf$/i, '')}-annotations.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [docId, docName]);

  const handleImport = useCallback(async () => {
    if (!docId) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        JSON.parse(text);
        await importAllAnnotations(docId, text);
        setImportKey((k) => k + 1);
      } catch (err) {
        alert('Failed to import annotations: ' + (err as Error).message);
      }
    };
    input.click();
  }, [docId]);

  const handleDownloadPdf = useCallback(async () => {
    if (!docId || !originalBytesRef.current) {
      alert('No document loaded.');
      return;
    }
    setLoadingDoc(true);
    try {
      await viewerRef.current?.saveAll();
      const all = await loadAllPageAnnotations(docId);
      // Clone again so pdf-lib never detaches our retained buffer.
      const bytes = await exportPdf(originalBytesRef.current.slice(0), all, pageDims, rotation);
      const ab = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(ab).set(bytes);
      const blob = new Blob([ab], { type: 'application/pdf' });
      const a = document.createElement('a');
      const url = URL.createObjectURL(blob);
      a.href = url;
      a.download = `${docName.replace(/\.pdf$/i, '') || 'document'}-edited.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (e) {
      console.error('Download PDF failed:', e);
      alert('Download failed: ' + (e as Error).message);
    }
    setLoadingDoc(false);
  }, [docId, docName, pageDims, rotation]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if ((e.target as HTMLElement).closest?.('.canvas-container')) return;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      viewerRef.current?.deleteSelected();
    } else if (e.key === 'Escape') {
      setTool('select');
    } else if (e.key === 'Enter' && tool.startsWith('measure-')) {
      viewerRef.current?.finishMeasurement();
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      viewerRef.current?.undo();
    } else if (((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z') ||
               ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y')) {
      e.preventDefault();
      viewerRef.current?.redo();
    }
  }, [tool]);

  const handleClose = useCallback(async () => {
    await viewerRef.current?.saveAll();
    pdfDoc?.destroy();
    setPdfDoc(null);
    setDocId('');
    setDocName('');
    setTotalPages(0);
    setPageDims([]);
    originalBytesRef.current = null;
    autoLoadedRef.current = false;
    if (onClose) onClose();
  }, [pdfDoc, onClose]);

  const scrollToPage = useCallback((n: number) => {
    viewerRef.current?.scrollToPage(n);
  }, []);

  const onUndo = useCallback(() => viewerRef.current?.undo(), []);
  const onRedo = useCallback(() => viewerRef.current?.redo(), []);
  const onAddImage = useCallback((file: File) => {
    void viewerRef.current?.addImage(file);
  }, []);
  const onApplyTextStyle = useCallback((style: TextStyle) => {
    viewerRef.current?.applyTextStyle(style);
  }, []);

  return {
    state: {
      docId, docName, pdfDoc, totalPages, pageDims, currentPage, zoom, rotation,
      tool, color, strokeWidth, fontSize, opacity, measureUnit, textStyle,
      showSidebar, loadingDoc, importKey,
    },
    setters: {
      setZoom, setRotation, setTool, setColor, setStrokeWidth, setFontSize,
      setOpacity, setMeasureUnit, setTextStyle, setCurrentPage, setShowSidebar,
    },
    handlers: {
      handleFileLoad, handleExportJSON, handleImport, handleDownloadPdf,
      handleKeyDown, handleClose, scrollToPage,
      onUndo, onRedo, onAddImage, onApplyTextStyle,
    },
    viewerRef,
  };
}

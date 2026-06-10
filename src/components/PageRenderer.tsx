/*
 * PageRenderer – owns ONE PDF page + ONE Fabric overlay.
 *
 * THREE stacked layers per page (back→front):
 *   1. pdfCanvas   – base 2× raster, shown instantly from rasterCache (CSS-scaled).
 *   2. crispCanvas – on-demand re-render of the visible region at zoom*dpr,
 *                    faded in after gestures settle (kills blur on vector PDFs).
 *   3. Fabric upper-canvas – annotations; ALWAYS at BASE_SCALE logical coords.
 *
 * LOAD-BEARING INVARIANT: the Fabric canvas backing store is ALWAYS baseW×baseH.
 * The crisp pass touches ONLY crispCanvas — never fc.width/height/zoom. See
 * types/index.ts. A dev assert guards it.
 */
import {
  useEffect,
  useRef,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  Canvas as FabricCanvas,
  Rect,
  Circle,
  Line,
  FabricText,
  FabricImage,
  PencilBrush,
  Textbox,
  Group,
} from 'fabric';
import type { FabricObject, TPointerEventInfo, TPointerEvent } from 'fabric';
import { savePageAnnotations, loadPageAnnotations } from '../store/annotationStore';
import {
  BASE_SCALE,
  TILE_THRESHOLD,
  MAX_CANVAS_PIXELS,
  UNIT_FACTORS,
  type ToolMode,
  type MeasureUnit,
  type TextStyle,
  type VisibleRect,
} from '../types';
import * as rasterCache from '../render/rasterCache';
import { scaleBucketFor, renderPageRegion, cancelPage } from '../render/crispRender';
import { extractLines, sampleBgColor } from '../lib/textExtraction';
import { fileToDownscaledImage } from '../lib/imageUtil';

export { BASE_SCALE };

export interface PageRendererHandle {
  deleteSelected: () => void;
  clearPage: () => void;
  finishMeasurement: () => void;
  saveAnnotations: () => Promise<void>;
  addImage: (file: File) => Promise<void>;
  applyTextStyle: (style: TextStyle) => void;
  undo: () => void;
  redo: () => void;
  isActive: () => boolean;
}

interface Props {
  pageNum: number;
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  docId: string;
  rotation: number;
  tool: ToolMode;
  color: string;
  strokeWidth: number;
  fontSize: number;
  opacity: number;
  measureUnit: MeasureUnit;
  textStyle: TextStyle;
  baseW: number;
  baseH: number;
  targetPixelScale: number;
  gestureActive: boolean;
  visibleRectLogical: VisibleRect | null;
  textContentCache: Map<number, { items: unknown[] }>;
  onActivePage: (n: number) => void;
  scrollContainer: HTMLDivElement | null;
}

const PageRenderer = forwardRef<PageRendererHandle, Props>(
  (
    {
      pageNum,
      pdfDoc,
      docId,
      rotation,
      tool,
      color,
      strokeWidth,
      fontSize,
      opacity,
      measureUnit,
      textStyle,
      baseW,
      baseH,
      targetPixelScale,
      gestureActive,
      visibleRectLogical,
      textContentCache,
      onActivePage,
      scrollContainer,
    },
    ref
  ) => {
    const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
    const crispCanvasRef = useRef<HTMLCanvasElement>(null);
    const fabricElRef = useRef<HTMLCanvasElement>(null);
    const fcRef = useRef<FabricCanvas | null>(null);
    const savingRef = useRef(false);
    const mountedRef = useRef(true);

    // Mutable refs for event handlers (avoids re-wiring)
    const toolR = useRef(tool);
    const colorR = useRef(color);
    const strokeR = useRef(strokeWidth);
    const fontR = useRef(fontSize);
    const opacR = useRef(opacity);
    const unitR = useRef(measureUnit);
    const styleR = useRef(textStyle);
    toolR.current = tool;
    colorR.current = color;
    strokeR.current = strokeWidth;
    fontR.current = fontSize;
    opacR.current = opacity;
    unitR.current = measureUnit;
    styleR.current = textStyle;

    const measurePtsRef = useRef<{ x: number; y: number }[]>([]);
    const measureTmpRef = useRef<FabricObject[]>([]);
    const drawingShapeRef = useRef(false);
    const scrollContainerR = useRef(scrollContainer);
    scrollContainerR.current = scrollContainer;

    // ── per-page undo/redo history ──
    const historyRef = useRef<string[]>([]);
    const historyIdxRef = useRef(-1);
    const restoringRef = useRef(false);

    const snapshot = useCallback(() => {
      if (restoringRef.current) return;
      const fc = fcRef.current;
      if (!fc) return;
      const json = JSON.stringify((fc as unknown as { toJSON: (props: string[]) => unknown }).toJSON(['data']));
      const h = historyRef.current.slice(0, historyIdxRef.current + 1);
      if (h[h.length - 1] === json) return; // no real change
      h.push(json);
      while (h.length > 40) h.shift();
      historyRef.current = h;
      historyIdxRef.current = h.length - 1;
    }, []);

    /* ── save helpers ── */
    const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const saveNow = useCallback(async () => {
      if (saveTimeoutRef.current !== undefined) clearTimeout(saveTimeoutRef.current);
      const fc = fcRef.current;
      if (!fc || savingRef.current || !mountedRef.current) return;
      savingRef.current = true;
      try {
        const json = JSON.stringify((fc as unknown as { toJSON: (props: string[]) => unknown }).toJSON(['data']));
        await savePageAnnotations(docId, pageNum, json);
      } catch (e) {
        console.error('save err', e);
      }
      savingRef.current = false;
    }, [docId, pageNum]);

    const saveSoon = useCallback(() => {
      if (saveTimeoutRef.current !== undefined) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(saveNow, 300);
    }, [saveNow]);

    /* ── mark an existing-text overlay as edited → insert a redaction cover ── */
    const markSrcEdited = useCallback((fc: FabricCanvas, o: FabricObject) => {
      const data = (o as unknown as { data?: Record<string, unknown> }).data;
      if (!data || !data._srcText || data._edited) return;
      data._edited = true;
      const bb = data.origBBox as { left: number; top: number; width: number; height: number };
      const bg = sampleBgColor(pdfCanvasRef.current, bb);
      const cover = new Rect({
        left: bb.left - 1,
        top: bb.top - 1,
        width: bb.width + 3,
        height: bb.height + 3,
        fill: bg,
        stroke: undefined,
        strokeWidth: 0,
        selectable: false,
        evented: false,
      });
      (cover as unknown as { data: Record<string, unknown> }).data = { _redaction: true, role: 'redaction' };
      const idx = fc.getObjects().indexOf(o);
      fc.insertAt(Math.max(0, idx), cover);
      fc.requestRenderAll();
    }, []);

    /* ── build the existing-text editable overlay (once, lazily) ── */
    const buildSrcTextLayer = useCallback(
      async (fc: FabricCanvas) => {
        const tagged = fc as unknown as { __srcBuilt?: boolean };
        if (tagged.__srcBuilt) return;
        if (rotation !== 0) return; // edit-text gated to rotation 0 (v1)
        tagged.__srcBuilt = true;
        try {
          let tc = textContentCache.get(pageNum);
          const page = await pdfDoc.getPage(pageNum);
          if (!tc) {
            tc = (await page.getTextContent()) as { items: unknown[] };
            textContentCache.set(pageNum, tc);
          }
          const vp = page.getViewport({ scale: BASE_SCALE, rotation });
          const lines = extractLines(tc, vp, page, pdfCanvasRef.current);
          for (const ln of lines) {
            const tb = new Textbox(ln.text, {
              left: ln.left,
              top: ln.top,
              width: ln.width + 4,
              fontSize: ln.fontInfo.sizePt * BASE_SCALE,
              fontFamily: ln.fontInfo.family,
              fontWeight: ln.fontInfo.bold ? 'bold' : 'normal',
              fontStyle: ln.fontInfo.italic ? 'italic' : 'normal',
              fill: ln.fontInfo.color,
              editable: true,
              selectable: true,
              evented: true,
              backgroundColor: '',
            });
            (tb as unknown as { data: Record<string, unknown> }).data = {
              _srcText: true,
              role: 'existing-text',
              origBBox: { left: ln.left, top: ln.top, width: ln.width, height: ln.height },
              fontInfo: ln.fontInfo,
              _edited: false,
            };
            fc.add(tb);
          }
          fc.renderAll();
        } catch (e) {
          console.error('buildSrcTextLayer', e);
        }
      },
      [pageNum, pdfDoc, rotation, textContentCache]
    );

    /* ── apply tool mode ── */
    const applyTool = useCallback(
      (fc: FabricCanvas) => {
        const t = toolR.current;
        fc.isDrawingMode = false;
        fc.selection = false;
        fc.defaultCursor = 'crosshair';
        fc.hoverCursor = 'crosshair';

        const setInert = (o: FabricObject) => {
          o.selectable = false;
          o.evented = false;
        };
        const isInert = (o: FabricObject) => {
          const d = (o as unknown as { data?: Record<string, unknown> }).data;
          return !!(d && (d._redaction || d._m));
        };

        fc.forEachObject(setInert);

        switch (t) {
          case 'select':
          case 'image': {
            // CENTRAL draggability fix: in select mode EVERY object is draggable
            // and editable, EXCEPT redaction covers and measurement helpers.
            fc.selection = true;
            fc.defaultCursor = 'default';
            fc.hoverCursor = 'move';
            fc.forEachObject((o) => {
              if (isInert(o)) return;
              o.selectable = true;
              o.evented = true;
              o.lockMovementX = false;
              o.lockMovementY = false;
              const g = o as unknown as { subTargetCheck?: boolean; interactive?: boolean; type?: string };
              if (g.type === 'group') {
                g.subTargetCheck = true;
                g.interactive = true;
              }
            });
            break;
          }
          case 'pan':
            fc.defaultCursor = 'grab';
            fc.hoverCursor = 'grab';
            break;
          case 'freehand':
            fc.isDrawingMode = true;
            if (!fc.freeDrawingBrush) fc.freeDrawingBrush = new PencilBrush(fc);
            fc.freeDrawingBrush.color = colorR.current;
            fc.freeDrawingBrush.width = strokeR.current * BASE_SCALE;
            break;
          case 'eraser':
            fc.defaultCursor = 'not-allowed';
            fc.hoverCursor = 'not-allowed';
            // objects need to be evented so findTarget hits them
            fc.forEachObject((o) => {
              if (isInert(o)) return;
              o.evented = true;
              o.selectable = false;
            });
            break;
          case 'edit-text':
            fc.selection = true;
            fc.defaultCursor = 'text';
            fc.hoverCursor = 'text';
            void buildSrcTextLayer(fc);
            fc.forEachObject((o) => {
              const d = (o as unknown as { data?: Record<string, unknown> }).data;
              const isSrc = !!(d && d._srcText);
              o.selectable = isSrc;
              o.evented = isSrc;
            });
            break;
          case 'text':
          case 'sticky':
            fc.defaultCursor = 'text';
            fc.hoverCursor = 'pointer';
            fc.forEachObject((o) => {
              if (isInert(o)) return;
              if (o.type === 'textbox' || o.type === 'i-text' || o.type === 'group') {
                o.selectable = true;
                o.evented = true;
              }
            });
            break;
          default:
            break;
        }
        fc.renderAll();
      },
      [buildSrcTextLayer]
    );

    useEffect(() => {
      if (fcRef.current) applyTool(fcRef.current);
    }, [tool, color, strokeWidth, rotation, applyTool]);

    useEffect(() => {
      const fc = fcRef.current;
      if (fc?.freeDrawingBrush && toolR.current === 'freehand') {
        fc.freeDrawingBrush.color = color;
        fc.freeDrawingBrush.width = strokeWidth * BASE_SCALE;
      }
    }, [color, strokeWidth]);

    /* ── wire Fabric events ONCE per mount ── */
    const wireEvents = useCallback(
      (fc: FabricCanvas) => {
        let sx = 0;
        let sy = 0;
        let preview: FabricObject | null = null;
        let isPanning = false;
        let panStartX = 0;
        let panStartY = 0;
        let panScrollLeft = 0;
        let panScrollTop = 0;

        fc.on('mouse:down', (opt: TPointerEventInfo<TPointerEvent>) => {
          onActivePage(pageNum);
          const t = toolR.current;

          if (t === 'pan') {
            isPanning = true;
            const e = opt.e as MouseEvent;
            panStartX = e.clientX;
            panStartY = e.clientY;
            const container = scrollContainerR.current;
            if (container) {
              panScrollLeft = container.scrollLeft;
              panScrollTop = container.scrollTop;
            }
            fc.defaultCursor = 'grabbing';
            fc.hoverCursor = 'grabbing';
            fc.renderAll();
            return;
          }

          if (t === 'eraser') {
            const found = fc.findTarget(opt.e);
            const target = ((found as unknown as { currentTarget?: FabricObject })?.currentTarget) ?? (found as unknown as FabricObject | undefined);
            if (target) {
              fc.remove(target);
              fc.requestRenderAll();
              snapshot();
              saveSoon();
            }
            return;
          }

          if (t === 'select' || t === 'freehand' || t === 'edit-text' || t === 'image') return;

          const ptr = fc.getScenePoint(opt.e);

          /* ── shapes + underline/strikethrough bars ── */
          if (
            t === 'rectangle' || t === 'circle' || t === 'arrow' || t === 'highlight' ||
            t === 'underline' || t === 'strikethrough'
          ) {
            drawingShapeRef.current = true;
            sx = ptr.x;
            sy = ptr.y;
            const sw = strokeR.current * BASE_SCALE;

            if (t === 'rectangle' || t === 'highlight') {
              preview = new Rect({
                left: sx, top: sy, width: 0, height: 0,
                fill: t === 'highlight' ? colorR.current : 'transparent',
                stroke: t === 'highlight' ? 'transparent' : colorR.current,
                strokeWidth: t === 'highlight' ? 0 : sw,
                opacity: t === 'highlight' ? 0.4 : opacR.current,
                selectable: false, evented: false,
              });
            } else if (t === 'underline' || t === 'strikethrough') {
              // thin horizontal bar; height = stroke
              preview = new Rect({
                left: sx, top: sy, width: 0, height: Math.max(2, sw),
                fill: colorR.current, stroke: 'transparent', strokeWidth: 0,
                opacity: opacR.current, selectable: false, evented: false,
              });
            } else if (t === 'circle') {
              preview = new Circle({
                left: sx, top: sy, radius: 0,
                fill: 'transparent', stroke: colorR.current,
                strokeWidth: sw, opacity: opacR.current,
                selectable: false, evented: false,
              });
            } else {
              preview = new Line([sx, sy, sx, sy], {
                stroke: colorR.current, strokeWidth: sw,
                opacity: opacR.current, selectable: false, evented: false,
              });
            }
            fc.add(preview);
            fc.renderAll();
            return;
          }

          /* ── measurement ── */
          if (t.startsWith('measure-')) {
            const pts = measurePtsRef.current;
            pts.push({ x: ptr.x, y: ptr.y });
            const dot = new Circle({
              left: ptr.x - 5 * BASE_SCALE, top: ptr.y - 5 * BASE_SCALE,
              radius: 5 * BASE_SCALE,
              fill: '#FF5722', stroke: '#fff', strokeWidth: 1,
              selectable: false, evented: false,
            });
            (dot as unknown as { data: Record<string, unknown> }).data = { _m: 1 };
            fc.add(dot);
            measureTmpRef.current.push(dot);

            if (pts.length > 1) {
              const a = pts[pts.length - 2];
              const b = pts[pts.length - 1];
              const ln = new Line([a.x, a.y, b.x, b.y], {
                stroke: '#FF5722', strokeWidth: 2 * BASE_SCALE,
                strokeDashArray: [8, 5],
                selectable: false, evented: false,
              });
              (ln as unknown as { data: Record<string, unknown> }).data = { _m: 1 };
              fc.add(ln);
              measureTmpRef.current.push(ln);

              const dist = Math.hypot(b.x - a.x, b.y - a.y);
              const factor = UNIT_FACTORS[unitR.current];
              const val = ((dist / BASE_SCALE) * factor).toFixed(1);
              const lbl = new FabricText(`${val} ${unitR.current}`, {
                left: (a.x + b.x) / 2 + 8, top: (a.y + b.y) / 2 - 18 * BASE_SCALE,
                fontSize: 13 * BASE_SCALE, fill: '#FF5722',
                backgroundColor: 'rgba(255,255,255,0.92)',
                fontFamily: 'Inter, system-ui, sans-serif', fontWeight: 'bold',
                selectable: false, evented: false,
              });
              (lbl as unknown as { data: Record<string, unknown> }).data = { _m: 1 };
              fc.add(lbl);
              measureTmpRef.current.push(lbl);
            }
            fc.renderAll();
            return;
          }
        });

        fc.on('mouse:move', (opt: TPointerEventInfo<TPointerEvent>) => {
          if (isPanning) {
            const e = opt.e as MouseEvent;
            const container = scrollContainerR.current;
            if (container) {
              container.scrollLeft = panScrollLeft - (e.clientX - panStartX);
              container.scrollTop = panScrollTop - (e.clientY - panStartY);
            }
            return;
          }
          if (!drawingShapeRef.current || !preview) return;
          const ptr = fc.getScenePoint(opt.e);
          const t = toolR.current;

          if (t === 'rectangle' || t === 'highlight') {
            const r = preview as Rect;
            const w = ptr.x - sx;
            const h = ptr.y - sy;
            r.set({ left: w >= 0 ? sx : sx + w, top: h >= 0 ? sy : sy + h, width: Math.abs(w), height: Math.abs(h) });
            r.setCoords();
          } else if (t === 'underline' || t === 'strikethrough') {
            const r = preview as Rect;
            const w = ptr.x - sx;
            r.set({ left: w >= 0 ? sx : ptr.x, width: Math.abs(w) });
            r.setCoords();
          } else if (t === 'circle') {
            const dx = ptr.x - sx;
            const dy = ptr.y - sy;
            const rad = Math.max(Math.abs(dx), Math.abs(dy)) / 2;
            (preview as Circle).set({ left: dx >= 0 ? sx : sx + dx, top: dy >= 0 ? sy : sy + dy, radius: rad });
            (preview as Circle).setCoords();
          } else if (t === 'arrow') {
            (preview as Line).set({ x2: ptr.x, y2: ptr.y });
            (preview as Line).setCoords();
          }
          fc.renderAll();
        });

        fc.on('mouse:up', (opt: TPointerEventInfo<TPointerEvent>) => {
          if (isPanning) {
            isPanning = false;
            fc.defaultCursor = 'grab';
            fc.hoverCursor = 'grab';
            fc.renderAll();
            return;
          }
          const t = toolR.current;
          const ptr = fc.getScenePoint(opt.e);

          if (drawingShapeRef.current && preview) {
            drawingShapeRef.current = false;
            let small = false;
            if (t === 'rectangle' || t === 'highlight') {
              const r = preview as Rect;
              small = (r.width ?? 0) < 4 && (r.height ?? 0) < 4;
            } else if (t === 'underline' || t === 'strikethrough') {
              small = ((preview as Rect).width ?? 0) < 4;
            } else if (t === 'circle') {
              small = ((preview as Circle).radius ?? 0) < 3;
            } else if (t === 'arrow') {
              const l = preview as Line;
              small = Math.hypot(l.x2! - l.x1!, l.y2! - l.y1!) < 5;
            }

            if (small) {
              fc.remove(preview);
            } else if (t === 'arrow') {
              const l = preview as Line;
              const dx = l.x2! - l.x1!;
              const dy = l.y2! - l.y1!;
              const a = Math.atan2(dy, dx);
              const hl = 14 * BASE_SCALE;
              const sw = strokeR.current * BASE_SCALE;
              fc.remove(preview);
              const shaft = new Line([l.x1!, l.y1!, l.x2!, l.y2!], { stroke: colorR.current, strokeWidth: sw, opacity: opacR.current, selectable: false, evented: false });
              const h1 = new Line([l.x2!, l.y2!, l.x2! - hl * Math.cos(a - Math.PI / 6), l.y2! - hl * Math.sin(a - Math.PI / 6)], { stroke: colorR.current, strokeWidth: sw, selectable: false, evented: false });
              const h2 = new Line([l.x2!, l.y2!, l.x2! - hl * Math.cos(a + Math.PI / 6), l.y2! - hl * Math.sin(a + Math.PI / 6)], { stroke: colorR.current, strokeWidth: sw, selectable: false, evented: false });
              const grp = new Group([shaft, h1, h2], { selectable: true, evented: true });
              fc.add(grp);
              preview = null;
              fc.renderAll();
              snapshot();
              saveSoon();
              return;
            } else {
              preview.set({ selectable: true, evented: true });
              preview.setCoords();
              snapshot();
              saveSoon();
            }
            preview = null;
            fc.renderAll();
            return;
          }

          /* text click-to-place */
          if (t === 'text') {
            const found = fc.findTarget(opt.e);
            const target = ((found as unknown as { currentTarget?: FabricObject })?.currentTarget) ?? (found as unknown as FabricObject | undefined);
            if (target && (target.type === 'textbox' || target.type === 'i-text')) return;
            const st = styleR.current;
            const tb = new Textbox('Type here', {
              left: ptr.x, top: ptr.y,
              fontSize: st.fontSize * BASE_SCALE,
              fill: st.color,
              fontFamily: st.fontFamily,
              fontWeight: st.bold ? 'bold' : 'normal',
              fontStyle: st.italic ? 'italic' : 'normal',
              opacity: opacR.current,
              width: 200 * BASE_SCALE,
              editable: true, selectable: true, evented: true,
            });
            (tb as unknown as { data: Record<string, unknown> }).data = { role: 'annotation' };
            fc.add(tb);
            fc.setActiveObject(tb);
            tb.enterEditing();
            tb.selectAll();
            fc.renderAll();
            snapshot();
            saveSoon();
            return;
          }

          /* sticky click-to-place */
          if (t === 'sticky') {
            const found = fc.findTarget(opt.e);
            const target = ((found as unknown as { currentTarget?: FabricObject })?.currentTarget) ?? (found as unknown as FabricObject | undefined);
            if (target) return;
            const bw = 180 * BASE_SCALE;
            const bh = 100 * BASE_SCALE;
            const bg = new Rect({ width: bw, height: bh, fill: '#FFF9C4', rx: 6 * BASE_SCALE, ry: 6 * BASE_SCALE, strokeWidth: 0 });
            const txt = new Textbox('Note', {
              width: bw - 20 * BASE_SCALE, fontSize: 14 * BASE_SCALE, fill: '#333',
              fontFamily: 'Inter, system-ui, sans-serif', left: 10 * BASE_SCALE, top: 10 * BASE_SCALE, editable: true,
            });
            const grp = new Group([bg, txt], { left: ptr.x, top: ptr.y, selectable: true, evented: true, subTargetCheck: true, interactive: true });
            (grp as unknown as { data: Record<string, unknown> }).data = { role: 'annotation', _sticky: true };
            fc.add(grp);
            fc.setActiveObject(grp);
            fc.renderAll();
            snapshot();
            saveSoon();
            return;
          }
        });

        // double-click any text (incl. inner textbox of a sticky group) to edit
        fc.on('mouse:dblclick', (opt: TPointerEventInfo<TPointerEvent>) => {
          const found = fc.findTarget(opt.e);
          let target = ((found as unknown as { currentTarget?: FabricObject })?.currentTarget) ?? (found as unknown as FabricObject | undefined);
          if (target && target.type === 'group') {
            const sub = (found as unknown as { subTargets?: FabricObject[] })?.subTargets?.[0];
            if (sub && (sub.type === 'textbox' || sub.type === 'i-text')) target = sub;
          }
          const tb = target as unknown as { type?: string; enterEditing?: () => void };
          if (tb && (tb.type === 'textbox' || tb.type === 'i-text') && tb.enterEditing) {
            fc.setActiveObject(target as FabricObject);
            tb.enterEditing();
            fc.renderAll();
          }
        });

        fc.on('path:created', () => { snapshot(); saveSoon(); });
        fc.on('object:modified', () => { snapshot(); saveSoon(); });
        fc.on('text:changed', (e: { target?: FabricObject }) => {
          if (e.target) markSrcEdited(fc, e.target);
          snapshot();
          saveSoon();
        });
      },
      [saveSoon, snapshot, markSrcEdited, pageNum, onActivePage]
    );

    /* ── render PDF base layer + init Fabric on mount ── */
    useEffect(() => {
      mountedRef.current = true;
      let cancelled = false;

      (async () => {
        if (!pdfCanvasRef.current || !fabricElRef.current) return;
        const w = baseW;
        const h = baseH;

        const c = pdfCanvasRef.current;
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d')!;

        const baseKey = rasterCache.keyFor(docId, pageNum, rotation, BASE_SCALE, 'full');
        const cached = rasterCache.get(baseKey);
        if (cached) {
          ctx.drawImage(cached, 0, 0);
        } else {
          try {
            const page = await pdfDoc.getPage(pageNum);
            if (cancelled) return;
            const vp = page.getViewport({ scale: BASE_SCALE, rotation });
            await page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
            if (cancelled) return;
            try {
              const bmp = await createImageBitmap(c);
              rasterCache.set(baseKey, bmp);
            } catch { /* ok */ }
          } catch (e) {
            console.error('pdf render', e);
            return;
          }
        }

        if (cancelled) return;

        const el = fabricElRef.current;
        el.width = w;
        el.height = h;
        const fc = new FabricCanvas(el, { width: w, height: h, selection: true });
        fcRef.current = fc;

        try {
          const json = await loadPageAnnotations(docId, pageNum);
          if (json && !cancelled) await fc.loadFromJSON(JSON.parse(json));
        } catch (e) {
          console.error('annotation load', e);
        }

        if (cancelled) { fc.dispose(); fcRef.current = null; return; }

        if (import.meta.env?.DEV && (fc.width !== w || fc.height !== h)) {
          console.error('INVARIANT VIOLATION: Fabric canvas resized', fc.width, fc.height, 'expected', w, h);
        }

        wireEvents(fc);
        applyTool(fc);
        fc.renderAll();
        // seed history index 0 with the loaded state
        historyRef.current = [JSON.stringify((fc as unknown as { toJSON: (props: string[]) => unknown }).toJSON(['data']))];
        historyIdxRef.current = 0;
      })();

      return () => {
        cancelled = true;
        mountedRef.current = false;
        cancelPage(pageNum);
        if (saveTimeoutRef.current !== undefined) clearTimeout(saveTimeoutRef.current);
        const fc = fcRef.current;
        if (fc) {
          if (!savingRef.current) {
            savingRef.current = true;
            try {
              const json = JSON.stringify((fc as unknown as { toJSON: (props: string[]) => unknown }).toJSON(['data']));
              savePageAnnotations(docId, pageNum, json)
                .catch(() => {})
                .finally(() => {
                  savingRef.current = false;
                  fc.dispose();
                });
            } catch {
              savingRef.current = false;
              fc.dispose();
            }
          } else {
            fc.dispose();
          }
          fcRef.current = null;
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pageNum, rotation, pdfDoc, docId, baseW, baseH]);

    /* ── adaptive crisp pass (additive; base layer + Fabric untouched) ── */
    useEffect(() => {
      const crisp = crispCanvasRef.current;
      if (!crisp) return;

      if (gestureActive || targetPixelScale <= BASE_SCALE) {
        crisp.style.opacity = '0';
        return;
      }

      let cancelled = false;
      const bucket = scaleBucketFor(targetPixelScale);
      const f = bucket / BASE_SCALE;

      // Decide region: full page when cheap, else just the (clamped) visible rect.
      const fullArea = baseW * f * baseH * f;
      let region: VisibleRect;
      if (bucket <= TILE_THRESHOLD && fullArea <= MAX_CANVAS_PIXELS) {
        region = { x: 0, y: 0, w: baseW, h: baseH };
      } else {
        const r = visibleRectLogical ?? { x: 0, y: 0, w: baseW, h: baseH };
        const pad = 96;
        const x = Math.max(0, Math.floor(r.x - pad));
        const y = Math.max(0, Math.floor(r.y - pad));
        const w = Math.min(baseW - x, Math.ceil(r.w + pad * 2));
        const h = Math.min(baseH - y, Math.ceil(r.h + pad * 2));
        region = { x, y, w: Math.max(1, w), h: Math.max(1, h) };
      }
      // Cap the crisp canvas area.
      const area = region.w * f * region.h * f;
      if (area > MAX_CANVAS_PIXELS) {
        const k = Math.sqrt(MAX_CANVAS_PIXELS / area);
        const cx = region.x + region.w / 2;
        const cy = region.y + region.h / 2;
        region.w = Math.max(1, Math.floor(region.w * k));
        region.h = Math.max(1, Math.floor(region.h * k));
        region.x = Math.max(0, Math.floor(cx - region.w / 2));
        region.y = Math.max(0, Math.floor(cy - region.h / 2));
      }

      const isFull = region.x === 0 && region.y === 0 && region.w === baseW && region.h === baseH;
      const tileKey = isFull ? 'full' : `${region.x}_${region.y}_${region.w}_${region.h}`;
      const key = rasterCache.keyFor(docId, pageNum, rotation, bucket, tileKey);

      (async () => {
        let bmp = rasterCache.get(key);
        if (!bmp) {
          bmp = (await renderPageRegion(pdfDoc, pageNum, rotation, bucket, isFull ? null : region)) || undefined;
          if (cancelled || !bmp) return;
          rasterCache.set(key, bmp);
        }
        if (cancelled) return;
        crisp.width = Math.round(region.w * f);
        crisp.height = Math.round(region.h * f);
        crisp.style.left = `${region.x}px`;
        crisp.style.top = `${region.y}px`;
        crisp.style.width = `${region.w}px`;
        crisp.style.height = `${region.h}px`;
        const cctx = crisp.getContext('2d');
        if (cctx) {
          cctx.clearRect(0, 0, crisp.width, crisp.height);
          cctx.drawImage(bmp, 0, 0);
        }
        crisp.style.opacity = '1';
      })();

      return () => {
        cancelled = true;
      };
    }, [targetPixelScale, gestureActive, visibleRectLogical, rotation, pageNum, baseW, baseH, docId, pdfDoc]);

    /* ── finish measurement ── */
    const finishMeasure = useCallback(() => {
      const fc = fcRef.current;
      if (!fc) return;
      const pts = measurePtsRef.current;
      measureTmpRef.current.forEach((o) => fc.remove(o));
      measureTmpRef.current = [];
      if (pts.length < 2) { measurePtsRef.current = []; fc.renderAll(); return; }

      const t = toolR.current;
      const unit = unitR.current;
      const factor = UNIT_FACTORS[unit];
      const sw = 2.5 * BASE_SCALE;

      for (let i = 0; i < pts.length - 1; i++) {
        fc.add(new Line([pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y], { stroke: '#FF5722', strokeWidth: sw, selectable: true, evented: true }));
      }
      const close = (t === 'measure-area' || t === 'measure-perimeter') && pts.length > 2;
      if (close) {
        fc.add(new Line([pts[pts.length - 1].x, pts[pts.length - 1].y, pts[0].x, pts[0].y], { stroke: '#FF5722', strokeWidth: sw, selectable: true, evented: true }));
      }

      let value = 0;
      let unitLabel = unit as string;
      if (t === 'measure-distance') {
        let total = 0;
        for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        value = (total / BASE_SCALE) * factor;
      } else if (t === 'measure-area') {
        let area = 0;
        for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; area += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
        area = Math.abs(area) / 2;
        value = (area / (BASE_SCALE * BASE_SCALE)) * factor * factor;
        unitLabel = `${unit}²`;
      } else if (t === 'measure-perimeter') {
        let perim = 0;
        const n = pts.length;
        for (let i = 0; i < n; i++) { const j = (i + 1) % n; perim += Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y); }
        value = (perim / BASE_SCALE) * factor;
      }
      const display = value < 0.01 ? '0' : value < 10 ? value.toFixed(2) : value < 1000 ? value.toFixed(1) : Math.round(value).toString();
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      fc.add(new FabricText(`${display} ${unitLabel}`, {
        left: cx, top: cy - 16 * BASE_SCALE, fontSize: 14 * BASE_SCALE, fill: '#FF5722',
        backgroundColor: 'rgba(255,255,255,0.92)', fontFamily: 'Inter, system-ui, sans-serif', fontWeight: 'bold',
        selectable: true, evented: true, padding: 4,
      }));
      for (const p of pts) {
        const dot = new Circle({ left: p.x - 5 * BASE_SCALE, top: p.y - 5 * BASE_SCALE, radius: 5 * BASE_SCALE, fill: '#FF5722', stroke: '#fff', strokeWidth: 1, selectable: false, evented: false });
        (dot as unknown as { data: Record<string, unknown> }).data = { _m: 1 };
        fc.add(dot);
      }
      measurePtsRef.current = [];
      fc.renderAll();
      snapshot();
      saveNow();
    }, [saveNow, snapshot]);

    /* ── imperative handle ── */
    useImperativeHandle(ref, () => ({
      deleteSelected() {
        const fc = fcRef.current;
        if (!fc) return;
        const objs = fc.getActiveObjects();
        if (objs.length) {
          objs.forEach((o) => fc.remove(o));
          fc.discardActiveObject();
          fc.renderAll();
          snapshot();
          saveNow();
        }
      },
      clearPage() {
        const fc = fcRef.current;
        if (!fc) return;
        fc.clear();
        (fc as unknown as { __srcBuilt?: boolean }).__srcBuilt = false;
        fc.renderAll();
        snapshot();
        saveNow();
      },
      finishMeasurement: finishMeasure,
      saveAnnotations: saveNow,
      async addImage(file: File) {
        const fc = fcRef.current;
        if (!fc) return;
        try {
          const loaded = await fileToDownscaledImage(file);
          const img = await FabricImage.fromURL(loaded.dataUrl);
          // size to ~45% of page width, centered
          const targetW = baseW * 0.45;
          const scale = Math.min(1, targetW / (img.width || targetW));
          img.set({
            left: (baseW - (img.width || targetW) * scale) / 2,
            top: (baseH - (img.height || targetW) * scale) / 2,
            scaleX: scale,
            scaleY: scale,
            selectable: true,
            evented: true,
          });
          (img as unknown as { data: Record<string, unknown> }).data = {
            role: 'image',
            srcBytes: loaded.base64,
            mime: loaded.mime,
          };
          fc.add(img);
          fc.setActiveObject(img);
          fc.renderAll();
          snapshot();
          saveNow();
        } catch (e) {
          console.error('addImage', e);
        }
      },
      applyTextStyle(style: TextStyle) {
        const fc = fcRef.current;
        if (!fc) return;
        const objs = fc.getActiveObjects();
        let changed = false;
        objs.forEach((o) => {
          if (o.type === 'textbox' || o.type === 'i-text') {
            o.set({
              fontFamily: style.fontFamily,
              fontSize: style.fontSize * BASE_SCALE,
              fontWeight: style.bold ? 'bold' : 'normal',
              fontStyle: style.italic ? 'italic' : 'normal',
              fill: style.color,
            });
            const d = (o as unknown as { data?: Record<string, unknown> }).data;
            if (d?._srcText) {
              markSrcEdited(fc, o);
              d.fontInfo = { ...(d.fontInfo as object), family: style.fontFamily, bold: style.bold, italic: style.italic, sizePt: style.fontSize, color: style.color };
            }
            changed = true;
          }
        });
        if (changed) {
          fc.renderAll();
          snapshot();
          saveNow();
        }
      },
      undo() {
        const fc = fcRef.current;
        if (!fc || historyIdxRef.current <= 0) return;
        historyIdxRef.current -= 1;
        const json = historyRef.current[historyIdxRef.current];
        restoringRef.current = true;
        fc.loadFromJSON(JSON.parse(json)).then(() => {
          restoringRef.current = false;
          applyTool(fc);
          fc.renderAll();
          saveNow();
        });
      },
      redo() {
        const fc = fcRef.current;
        if (!fc || historyIdxRef.current >= historyRef.current.length - 1) return;
        historyIdxRef.current += 1;
        const json = historyRef.current[historyIdxRef.current];
        restoringRef.current = true;
        fc.loadFromJSON(JSON.parse(json)).then(() => {
          restoringRef.current = false;
          applyTool(fc);
          fc.renderAll();
          saveNow();
        });
      },
      isActive: () => !!fcRef.current,
    }));

    return (
      <>
        <canvas ref={pdfCanvasRef} className="pdf-base" style={{ position: 'absolute', top: 0, left: 0, display: 'block' }} />
        <canvas ref={crispCanvasRef} className="pdf-crisp" style={{ position: 'absolute', top: 0, left: 0, opacity: 0, display: 'block', pointerEvents: 'none', transition: 'opacity 120ms ease' }} />
        <canvas ref={fabricElRef} style={{ position: 'absolute', top: 0, left: 0 }} />
      </>
    );
  }
);

PageRenderer.displayName = 'PageRenderer';
export default PageRenderer;

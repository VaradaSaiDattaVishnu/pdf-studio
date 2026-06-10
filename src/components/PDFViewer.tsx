/*
 * PDFViewer – Virtualized continuous-scroll container.
 *
 * Wires the new PageRenderer contract:
 *   • rasterCache singleton (LRU; pins visible base rasters)
 *   • gestureActive + per-page targetPixelScale + visibleRectLogical
 *   • shared textContentCache (Map<pageNum, TextContent>) for edit-text
 *
 * Architecture (unchanged):
 *   • Sizer div = scrollable area at SCALED dimensions (zoom-aware).
 *   • Content div = pages at BASE_SCALE, CSS transform: scale() for zoom.
 *   • transformOrigin: top left → scroll coords map 1:1 to scaled content.
 *   • Only visible pages (+ overscan) mount a PageRenderer; rest are empty slots.
 *   • Ctrl+Wheel / trackpad pinch → zoom toward cursor.
 */
import {
  useEffect,
  useRef,
  useState,
  useCallback,
  forwardRef,
  useImperativeHandle,
  useMemo,
  createRef,
} from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import PageRenderer, { BASE_SCALE } from './PageRenderer';
import type { PageRendererHandle } from './PageRenderer';
import {
  MAX_PIXEL_SCALE,
  type ToolMode,
  type MeasureUnit,
  type PageDims,
  type TextStyle,
  type VisibleRect,
} from '../types';
import * as rasterCache from '../render/rasterCache';

const PAGE_GAP = 16; // base-scale px between pages
const OVERSCAN = 2;  // pages above/below viewport to pre-render

export interface PDFViewerHandle {
  deleteSelected: () => void;
  clearPage: () => void;
  finishMeasurement: () => void;
  saveAll: () => Promise<void>;
  scrollToPage: (n: number) => void;
  getCurrentPage: () => number;
  addImage: (file: File) => Promise<void>;
  applyTextStyle: (style: TextStyle) => void;
  undo: () => void;
  redo: () => void;
}

interface Props {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  docId: string;
  totalPages: number;
  pageDims: PageDims[];
  zoom: number;
  setZoom: (z: number) => void;
  rotation: number;
  tool: ToolMode;
  color: string;
  strokeWidth: number;
  fontSize: number;
  opacity: number;
  measureUnit: MeasureUnit;
  textStyle: TextStyle;
  onCurrentPage: (n: number) => void;
}

const PDFViewer = forwardRef<PDFViewerHandle, Props>(
  (
    {
      pdfDoc, docId, totalPages, pageDims,
      zoom, setZoom, rotation,
      tool, color, strokeWidth, fontSize, opacity, measureUnit, textStyle,
      onCurrentPage,
    },
    ref
  ) => {
    const scrollRef = useRef<HTMLDivElement>(null);
    const [visibleRange, setVisibleRange] = useState({ start: 0, end: 0 });
    const [activePage, setActivePage] = useState(1);
    const activePageRef = useRef(1);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const [viewportWidth, setViewportWidth] = useState(0);

    // Shared text-content cache (pdfjs TextContent per page; built once, reused).
    const textContentCacheRef = useRef<Map<number, { items: unknown[] }>>(new Map());

    // Gesture flag (suppresses crisp pass during scroll/zoom); settle timer
    // releases it 90–140 ms after the last event so the crisp pass renders the
    // *settled* region — not whatever passed under the cursor during a flick.
    const [gestureActive, setGestureActive] = useState(false);
    const gestureTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const markGesture = useCallback((ms: number) => {
      setGestureActive(true);
      if (gestureTimerRef.current !== undefined) clearTimeout(gestureTimerRef.current);
      gestureTimerRef.current = setTimeout(() => setGestureActive(false), ms);
    }, []);

    // Device pixel ratio (recompute on screen change — e.g. external monitor swap).
    const [dpr, setDpr] = useState(() => (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
    useEffect(() => {
      const update = () => setDpr(window.devicePixelRatio || 1);
      const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mq.addEventListener?.('change', update);
      return () => mq.removeEventListener?.('change', update);
    }, [dpr]);

    // Per-page imperative handles
    const pageRefs = useRef<Map<number, React.RefObject<PageRendererHandle | null>>>(new Map());
    const getPageRef = (n: number) => {
      if (!pageRefs.current.has(n)) {
        pageRefs.current.set(n, createRef<PageRendererHandle>());
      }
      return pageRefs.current.get(n)!;
    };

    // Base-scale dimensions per page (w/h swap when rotated 90/270)
    const baseDims = useMemo(() => {
      const swapped = rotation === 90 || rotation === 270;
      return pageDims.map((d) => ({
        w: Math.round((swapped ? d.height : d.width) * BASE_SCALE),
        h: Math.round((swapped ? d.width : d.height) * BASE_SCALE),
      }));
    }, [pageDims, rotation]);

    // Cumulative top offsets at base scale (page i top = pageOffsets[i])
    const pageOffsets = useMemo(() => {
      const offsets: number[] = [];
      let y = PAGE_GAP;
      for (let i = 0; i < totalPages; i++) {
        offsets.push(y);
        y += baseDims[i].h + PAGE_GAP;
      }
      return offsets;
    }, [baseDims, totalPages]);

    const totalContentHeight = useMemo(() => {
      if (totalPages === 0) return 0;
      return pageOffsets[totalPages - 1] + baseDims[totalPages - 1].h + PAGE_GAP;
    }, [pageOffsets, baseDims, totalPages]);

    const maxPageWidth = useMemo(() => {
      if (baseDims.length === 0) return 0;
      return Math.max(...baseDims.map((d) => d.w));
    }, [baseDims]);

    const cssScale = zoom / BASE_SCALE;
    const scaledWidth = maxPageWidth * cssScale;
    const scaledHeight = totalContentHeight * cssScale;

    // Tracked once per scroll/zoom; the visible-rect computation depends on it.
    const [scrollVer, bumpScrollVer] = useState(0);

    /* ── compute visible pages from scroll position ── */
    const updateVisible = useCallback(() => {
      const el = scrollRef.current;
      if (!el || totalPages === 0) return;

      const scrollTop = el.scrollTop / cssScale;
      const viewH = el.clientHeight / cssScale;

      let lo = 0;
      let hi = totalPages - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pageOffsets[mid] + baseDims[mid].h < scrollTop) lo = mid + 1;
        else hi = mid;
      }
      const first = Math.max(0, lo - OVERSCAN);

      let last = lo;
      while (last < totalPages - 1 && pageOffsets[last] < scrollTop + viewH) last++;
      last = Math.min(totalPages - 1, last + OVERSCAN);

      setVisibleRange((prev) => {
        if (prev.start === first && prev.end === last) return prev;
        return { start: first, end: last };
      });

      const viewCenter = scrollTop + viewH / 2;
      let bestPage = 0;
      let bestDist = Infinity;
      for (let i = lo; i <= Math.min(totalPages - 1, last); i++) {
        const center = pageOffsets[i] + baseDims[i].h / 2;
        const dist = Math.abs(center - viewCenter);
        if (dist < bestDist) { bestDist = dist; bestPage = i; }
      }
      const pageNum = bestPage + 1;
      if (pageNum !== activePageRef.current) {
        activePageRef.current = pageNum;
        setActivePage(pageNum);
        onCurrentPage(pageNum);
      }

      bumpScrollVer((v) => v + 1);
    }, [totalPages, baseDims, pageOffsets, cssScale, onCurrentPage]);

    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const handler = () => {
        markGesture(90);
        requestAnimationFrame(updateVisible);
      };
      el.addEventListener('scroll', handler, { passive: true });
      updateVisible();
      return () => el.removeEventListener('scroll', handler);
    }, [updateVisible, markGesture]);

    useEffect(() => { updateVisible(); }, [zoom, updateVisible]);

    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) setViewportWidth(entry.contentRect.width);
      });
      ro.observe(el);
      setViewportWidth(el.clientWidth);
      return () => ro.disconnect();
    }, []);

    /* ── zoom toward cursor (ctrl+wheel / trackpad pinch) ── */
    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;

      const handler = (e: WheelEvent) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        e.stopPropagation();

        const rect = el.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        const oldZoom = zoomRef.current;
        const oldCss = oldZoom / BASE_SCALE;

        const contentX = (el.scrollLeft + mouseX) / oldCss;
        const contentY = (el.scrollTop + mouseY) / oldCss;

        const delta = -e.deltaY * 0.008;
        const newZoom = Math.min(5, Math.max(0.25, oldZoom + delta));
        const newCss = newZoom / BASE_SCALE;

        setZoom(newZoom);
        markGesture(140);

        requestAnimationFrame(() => {
          el.scrollLeft = contentX * newCss - mouseX;
          el.scrollTop = contentY * newCss - mouseY;
        });
      };

      el.addEventListener('wheel', handler, { passive: false });
      return () => el.removeEventListener('wheel', handler);
    }, [setZoom, markGesture]);

    /* ── target pixel scale (per-page, but the same value today; left here for
     *   future per-page tuning, e.g. low-zoom thumbnails getting smaller scales) ── */
    const targetPixelScale = useMemo(() => {
      const s = zoom * dpr;
      return Math.min(MAX_PIXEL_SCALE, Math.max(BASE_SCALE, s));
    }, [zoom, dpr]);

    /* ── pin visible-page base rasters; unpin when they leave the window ── */
    const pinnedKeysRef = useRef<Set<string>>(new Set());
    useEffect(() => {
      const next = new Set<string>();
      for (let i = visibleRange.start; i <= visibleRange.end; i++) {
        next.add(rasterCache.keyFor(docId, i + 1, rotation, BASE_SCALE, 'full'));
      }
      // unpin keys no longer visible
      for (const k of pinnedKeysRef.current) {
        if (!next.has(k)) rasterCache.unpin(k);
      }
      // pin newly-visible keys
      for (const k of next) {
        if (!pinnedKeysRef.current.has(k)) rasterCache.pin(k);
      }
      pinnedKeysRef.current = next;
    }, [visibleRange.start, visibleRange.end, rotation, docId]);

    /* ── clear cache + text-content cache on doc swap / unmount ── */
    useEffect(() => {
      const id = docId;
      return () => {
        // unpin every key we owned, then drop the doc's rasters
        for (const k of pinnedKeysRef.current) rasterCache.unpin(k);
        pinnedKeysRef.current.clear();
        rasterCache.clearDoc(id);
        textContentCacheRef.current.clear();
      };
    }, [docId]);

    /* ── compute per-page visibleRectLogical (in BASE_SCALE coords) ── */
    const visibleRectByPage = useMemo(() => {
      const map = new Map<number, VisibleRect | null>();
      const el = scrollRef.current;
      if (!el) return map;
      const viewTopSizer = el.scrollTop;
      const viewBotSizer = viewTopSizer + el.clientHeight;
      for (let i = visibleRange.start; i <= visibleRange.end; i++) {
        const dims = baseDims[i];
        if (!dims) continue;
        const pageTopSizer = pageOffsets[i] * cssScale;
        const pageBotSizer = pageTopSizer + dims.h * cssScale;
        const yTop = Math.max(viewTopSizer, pageTopSizer);
        const yBot = Math.min(viewBotSizer, pageBotSizer);
        if (yBot <= yTop) {
          map.set(i + 1, null);
          continue;
        }
        // logical = (sizer - pageTopSizer) / cssScale; clamp inside page box.
        const yLogical = Math.max(0, (yTop - pageTopSizer) / cssScale);
        const hLogical = Math.min(dims.h - yLogical, (yBot - yTop) / cssScale);
        map.set(i + 1, {
          x: 0,
          y: Math.floor(yLogical),
          w: dims.w,
          h: Math.max(1, Math.ceil(hLogical)),
        });
      }
      return map;
      // scrollVer is the read trigger for el.scrollTop changes
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visibleRange.start, visibleRange.end, baseDims, pageOffsets, cssScale, scrollVer, viewportWidth]);

    /* ── scroll to page ── */
    const scrollToPage = useCallback((n: number) => {
      const el = scrollRef.current;
      if (!el || n < 1 || n > totalPages) return;
      const targetY = pageOffsets[n - 1] * cssScale;
      el.scrollTo({ top: targetY, behavior: 'smooth' });
    }, [pageOffsets, cssScale, totalPages]);

    /* ── imperative handle ── */
    useImperativeHandle(ref, () => ({
      deleteSelected() {
        pageRefs.current.get(activePage)?.current?.deleteSelected();
      },
      clearPage() {
        pageRefs.current.get(activePage)?.current?.clearPage();
      },
      finishMeasurement() {
        pageRefs.current.get(activePage)?.current?.finishMeasurement();
      },
      async saveAll() {
        for (const [, r] of pageRefs.current) {
          await r.current?.saveAnnotations();
        }
      },
      scrollToPage,
      getCurrentPage: () => activePage,
      async addImage(file: File) {
        await pageRefs.current.get(activePage)?.current?.addImage(file);
      },
      applyTextStyle(style: TextStyle) {
        pageRefs.current.get(activePage)?.current?.applyTextStyle(style);
      },
      undo() {
        pageRefs.current.get(activePage)?.current?.undo();
      },
      redo() {
        pageRefs.current.get(activePage)?.current?.redo();
      },
    }));

    const handleActivePage = useCallback((n: number) => {
      activePageRef.current = n;
      setActivePage(n);
      onCurrentPage(n);
    }, [onCurrentPage]);

    /* ── render ── */
    const pages: React.ReactNode[] = [];
    for (let i = 0; i < totalPages; i++) {
      const n = i + 1;
      const { w, h } = baseDims[i];
      const isVisible = i >= visibleRange.start && i <= visibleRange.end;

      pages.push(
        <div
          key={n}
          className="page-slot"
          data-page={n}
          style={{
            width: w,
            height: h,
            position: 'relative',
            marginBottom: PAGE_GAP,
            background: 'var(--surface)',
          }}
        >
          {isVisible ? (
            <PageRenderer
              ref={getPageRef(n)}
              pageNum={n}
              pdfDoc={pdfDoc}
              docId={docId}
              rotation={rotation}
              tool={tool}
              color={color}
              strokeWidth={strokeWidth}
              fontSize={fontSize}
              opacity={opacity}
              measureUnit={measureUnit}
              textStyle={textStyle}
              baseW={w}
              baseH={h}
              targetPixelScale={targetPixelScale}
              gestureActive={gestureActive}
              visibleRectLogical={visibleRectByPage.get(n) ?? null}
              textContentCache={textContentCacheRef.current}
              onActivePage={handleActivePage}
              scrollContainer={scrollRef.current}
            />
          ) : (
            <div className="page-placeholder" style={{ width: w, height: h }} />
          )}
        </div>
      );
    }

    const leftPad = Math.max(0, (viewportWidth - scaledWidth) / 2);

    return (
      <div className="viewer-scroll" ref={scrollRef}>
        <div
          style={{
            width: Math.max(scaledWidth, viewportWidth),
            height: scaledHeight,
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div
            className="viewer-content"
            style={{
              transform: `scale(${cssScale})`,
              transformOrigin: 'top left',
              width: maxPageWidth,
              position: 'absolute',
              top: 0,
              left: leftPad > 0 ? leftPad / cssScale : 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              paddingTop: PAGE_GAP,
            }}
          >
            {pages}
          </div>
        </div>
      </div>
    );
  }
);

PDFViewer.displayName = 'PDFViewer';
export default PDFViewer;

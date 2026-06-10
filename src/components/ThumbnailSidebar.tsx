import { useEffect, useRef, memo } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';

interface Props {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  totalPages: number;
  currentPage: number;
  scrollToPage: (p: number) => void;
}

export default function ThumbnailSidebar({ pdfDoc, totalPages, currentPage, scrollToPage }: Props) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current?.querySelector('.thumbnail.active');
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [currentPage]);

  return (
    <div className="thumbnail-sidebar">
      <div className="thumbnail-header">Pages</div>
      <div className="thumbnail-list" ref={listRef}>
        {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => (
          <Thumb key={pg} page={pg} active={pg === currentPage}
            onClick={() => scrollToPage(pg)} pdfDoc={pdfDoc} />
        ))}
      </div>
    </div>
  );
}

const Thumb = memo(function Thumb({
  page, active, onClick, pdfDoc,
}: {
  page: number; active: boolean; onClick: () => void;
  pdfDoc: pdfjsLib.PDFDocumentProxy;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef(false);

  useEffect(() => {
    if (!ref.current || done.current) return;
    done.current = true;
    let cancelled = false;
    (async () => {
      try {
        const pg = await pdfDoc.getPage(page);
        if (cancelled || !ref.current) return;
        const vp = pg.getViewport({ scale: 0.25 });
        const c = ref.current;
        c.width = vp.width;
        c.height = vp.height;
        await pg.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp }).promise;
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [page, pdfDoc]);

  return (
    <div className={`thumbnail${active ? ' active' : ''}`} onClick={onClick}>
      <canvas ref={ref} className="thumbnail-canvas" />
      <span className="thumbnail-label">{page}</span>
    </div>
  );
});

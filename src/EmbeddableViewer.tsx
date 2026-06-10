/**
 * EmbeddableViewer -- thin wrapper around StudioShell that can be lazy-loaded
 * and embedded inside the Unity web app (or any React host).
 *
 * Usage from Unity web:
 *   const PDFViewer = React.lazy(() => import('@pdf-studio/EmbeddableViewer'));
 *   <Suspense fallback={<Spinner />}>
 *     <PDFViewer pdfUrl="/api/files/doc.pdf" onClose={() => setOpen(false)} />
 *   </Suspense>
 *
 * Handles outer concerns (URL fetch, theme attribute, loading/error UI),
 * delegates the editor body to usePdfStudio + StudioShell.
 */
import { useEffect, useState, useCallback, useMemo } from 'react';
import usePdfStudio from './hooks/usePdfStudio';
import DropZone from './components/DropZone';
import StudioShell from './components/StudioShell';
import './index.css';

export interface EmbeddableViewerProps {
  /** URL to fetch the PDF from */
  pdfUrl?: string;
  /** Raw PDF data as ArrayBuffer */
  pdfData?: ArrayBuffer;
  /** Called when the user closes/exits the viewer */
  onClose?: () => void;
  /** Color theme -- applies data-theme attribute */
  theme?: 'light' | 'dark';
}

export default function EmbeddableViewer({
  pdfUrl,
  pdfData,
  onClose,
  theme = 'light',
}: EmbeddableViewerProps) {
  const [fetchedData, setFetchedData] = useState<ArrayBuffer | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!pdfUrl) return;
    let cancelled = false;
    setLoading(true);
    setFetchError(null);

    fetch(pdfUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        return res.arrayBuffer();
      })
      .then((data) => {
        if (!cancelled) {
          setFetchedData(data);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFetchError(err.message || 'Failed to fetch PDF');
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [pdfUrl]);

  const resolvedData = useMemo(() => pdfData ?? fetchedData, [pdfData, fetchedData]);

  const fileName = useMemo(() => {
    if (pdfUrl) {
      try {
        const pathname = new URL(pdfUrl, window.location.origin).pathname;
        const segments = pathname.split('/');
        const last = segments[segments.length - 1];
        if (last && last.toLowerCase().endsWith('.pdf')) return decodeURIComponent(last);
      } catch { /* fallback below */ }
    }
    return 'document.pdf';
  }, [pdfUrl]);

  const handleRetry = useCallback(() => {
    if (!pdfUrl) return;
    setFetchedData(null);
    setFetchError(null);
    setLoading(true);
    fetch(pdfUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        return res.arrayBuffer();
      })
      .then((data) => { setFetchedData(data); setLoading(false); })
      .catch((err) => { setFetchError(err.message || 'Failed to fetch PDF'); setLoading(false); });
  }, [pdfUrl]);

  return (
    <div
      className="embeddable-viewer-root"
      data-theme={theme}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        background: 'var(--bg-1)',
        color: 'var(--text-1)',
      }}
    >
      {onClose && (
        <button
          onClick={onClose}
          aria-label="Close PDF viewer"
          style={{
            position: 'absolute', top: 8, right: 8, zIndex: 100,
            width: 32, height: 32, borderRadius: '50%',
            border: '1px solid var(--border)', background: 'var(--surface)',
            color: 'var(--text-1)', fontSize: 16, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: 'var(--shadow)', transition: 'all 0.15s ease',
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'var(--danger)';
            (e.currentTarget as HTMLButtonElement).style.color = '#fff';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLButtonElement).style.background = 'var(--surface)';
            (e.currentTarget as HTMLButtonElement).style.color = 'var(--text-1)';
          }}
        >
          &#x2715;
        </button>
      )}

      {loading && (
        <div className="global-loading">
          <div className="spinner" />
          <p>Loading PDF...</p>
        </div>
      )}

      {fetchError && !loading && (
        <div style={{
          flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', gap: 16, padding: 40, textAlign: 'center',
        }}>
          <div style={{ fontSize: 48, color: 'var(--danger)' }}>&#9888;</div>
          <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-1)' }}>Failed to load PDF</p>
          <p style={{ fontSize: 14, color: 'var(--text-2)' }}>{fetchError}</p>
          <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
            <button className="btn btn-primary" onClick={handleRetry}>Retry</button>
            {onClose && <button className="btn btn-secondary" onClick={onClose}>Close</button>}
          </div>
        </div>
      )}

      {!loading && !fetchError && (
        <EmbeddedBody
          initialData={resolvedData ?? undefined}
          initialName={fileName}
          onClose={onClose}
        />
      )}
    </div>
  );
}

function EmbeddedBody({
  initialData,
  initialName,
  onClose,
}: {
  initialData?: ArrayBuffer;
  initialName?: string;
  onClose?: () => void;
}) {
  const studio = usePdfStudio({ initialData, initialName, onClose });

  if (!studio.state.pdfDoc) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {studio.state.loadingDoc && (
          <div className="global-loading"><div className="spinner" /><p>Loading document...</p></div>
        )}
        <DropZone onFileLoad={studio.handlers.handleFileLoad} />
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <StudioShell studio={studio} closeLabel={onClose ? 'Close' : 'Open New'} />
    </div>
  );
}

export { EmbeddableViewer };
export type { EmbeddableViewerProps as PDFViewerProps };

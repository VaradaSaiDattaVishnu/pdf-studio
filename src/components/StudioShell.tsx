/*
 * StudioShell — presentational viewer chrome.
 *
 * Header + Toolbar + ThumbnailSidebar + PDFViewer wired entirely from a
 * usePdfStudio() result. App.tsx (standalone) and EmbeddableViewer.tsx
 * (embedded) both render this — no duplicated JSX.
 */
import type { PdfStudioApi } from '../hooks/usePdfStudio';
import PDFViewer from './PDFViewer';
import Toolbar from './Toolbar';
import ThumbnailSidebar from './ThumbnailSidebar';

interface Props {
  studio: PdfStudioApi;
  /** Caller controls the close-button label ("Close" vs. "Open New"). */
  closeLabel?: string;
}

export default function StudioShell({ studio, closeLabel = 'Open New' }: Props) {
  const { state, setters, handlers, viewerRef } = studio;
  if (!state.pdfDoc) return null;

  return (
    <div className="app" onKeyDown={handlers.handleKeyDown} tabIndex={0}>
      <div className="app-header">
        <div className="header-left">
          <button
            className="btn-sm"
            onClick={() => setters.setShowSidebar((s) => !s)}
            title="Toggle sidebar"
          >
            &#9776;
          </button>
          <span className="doc-name" title={state.docName}>{state.docName}</span>
          <span className="header-info">Page {state.currentPage}/{state.totalPages}</span>
        </div>
        <div className="header-right">
          <span className="header-info">
            {Math.round(state.zoom * 100)}% | Ctrl+Scroll to zoom
          </span>
          <button className="btn btn-secondary" onClick={handlers.handleClose}>
            {closeLabel}
          </button>
        </div>
      </div>

      <div className="app-body">
        <Toolbar
          tool={state.tool} setTool={setters.setTool}
          color={state.color} setColor={setters.setColor}
          strokeWidth={state.strokeWidth} setStrokeWidth={setters.setStrokeWidth}
          fontSize={state.fontSize} setFontSize={setters.setFontSize}
          opacity={state.opacity} setOpacity={setters.setOpacity}
          zoom={state.zoom} setZoom={setters.setZoom}
          currentPage={state.currentPage} totalPages={state.totalPages}
          scrollToPage={handlers.scrollToPage}
          onDelete={() => viewerRef.current?.deleteSelected()}
          onClear={() => { if (confirm('Clear all annotations on this page?')) viewerRef.current?.clearPage(); }}
          onFinishMeasure={() => viewerRef.current?.finishMeasurement()}
          onExport={handlers.handleExportJSON} onImport={handlers.handleImport}
          rotation={state.rotation} setRotation={setters.setRotation}
          measureUnit={state.measureUnit} setMeasureUnit={setters.setMeasureUnit}
          textStyle={state.textStyle} setTextStyle={setters.setTextStyle}
          onAddImage={handlers.onAddImage}
          onDownloadPdf={handlers.handleDownloadPdf}
          onUndo={handlers.onUndo}
          onRedo={handlers.onRedo}
          onApplyTextStyle={handlers.onApplyTextStyle}
        />

        <div className="main-area">
          {state.showSidebar && state.totalPages > 0 && (
            <ThumbnailSidebar
              pdfDoc={state.pdfDoc}
              totalPages={state.totalPages}
              currentPage={state.currentPage}
              scrollToPage={handlers.scrollToPage}
            />
          )}

          <PDFViewer
            key={state.importKey}
            ref={viewerRef}
            pdfDoc={state.pdfDoc} docId={state.docId}
            totalPages={state.totalPages} pageDims={state.pageDims}
            zoom={state.zoom} setZoom={setters.setZoom} rotation={state.rotation}
            tool={state.tool} color={state.color} strokeWidth={state.strokeWidth}
            fontSize={state.fontSize} opacity={state.opacity}
            measureUnit={state.measureUnit} textStyle={state.textStyle}
            onCurrentPage={setters.setCurrentPage}
          />
        </div>
      </div>
    </div>
  );
}

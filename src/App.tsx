import usePdfStudio from './hooks/usePdfStudio';
import DropZone from './components/DropZone';
import StudioShell from './components/StudioShell';
import './App.css';

export default function App() {
  const studio = usePdfStudio();

  if (!studio.state.pdfDoc) {
    return (
      <>
        {studio.state.loadingDoc && (
          <div className="global-loading">
            <div className="spinner" />
            <p>Loading document...</p>
          </div>
        )}
        <DropZone onFileLoad={studio.handlers.handleFileLoad} />
      </>
    );
  }

  return <StudioShell studio={studio} closeLabel="Open New" />;
}

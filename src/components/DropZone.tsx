import { useCallback, useState } from 'react';

export default function DropZone({ onFileLoad }: {
  onFileLoad: (data: ArrayBuffer, name: string) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState('');

  const processFile = useCallback((file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') return;
    setProgress(`Reading ${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)...`);
    const reader = new FileReader();
    reader.onprogress = (e) => {
      if (e.lengthComputable) setProgress(`Loading... ${Math.round(e.loaded / e.total * 100)}%`);
    };
    reader.onload = () => {
      setProgress('');
      if (reader.result instanceof ArrayBuffer) onFileLoad(reader.result, file.name);
    };
    reader.onerror = () => setProgress('Failed to read file.');
    reader.readAsArrayBuffer(file);
  }, [onFileLoad]);

  return (
    <div className={`dropzone${dragging ? ' dragging' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={e => { e.preventDefault(); setDragging(false); const f = e.dataTransfer.files[0]; if (f) processFile(f); }}>
      <div className="dropzone-content">
        <div className="dropzone-icon">
          <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
            <line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="12" y2="12"/>
            <line x1="15" y1="15" x2="12" y2="12"/>
          </svg>
        </div>
        <h2>PDF Studio</h2>
        <p>Drop a PDF here, or click to browse</p>
        {progress ? <p className="progress-text">{progress}</p> : (
          <label className="btn btn-primary file-label">Choose PDF
            <input type="file" accept=".pdf" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; if (f) processFile(f); }} />
          </label>
        )}
        <div className="dropzone-features">
          <span>Continuous Scroll</span><span>Annotations</span><span>Measurements</span>
          <span>Virtualized</span><span>Zoom to Cursor</span><span>Per-Page Save</span>
        </div>
      </div>
    </div>
  );
}

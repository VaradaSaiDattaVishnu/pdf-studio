import { useRef } from 'react';
import type { ToolMode, MeasureUnit, TextStyle, StdFamily } from '../types';

interface Props {
  tool: ToolMode; setTool: (t: ToolMode) => void;
  color: string; setColor: (c: string) => void;
  strokeWidth: number; setStrokeWidth: (w: number) => void;
  fontSize: number; setFontSize: (s: number) => void;
  opacity: number; setOpacity: (o: number) => void;
  zoom: number; setZoom: (z: number) => void;
  currentPage: number; totalPages: number;
  scrollToPage: (p: number) => void;
  onDelete: () => void; onClear: () => void; onFinishMeasure: () => void;
  onExport: () => void; onImport: () => void;
  rotation: number; setRotation: (r: number) => void;
  measureUnit: MeasureUnit; setMeasureUnit: (u: MeasureUnit) => void;
  textStyle: TextStyle; setTextStyle: (s: TextStyle) => void;
  onAddImage: (file: File) => void;
  onDownloadPdf: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onApplyTextStyle: (s: TextStyle) => void;
}

const TOOLS: { mode: ToolMode; label: string; icon: string }[] = [
  { mode: 'select',        label: 'Select',    icon: '⇖' },
  { mode: 'pan',           label: 'Pan',       icon: '✋' },
  { mode: 'freehand',      label: 'Draw',      icon: '✏' },
  { mode: 'highlight',     label: 'Highlight', icon: '🖍' },
  { mode: 'text',          label: 'Text',      icon: 'T'      },
  { mode: 'edit-text',     label: 'Edit Text', icon: '✎' },
  { mode: 'sticky',        label: 'Sticky',    icon: '📝' },
  { mode: 'image',         label: 'Image',     icon: '🖼' },
  { mode: 'eraser',        label: 'Eraser',    icon: '🦽' },
  { mode: 'underline',     label: 'Underline', icon: 'U̲' },
  { mode: 'strikethrough', label: 'Strike',    icon: 'S̶' },
  { mode: 'rectangle',     label: 'Rect',      icon: '▭' },
  { mode: 'circle',        label: 'Circle',    icon: '○' },
  { mode: 'arrow',         label: 'Arrow',     icon: '→' },
  { mode: 'measure-distance',  label: 'Distance', icon: '📏' },
  { mode: 'measure-area',      label: 'Area',     icon: '■' },
  { mode: 'measure-perimeter', label: 'Perim.',   icon: '📐' },
];

const COLORS = [
  '#E8712A','#D4A843','#1A3A5C','#5A7247',
  '#D4838F','#6B8FAD','#FF5722','#FFEB3B',
  '#4CAF50','#9C27B0','#000000','#FFFFFF',
];

const UNITS: MeasureUnit[] = ['pt','in','cm','mm','px'];

const FONT_FAMILIES: StdFamily[] = ['Helvetica', 'Times New Roman', 'Courier New'];

export default function Toolbar(p: Props) {
  const isMeasuring = p.tool.startsWith('measure-');
  const imgInputRef = useRef<HTMLInputElement>(null);
  const showEditTextHint = p.tool === 'edit-text' && p.rotation !== 0;

  const updateStyle = (patch: Partial<TextStyle>) => {
    const next = { ...p.textStyle, ...patch };
    p.setTextStyle(next);
    p.onApplyTextStyle(next);
  };

  return (
    <div className="toolbar">
      {/* nav */}
      <Sec>
        <L>Page</L>
        <div className="page-nav">
          <button className="btn-sm" disabled={p.currentPage<=1}
            onClick={()=>p.scrollToPage(p.currentPage-1)}>&lsaquo;</button>
          <input type="number" className="page-input" min={1} max={p.totalPages}
            value={p.currentPage}
            onChange={e=>{const v=parseInt(e.target.value);if(v>=1&&v<=p.totalPages)p.scrollToPage(v);}}/>
          <span className="page-total">/ {p.totalPages}</span>
          <button className="btn-sm" disabled={p.currentPage>=p.totalPages}
            onClick={()=>p.scrollToPage(p.currentPage+1)}>&rsaquo;</button>
        </div>
        <L>Zoom</L>
        <div className="zoom-controls">
          <button className="btn-sm" onClick={()=>p.setZoom(Math.max(.25,p.zoom-.25))}>&minus;</button>
          <span className="zoom-value">{Math.round(p.zoom*100)}%</span>
          <button className="btn-sm" onClick={()=>p.setZoom(Math.min(5,p.zoom+.25))}>+</button>
        </div>
        <div style={{display:'flex',gap:3,marginTop:4}}>
          {[.5,1,1.5,2,3].map(z=>(
            <button key={z} className={`btn-sm${p.zoom===z?' active':''}`}
              onClick={()=>p.setZoom(z)} style={{flex:1,fontSize:10}}>{z*100}%</button>
          ))}
        </div>
        <button className="btn-sm" style={{width:'100%',marginTop:4}}
          onClick={()=>p.setRotation((p.rotation+90)%360)}>&#x27F3; Rotate</button>
      </Sec>

      {/* tools */}
      <Sec>
        <L>Tools</L>
        <div className="tools-grid">
          {TOOLS.map(t=>(
            <button
              key={t.mode}
              className={`tool-btn${p.tool===t.mode?' active':''}`}
              onClick={()=>{
                p.setTool(t.mode);
                if (t.mode === 'image') imgInputRef.current?.click();
              }}
              title={t.label}>
              <span className="tool-icon">{t.icon}</span>
              <span className="tool-label">{t.label}</span>
            </button>
          ))}
        </div>
        <input
          ref={imgInputRef}
          type="file"
          accept="image/*"
          style={{display:'none'}}
          onChange={(e)=>{
            const f = e.target.files?.[0];
            if (f) p.onAddImage(f);
            e.target.value = '';
          }}
        />
        {showEditTextHint && (
          <div style={{fontSize:11,color:'var(--danger)',marginTop:6,lineHeight:1.4}}>
            Edit Text requires rotation 0. Rotate back to use this tool.
          </div>
        )}
        {isMeasuring&&(
          <>
            <button className="btn btn-primary" style={{width:'100%',marginTop:6}}
              onClick={p.onFinishMeasure}>Finish Measurement</button>
            <L>Unit</L>
            <div style={{display:'flex',gap:3}}>
              {UNITS.map(u=>(
                <button key={u} className={`btn-sm${p.measureUnit===u?' active':''}`}
                  onClick={()=>p.setMeasureUnit(u)} style={{flex:1,fontSize:10}}>{u}</button>
              ))}
            </div>
          </>
        )}
      </Sec>

      {/* text style */}
      <Sec>
        <L>Text Style</L>
        <select
          className="page-input"
          style={{width:'100%',marginBottom:6}}
          value={p.textStyle.fontFamily}
          onChange={(e)=>updateStyle({ fontFamily: e.target.value as StdFamily })}
        >
          {FONT_FAMILIES.map(f=><option key={f} value={f}>{f}</option>)}
        </select>
        <div style={{display:'flex',gap:4}}>
          <button
            className={`btn-sm${p.textStyle.bold?' active':''}`}
            style={{flex:1,fontWeight:700}}
            onClick={()=>updateStyle({ bold: !p.textStyle.bold })}
            title="Bold"
          >B</button>
          <button
            className={`btn-sm${p.textStyle.italic?' active':''}`}
            style={{flex:1,fontStyle:'italic'}}
            onClick={()=>updateStyle({ italic: !p.textStyle.italic })}
            title="Italic"
          >I</button>
        </div>
        <Sl
          label={`Text size ${p.textStyle.fontSize}pt`}
          min={8} max={72} value={p.textStyle.fontSize}
          onChange={(v)=>updateStyle({ fontSize: v })}
        />
        <input
          type="color"
          value={p.textStyle.color}
          onChange={(e)=>updateStyle({ color: e.target.value })}
          style={{width:'100%',height:28,border:'1px solid var(--border)',borderRadius:6,background:'var(--surface)',marginTop:4}}
          title="Text color"
        />
      </Sec>

      {/* style */}
      <Sec>
        <L>Color</L>
        <div className="color-grid">
          {COLORS.map(c=>(
            <button key={c} className={`color-btn${p.color===c?' active':''}`}
              style={{backgroundColor:c,border:c==='#FFFFFF'?'2px solid #555':undefined}}
              onClick={()=>p.setColor(c)}/>
          ))}
        </div>
        <Sl label={`Stroke ${p.strokeWidth}px`} min={1} max={20} value={p.strokeWidth}
          onChange={p.setStrokeWidth}/>
        <Sl label={`Font ${p.fontSize}px`} min={8} max={72} value={p.fontSize}
          onChange={p.setFontSize}/>
        <Sl label={`Opacity ${Math.round(p.opacity*100)}%`} min={10} max={100}
          value={p.opacity*100} onChange={v=>p.setOpacity(v/100)}/>
      </Sec>

      {/* actions */}
      <Sec>
        <button className="btn btn-primary" style={{width:'100%'}} onClick={p.onDownloadPdf}>
          &#x2B07; Download PDF
        </button>
        <div style={{display:'flex',gap:4}}>
          <button className="btn btn-secondary" style={{flex:1}} onClick={p.onUndo} title="Undo (Ctrl+Z)">&#x21B6; Undo</button>
          <button className="btn btn-secondary" style={{flex:1}} onClick={p.onRedo} title="Redo (Ctrl+Y / Ctrl+Shift+Z)">&#x21B7; Redo</button>
        </div>
        <button className="btn btn-danger" style={{width:'100%'}} onClick={p.onDelete}>Delete Selected</button>
        <button className="btn btn-danger" style={{width:'100%'}} onClick={p.onClear}>Clear Page</button>
        <button className="btn btn-secondary" style={{width:'100%'}} onClick={p.onExport}>Export Annotations</button>
        <button className="btn btn-secondary" style={{width:'100%'}} onClick={p.onImport}>Import Annotations</button>
      </Sec>
    </div>
  );
}

function Sec({children}:{children:React.ReactNode}){return<div className="toolbar-section">{children}</div>}
function L({children}:{children:React.ReactNode}){return<label className="toolbar-label">{children}</label>}
function Sl({label,min,max,value,onChange}:{label:string;min:number;max:number;value:number;onChange:(v:number)=>void}){
  return(<div className="toolbar-group"><label className="toolbar-label">{label}</label>
    <input type="range" min={min} max={max} value={value} onChange={e=>onChange(parseInt(e.target.value))}/></div>);
}

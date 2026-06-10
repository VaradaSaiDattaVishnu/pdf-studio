import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// StrictMode removed — Fabric.js cannot survive double-mount
createRoot(document.getElementById('root')!).render(<App />)

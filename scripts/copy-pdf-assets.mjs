/**
 * copy-pdf-assets — mirror pdfjs-dist's cmaps + standard_fonts into public/
 * so the SPA build serves them locally (no CDN dependency, no extra fetches
 * for non-Latin PDFs).
 *
 * Idempotent: re-runs cheaply, only copies changed files. Run as prebuild
 * (and predev — Vite serves public/ at dev time too).
 */
import { cpSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');

const src = (p) => path.join(root, 'node_modules', 'pdfjs-dist', p);
const dst = (p) => path.join(root, 'public', p);

function copyDir(rel) {
  const s = src(rel);
  const d = dst(rel);
  if (!existsSync(s)) {
    console.error(`[copy-pdf-assets] source missing: ${s} (is pdfjs-dist installed?)`);
    process.exitCode = 1;
    return;
  }
  if (!statSync(s).isDirectory()) {
    console.error(`[copy-pdf-assets] not a directory: ${s}`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(d, { recursive: true });
  cpSync(s, d, { recursive: true, force: false, errorOnExist: false });
  console.log(`[copy-pdf-assets] ${rel} ✓`);
}

copyDir('cmaps');
copyDir('standard_fonts');

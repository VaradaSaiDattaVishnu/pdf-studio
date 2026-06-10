# PDF Studio

A fast, **fully client-side PDF editor** in the browser. Open a PDF, edit it, download the result — no server, no upload, your document never leaves your machine.

**Live app → https://varadasaidattavishnu.github.io/pdf-studio/**

## Features

- **Crisp rendering at any zoom** — visible-region re-rendering at true device resolution with a byte-budgeted raster cache, so vector-heavy PDFs stay sharp without melting the GPU
- **Edit existing PDF text** — overlay-and-redact with closest standard font matching (family, size, color); edited text stays editable and draggable
- **Annotations** — text, highlight, underline, strikethrough, freehand draw, eraser
- **Image insertion** with drag + resize
- **Per-page undo/redo** history
- **Flatten & download** — all edits baked into a new PDF via `pdf-lib`
- **Local persistence** — annotations survive reloads via IndexedDB (`localforage`)
- **Embeddable** — `src/EmbeddableViewer.tsx` exports the viewer as a React component (`npm run build:lib`) for use inside other apps

## Tech

| Layer | Choice |
|-------|--------|
| UI | React 19 + TypeScript + Vite 8 |
| PDF rendering | [pdf.js](https://mozilla.github.io/pdf.js/) (`pdfjs-dist`) |
| Annotation canvas | [Fabric.js](http://fabricjs.com/) v7 |
| PDF writing | [pdf-lib](https://pdf-lib.js.org/) |
| Storage | localforage (IndexedDB) |

CMaps and standard fonts are bundled from `pdfjs-dist` into `public/` at build time (`scripts/copy-pdf-assets.mjs`) — no CDN dependency, non-Latin PDFs work offline.

## Development

Requires **Node ≥ 20.19** (Vite 8).

```sh
npm install
npm run dev        # http://localhost:3003
```

## Build

```sh
npm run build      # type-check + SPA build → dist/
npm run build:lib  # library build (EmbeddableViewer) → dist-lib/
npm run preview    # serve the production build locally
```

## Deploy

Pushes to `main` deploy automatically to **GitHub Pages** via `.github/workflows/deploy.yml`. The build uses relative asset paths (`base: './'`), so it serves correctly from any subpath.

## Privacy

Everything runs in your browser. PDFs are parsed, rendered, edited, and re-exported entirely client-side — there is no backend.

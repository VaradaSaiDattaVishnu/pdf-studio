import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

/**
 * Dual-target build:
 *   • default                       → SPA (index.html → dist/), deployable to Render Static.
 *   • BUILD_TARGET=lib vite build   → library (EmbeddableViewer/main → dist-lib/), consumed by Unity web.
 *
 * Dev server (vite dev) always runs the SPA on port 3003.
 */
const isLib = process.env.BUILD_TARGET === 'lib'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3003,
  },
  base: isLib ? '/' : './',
  build: isLib
    ? {
        outDir: 'dist-lib',
        lib: {
          entry: {
            main: resolve(__dirname, 'src/main.tsx'),
            EmbeddableViewer: resolve(__dirname, 'src/EmbeddableViewer.tsx'),
          },
          formats: ['es'],
        },
        rollupOptions: {
          external: ['react', 'react-dom', 'react/jsx-runtime'],
          output: {
            globals: {
              react: 'React',
              'react-dom': 'ReactDOM',
            },
          },
        },
      }
    : {
        outDir: 'dist',
        emptyOutDir: true,
        // SPA: vite picks up index.html at project root automatically.
      },
})

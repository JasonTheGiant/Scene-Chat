import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const here = (p: string): string => fileURLToPath(new URL(p, import.meta.url))
const API = `http://127.0.0.1:${process.env.PORT ?? 5180}`

/**
 * Dev only: React Fast Refresh injects an inline preamble script, which the production CSP
 * (script-src 'self') blocks. Relax just that directive while the dev server is serving.
 */
function devCsp(): Plugin {
  return {
    name: 'scene-chat-dev-csp',
    apply: 'serve',
    transformIndexHtml: (html: string) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  }
}

// xfwd: pass the real device address through, so LAN devices still need the access key in live mode
const toServer = { target: API, xfwd: true }

export default defineConfig({
  root: here('./src/renderer'),
  plugins: [react(), devCsp()],
  build: { outDir: here('./dist/client'), emptyOutDir: true },
  server: {
    host: true, // reachable from phones on the LAN in live mode too
    port: 5173,
    strictPort: true,
    proxy: { '/api': toServer, '/media': toServer, '/events': toServer }
  }
})

import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Only node-pty (native) is kept external + unpacked from asar. Every other dep
// (strip-ansi, proper-lockfile, zustand, @xterm/*) is pure JS and gets bundled,
// so the packaged app needs nothing in node_modules except node-pty.
const NATIVE_EXTERNAL = ['node-pty']

export default defineConfig({
  main: {
    build: {
      // emit out/main/index.js (GUI entry) AND out/main/daemon.js (headless daemon)
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          daemon: resolve(__dirname, 'src/daemon/index.ts'),
        },
        external: NATIVE_EXTERNAL,
        output: { entryFileNames: '[name].js' },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        external: NATIVE_EXTERNAL,
      },
    },
  },
  renderer: {
    // @xterm/* and zustand are bundled here — do NOT externalize them.
    plugins: [react()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
})

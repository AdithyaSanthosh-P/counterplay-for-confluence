/// <reference types="vitest" />
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// `base: './'` because Forge serves the bundle from a path under the app's own domain.
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@contract': fileURLToPath(new URL('../../src/contract/index.ts', import.meta.url)),
      '@shared': fileURLToPath(new URL('../../src/shared', import.meta.url)),
      '@fixtures': fileURLToPath(new URL('../../fixtures', import.meta.url)),
      '@engine': fileURLToPath(new URL('../../src/engine', import.meta.url)),
      '@models': fileURLToPath(new URL('../../models', import.meta.url)),
    },
  },
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  // The engine worker is a same-origin module (ADR-011).
  worker: { format: 'es' },
  server: {
    // The fixture data layer reads ../../fixtures (outside this folder).
    fs: { allow: ['../..'] },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
    css: false,
    // Under a machine at 100% CPU (other sessions' runs), whole workspace tests ran 3 to 9 times slower than alone and
    // passed 20 s (lane/L3/flaky, 18 Dec: confirmAll 2.3 s alone, 20.7 s loaded). The limit is for hangs, not speed.
    testTimeout: 60000,
    include: ['test/**/*.test.{ts,tsx}'],
    // The real bridge throws outside Atlassian; tests that need Forge script this stand-in.
    alias: { '@forge/bridge': fileURLToPath(new URL('./test/stubs/forge-bridge.ts', import.meta.url)) },
  },
})

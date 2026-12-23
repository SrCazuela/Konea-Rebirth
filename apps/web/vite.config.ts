// Vite coordina el entorno de desarrollo, el proxy de la API y la división del build de la web.

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, repositoryRoot, '')
  const apiPort = environment.API_PORT || '3000'

  return {
    clearScreen: false,
    envDir: repositoryRoot,
    plugins: [react()],
    build: {
      rollupOptions: {
        output: {
          // Separamos React y el generador QR para aprovechar su caché entre pantallas.
          manualChunks(moduleId) {
            if (
              moduleId.includes('/node_modules/react/') ||
              moduleId.includes('/node_modules/react-dom/') ||
              moduleId.includes('/node_modules/scheduler/')
            ) {
              return 'react-vendor'
            }
            if (moduleId.includes('/node_modules/qrcode/')) return 'qrcode'
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: `http://localhost:${apiPort}`,
          changeOrigin: true,
        },
      },
    },
  }
})

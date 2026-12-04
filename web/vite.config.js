import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const base = env.VITE_PUBLIC_URL || '/'

  return {
    base,
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          // Override when 3001 is taken locally, e.g. API_TARGET=http://localhost:3002
          target: env.API_TARGET || 'http://localhost:3001',
          changeOrigin: true,
        },
      },
    },
  }
})

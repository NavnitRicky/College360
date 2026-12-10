import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// College360 frontend — Vite + React + TypeScript.
// API base is configured at runtime via VITE_API_URL (see src/lib/api.ts).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  preview: {
    port: 5173,
  },
})

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In development the API runs on :8080; in production nginx serves /api from the same origin.
    proxy: { '/api': 'http://localhost:8080' },
  },
  build: { sourcemap: false, target: 'es2022' },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

//Vite dev server proxies the API and the WebSocket to the Node server on :3000
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/ws': { target: 'ws://localhost:3000', ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});

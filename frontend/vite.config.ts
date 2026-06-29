import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 4012,
    proxy: {
      '/v1': 'http://localhost:4010',
      '/health': 'http://localhost:4010',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});

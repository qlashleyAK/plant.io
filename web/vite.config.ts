import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    proxy: {
      '/api': 'http://localhost:3001',
      '/mqtt': {
        target: 'http://localhost:9001',
        ws: true,
      },
      '/nodered': {
        target: 'http://localhost:1880',
        ws: true,
        rewrite: (path) => path.replace(/^\/nodered/, ''),
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
          mqtt: ['mqtt'],
          icons: ['lucide-react'],
        },
      },
    },
  },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const identiteTarget = process.env.VITE_IDENTITE_URL || 'http://localhost:8001';
const facturationTarget = process.env.VITE_FACTURATION_URL || 'http://localhost:8002';
const gatewayTarget = process.env.VITE_GATEWAY_URL || 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Conserve le Host du portail pour que les POST restent de même origine côté passerelle.
      '/api/v1/fraud': { target: gatewayTarget, changeOrigin: false },
      '/mock-dgsn': {
        target: identiteTarget,
        changeOrigin: true,
      },
      '/api/v1/ins': {
        target: identiteTarget,
        changeOrigin: true,
      },
      '/api/v1/fse': {
        target: facturationTarget,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/testSetup.ts'],
  },
});

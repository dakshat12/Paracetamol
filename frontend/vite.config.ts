import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const API_PROXY_CONFIG = {
  '/api': {
    target: 'http://127.0.0.1:8000',
    changeOrigin: false,
    xfwd: true,
    rewrite: (path: string) => path.replace(/^\/api/, ''),
  },
};
export default defineConfig({
  server: {
    host: true,
    allowedHosts: ['.trycloudflare.com', 'localhost', '127.0.0.1'],
    proxy: API_PROXY_CONFIG,
  },
  preview: {
    host: true,
    allowedHosts: ['.trycloudflare.com', 'localhost', '127.0.0.1'],
    proxy: API_PROXY_CONFIG,
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png', 'pwa-192.png', 'pwa-512.png'],
      manifest: {
        name: 'Paracetamol — Medication Safety & Adherence',
        short_name: 'Paracetamol',
        description:
          'Know what to take now, whether it is safe with your other medicines, and keep an offline emergency health card ready.',
        theme_color: '#087F83',
        background_color: '#F1F8F7',
        display: 'standalone',
        start_url: '/app/today',
        scope: '/',
        icons: [
          {
            src: '/pwa-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: '/pwa-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // TODO: code-split routes so the main bundle is smaller
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // Cache ONLY static app shell files. NEVER cache API, Supabase, chat, or scan responses.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        cleanupOutdatedCaches: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [
          /^\/api/,
          /^\/rest/,
          /^\/auth\/v1/,
          /^\/check/,
          /^\/chat/,
          /^\/scan-prescription/,
          /^\/medicine-info/,
          /^\/evaluation/,
          /^\/health/,
        ],
        runtimeCaching: [
          {
            // Never cache proxied /api/* backend calls
            urlPattern: /\/api(\/|\?|$)/i,
            handler: 'NetworkOnly',
          },
          {
            // Never cache Supabase REST, Auth, or RPC responses
            urlPattern: /^https:\/\/.*\.supabase\.co\/.*/i,
            handler: 'NetworkOnly',
          },
          {
            // Never cache FastAPI safety checks, chatbot streams, prescription scans, or AI medicine info
            urlPattern: /\/(check|chat|chat\/stream|scan-prescription|medicine-info|evaluation|health)(\/|\?|$)/i,
            handler: 'NetworkOnly',
          },
          {
            // Never cache localhost or Render FastAPI backend responses
            urlPattern: /^https?:\/\/((localhost|127\.0\.0\.1):8000|.*\.onrender\.com)\/.*/i,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
});

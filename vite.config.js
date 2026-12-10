import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// ---------- رقم الإصدار: يُحسب تلقائياً عند كل نشر (لا حاجة لتعديل أي ملف) ----------
// الشكل: 2026.12.09.1405  (سنة.شهر.يوم.ساعة+دقيقة بتوقيت عمّان) — يزيد دائماً مع كل نشر.
const ammanParts = (() => {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date());
  const g = (t) => f.find((p) => p.type === t).value;
  return { y: g('year'), m: g('month'), d: g('day'), h: g('hour') === '24' ? '00' : g('hour'), min: g('minute') };
})();
const APP_VERSION = `${ammanParts.y}.${ammanParts.m}.${ammanParts.d}.${ammanParts.h}${ammanParts.min}`;
const COMMIT = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
const BUILD_ID = `${APP_VERSION}${COMMIT ? '-' + COMMIT : ''}`;

// يكتب ملف version.json في الموقع: الصفحة المفتوحة تقارن به لتعرف أن هناك نسخة أحدث
const emitVersionFile = () => ({
  name: 'emit-version-file',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ build: BUILD_ID, version: APP_VERSION })
    });
  }
});

export default defineConfig({
  base: './',
  plugins: [
    react(),
    emitVersionFile(),
    VitePWA({
      registerType: 'prompt', // إيقاف التحديث القسري
      includeAssets: ['icons/icon-192x192.png', 'icons/icon-512x512.png'],
      manifest: {
        id: '/',
        name: 'منصة أقرأ وارتق',
        short_name: 'أقرأ وارتق',
        description: 'منصة أقرأ وارتق التعليمية',
        lang: 'ar',
        dir: 'rtl',
        start_url: '/',
        scope: '/',
        theme_color: '#0a1224',
        background_color: '#0a1224',
        display: 'standalone',
        icons: [
          {
            src: '/icons/icon-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/icons/icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,jsx,tsx}'],
        navigateFallbackDenylist: [/^\/api/],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 20 * 1024 * 1024
      },
      devOptions: {
        enabled: true
      }
    })
  ],
  resolve: {
    extensions: ['.js', '.jsx', '.ts', '.tsx', '.json']
  },
  server: {
    port: 3000,
    watch: {
      usePolling: true
    }
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('firebase')) {
              return 'firebase';
            }
            if (id.includes('@zoom')) {
              return 'zoom-sdk';
            }
            if (id.includes('react') || id.includes('react-dom')) {
              return 'react';
            }
            return 'vendor';
          }
        }
      }
    }
  },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(APP_VERSION),
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(BUILD_ID),
    'import.meta.env.VITE_BUILD_DATE': JSON.stringify(`${ammanParts.d}/${ammanParts.m}/${ammanParts.y}`)
  }
});

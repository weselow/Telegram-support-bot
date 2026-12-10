import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Кабинет раздаёт тот же сервер Fastify по адресу /admin/, поэтому все пути
// сборки начинаются с /admin/. В разработке запросы /api уходят на сервер,
// запущенный рядом (pnpm dev в корне, порт 3000): cookie сессии тогда
// остаются «своими» для страницы, как и в боевой сборке.
export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  build: {
    outDir: 'dist',
    // Картинки не встраиваются в код строкой data: — политика безопасности
    // страницы разрешает только файлы со своего адреса
    assetsInlineLimit: 0,
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx', 'src/vite-env.d.ts'],
      thresholds: { statements: 60, branches: 60, functions: 60, lines: 60 },
    },
  },
})

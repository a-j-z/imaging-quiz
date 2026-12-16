import { defineConfig } from 'vite';
import { viteCommonjs } from '@originjs/vite-plugin-commonjs';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/imaging-quiz/', // must match the GitHub repo name
  plugins: [viteCommonjs()],
  optimizeDeps: {
    exclude: ['@cornerstonejs/dicom-image-loader'],
    // Optimize these together so adapters and tools share ONE copy of core
    include: ['dicom-parser', '@cornerstonejs/core', '@cornerstonejs/tools', '@cornerstonejs/adapters'],
  },
  resolve: { dedupe: ['@cornerstonejs/core', '@cornerstonejs/tools'] }, // never bundle two copies
  worker: { format: 'es' },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        quiz: fileURLToPath(new URL('./quiz.html', import.meta.url)),
        dashboard: fileURLToPath(new URL('./dashboard.html', import.meta.url)),
        login: fileURLToPath(new URL('./login.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin.html', import.meta.url)),
      },
    },
  },
});
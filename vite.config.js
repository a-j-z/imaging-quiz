import { defineConfig } from 'vite';
import { viteCommonjs } from '@originjs/vite-plugin-commonjs';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/imaging-quiz/', // must match the GitHub repo name
  plugins: [viteCommonjs()],
  optimizeDeps: {
    exclude: ['@cornerstonejs/dicom-image-loader'],
    include: ['dicom-parser'],
  },
  resolve: { dedupe: ['@cornerstonejs/core', '@cornerstonejs/tools'] }, // never bundle two copies
  worker: { format: 'es' },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin.html', import.meta.url)),
      },
    },
  },
});
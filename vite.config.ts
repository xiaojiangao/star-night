import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'renderer',
  base: '/react/',
  plugins: [react()],
  build: {
    outDir: '../src/web/react',
    emptyOutDir: true,
  },
});

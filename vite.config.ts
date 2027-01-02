import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: [
        'index.html',
        'workspace/index.html',
        'png-to-gcode/index.html',
        'svg-to-gcode/index.html',
        'text-to-gcode/index.html',
        'privacy/index.html',
        'terms/index.html',
        'license/index.html',
      ],
    },
  },
});

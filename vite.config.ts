import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: 'src/plugin.tsx',
      formats: ['es'],
      fileName: () => 'plugin.js',
    },
    rollupOptions: {
      external: [
        '@hermes/plugin-sdk',
        'react',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
      ],
      output: {
        inlineDynamicImports: true,
      },
    },
    minify: false,
  },
});

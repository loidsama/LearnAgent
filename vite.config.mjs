import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { include: ['react', 'react-dom/client', 'react/jsx-dev-runtime'] },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        floating: 'floating.html',
      },
      output: {
        manualChunks: {
          markdown: ['react-markdown', 'remark-gfm', 'remark-math'],
          math: ['rehype-katex'],
        },
      },
    },
  },
});

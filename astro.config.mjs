import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://systim.example.com',
  output: 'static',
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'hover',
  },
  build: {
    assets: 'assets',
  },
});
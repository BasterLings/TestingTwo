import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://systim.example.com',
  output: 'static',
  build: {
    assets: 'assets',
  },
});
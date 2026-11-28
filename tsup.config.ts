import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: { 'main/index': 'electron/main/index.ts' },
    outDir: 'dist-electron',
    format: ['cjs'],
    platform: 'node',
    target: 'node22',
    splitting: false,
    sourcemap: true,
    clean: true,
    removeNodeProtocol: false,
    outExtension: () => ({ js: '.cjs' }),
    external: [
      'electron',
      'sharp',
      'ffmpeg-static',
      'ffprobe-static',
      '@google/genai',
      'googleapis',
      'drizzle-orm',
      'node:sqlite',
    ],
  },
  {
    entry: { preload: 'electron/preload.ts' },
    outDir: 'dist-electron',
    format: ['cjs'],
    platform: 'node',
    target: 'node22',
    splitting: false,
    sourcemap: false,
    clean: false,
    outExtension: () => ({ js: '.cjs' }),
    external: ['electron'],
  },
]);

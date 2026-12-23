import { defineConfig } from 'vite';

// 相対パスで出力するので、GitHub Pages のサブパス（/photo-diary/）でもそのまま動く。
export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
} as any);

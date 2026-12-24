import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4173/',
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    // PWA の service worker を通ると、中継の差し替え（page.route）が効かないことがある（WebKit）
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'android', use: { ...devices['Pixel 7'] } },
    // iPhone の Safari と同じ WebKit で、入力欄の記号の重なりを確かめる
    { name: 'iphone', use: { ...devices['iPhone 13'] }, grep: /iPhone/ },
  ],
  webServer: {
    command: 'npx vite build && npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173/',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});

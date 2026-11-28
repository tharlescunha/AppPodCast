import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

/**
 * E2E contra uma stack JA em execucao (scripts/e2e.sh sobe o projeto compose `appodcast-e2e`).
 * Nao baixamos navegadores do Playwright (o disco do host de desenvolvimento e pequeno):
 * usamos o Chrome ou o Edge instalados no sistema via `channel`.
 * Detecta qual existe; force com E2E_CHANNEL=chrome|msedge.
 */
function detectChannel(): 'chrome' | 'msedge' {
  const forced = process.env.E2E_CHANNEL;
  if (forced === 'chrome' || forced === 'msedge') return forced;
  const chrome = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return chrome.some((p) => existsSync(p)) ? 'chrome' : 'msedge';
}

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:18082',
    channel: detectChannel(),
    headless: true,
    // o fluxo nao precisa do service worker (offline fica no checklist de aparelho real)
    serviceWorkers: 'block',
    // politica de autoplay do Chrome headless: o clique real ja basta, mas isto evita falsos negativos
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chrome-sistema' }],
});

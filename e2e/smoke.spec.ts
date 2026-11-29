import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const USER = process.env.E2E_ADMIN_USER ?? 'admin';
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? '';

/** mp3 pequeno: E2E_MP3 (gerado pelo ffmpeg do container pelo scripts/e2e.sh) ou ffmpeg-static local. */
function tinyMp3(): string {
  if (process.env.E2E_MP3 && existsSync(process.env.E2E_MP3)) return process.env.E2E_MP3;
  const require = createRequire(import.meta.url);
  const ffmpeg = require('ffmpeg-static') as string | null;
  if (!ffmpeg) throw new Error('Defina E2E_MP3 ou instale o ffmpeg-static');
  const out = join(mkdtempSync(join(tmpdir(), 'appodcast-e2e-')), 'tone.mp3');
  const data = execFileSync(
    ffmpeg,
    ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=60', '-ac', '1', '-b:a', '32k', '-f', 'mp3', 'pipe:1'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  writeFileSync(out, data);
  return out;
}

/**
 * O PWA cria o <audio> com `new Audio()` (fora do DOM), entao document.querySelector('audio')
 * nao o enxerga. Este script registra cada instancia criada para o teste inspecionar o elemento real.
 */
const trackAudio = () => {
  const w = window as unknown as { __audios: HTMLAudioElement[]; Audio: typeof Audio };
  w.__audios = [];
  const Native = w.Audio;
  w.Audio = function (this: unknown, ...args: ConstructorParameters<typeof Audio>) {
    const a = new Native(...args);
    w.__audios.push(a);
    return a;
  } as unknown as typeof Audio;
  w.Audio.prototype = Native.prototype;
};

const currentTime = (page: Page) =>
  page.evaluate(() => {
    const list = (window as unknown as { __audios: HTMLAudioElement[] }).__audios;
    return list.length ? list[list.length - 1]!.currentTime : -1;
  });

async function login(page: Page) {
  await page.getByLabel('Usuário').fill(USER);
  await page.getByLabel('Senha').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

test('painel: enviar e publicar; PWA: tocar, recarregar e retomar a posicao', async ({ browser, baseURL }) => {
  expect(PASSWORD, 'defina E2E_ADMIN_PASSWORD').not.toBe('');
  const title = `E2E ${Date.now()}`;

  // ---- painel (desktop) ----
  const admin = await (await browser.newContext()).newPage();
  await admin.goto('/admin/');
  await login(admin);
  await admin.getByRole('link', { name: 'Enviar' }).click();
  await expect(admin.getByRole('heading', { name: 'Enviar' })).toBeVisible();

  await admin.locator('input[type=file]').setInputFiles(tinyMp3());
  const edit = admin.getByRole('link', { name: 'Editar' });
  await expect(edit).toBeVisible();
  await edit.click();

  await expect(admin.getByLabel('Título')).toBeVisible();
  await admin.getByLabel('Título').fill(title);
  await admin.getByRole('button', { name: 'Salvar' }).click();
  await expect(admin.getByText('Alterações salvas.')).toBeVisible();
  await admin.getByRole('button', { name: 'Publicar' }).click();
  await expect(admin.getByText('Episódio publicado.')).toBeVisible();

  // ---- PWA (celular) ----
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await ctx.addInitScript(trackAudio);
  const pwa = await ctx.newPage();
  await pwa.goto('/');
  await expect(pwa.getByRole('heading', { name: 'AppPodCast' })).toBeVisible();
  await login(pwa);
  // espera o login terminar (cookie gravado) antes de navegar, senao o goto aborta a requisicao
  await expect(pwa.getByRole('navigation', { name: 'Principal' })).toBeVisible();
  await pwa.goto('/biblioteca');
  const play = pwa.getByRole('button', { name: `Reproduzir ${title}` });
  await expect(play).toBeVisible();
  await play.click();

  await expect.poll(() => currentTime(pwa), { timeout: 30_000 }).toBeGreaterThan(0);
  // deixa tocar um pouco para a posicao ser relevante
  await expect.poll(() => currentTime(pwa), { timeout: 30_000 }).toBeGreaterThan(3);

  await pwa.getByRole('region', { name: 'Player' }).getByRole('button', { name: 'Pausar' }).click();
  const saved = await currentTime(pwa);
  expect(saved).toBeGreaterThan(3);

  // o servidor recebe a posicao ao pausar (flush)
  const serverPos = async () => {
    const res = await pwa.request.get(`${baseURL}/api/progress`);
    const rows = (await res.json()) as { positionSeconds: number }[];
    return rows.length ? Math.max(...rows.map((r) => r.positionSeconds)) : -1;
  };
  await expect.poll(serverPos, { timeout: 20_000 }).toBeGreaterThan(saved - 2);
  expect(await serverPos()).toBeLessThanOrEqual(saved + 2);

  // ---- recarrega e retoma ----
  // goto numa URL nova e um carregamento completo: documento novo, novo Audio, memoria zerada
  await pwa.goto('/biblioteca');
  const play2 = pwa.getByRole('button', { name: `Reproduzir ${title}` });
  await expect(play2).toBeVisible();
  await play2.click();
  await expect.poll(() => currentTime(pwa), { timeout: 30_000 }).toBeGreaterThan(saved - 2);
  const resumed = await currentTime(pwa);
  expect(resumed).toBeGreaterThanOrEqual(saved - 2);
  expect(resumed).toBeLessThanOrEqual(saved + 6); // tocou um pouco desde a retomada

  await ctx.close();
  await admin.context().close();
});

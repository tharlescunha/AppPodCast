// Verificação manual (fora do Vitest): roda uploadFile contra uma API REAL.
//
//   API_URL=http://127.0.0.1:3011 ADMIN_USERNAME=... ADMIN_PASSWORD=... \
//     npx tsx apps/admin/scripts/real-upload-check.mjs [tamanhoEmMB=150] [extensao=wav]
//
// Gera um WAV válido (cabeçalho + silêncio) em disco, envia como File apoiado em arquivo
// (nunca lido inteiro em memória), confere tamanho e a existência do episódio e imprime a RSS.
import { createWriteStream, openAsBlob } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { uploadFile } from '../src/upload/uploader.ts';

const base = process.env.API_URL ?? 'http://127.0.0.1:3011';
const mb = Number(process.argv[2] ?? 150);
const ext = process.argv[3] ?? 'wav';
if (ext !== 'wav') throw new Error('este script só gera WAV');

const dir = await mkdtemp(join(tmpdir(), 'upload-check-'));
const path = join(dir, `grande-${mb}mb.wav`);
try {
  // WAV PCM 16-bit mono 8 kHz
  const dataBytes = mb * 1024 * 1024 - 44;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24);
  h.writeUInt32LE(16000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(dataBytes, 40);
  const out = createWriteStream(path);
  out.write(h);
  const chunk = Buffer.alloc(1024 * 1024);
  for (let left = dataBytes; left > 0; left -= chunk.length) {
    if (!out.write(left >= chunk.length ? chunk : chunk.subarray(0, left))) await once(out, 'drain');
  }
  out.end();
  await once(out, 'finish');

  const blob = await openAsBlob(path);
  const file = new File([blob], `grande-${mb}mb.wav`);
  console.log(`arquivo: ${file.name} ${file.size} bytes`);

  // login e cookie
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD }),
  });
  if (!login.ok) throw new Error(`login falhou: ${login.status}`);
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const authed = (url, init = {}) =>
    fetch(`${base}${url}`, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie } });

  const t0 = Date.now();
  let lastPct = -1;
  let peakRss = 0;
  const sessions = [];
  const episode = await uploadFile(
    file,
    { fetch: authed },
    {
      onSession: (s) => sessions.push(s),
      onProgress: (sent, total) => {
        peakRss = Math.max(peakRss, process.memoryUsage().rss);
        const pct = Math.floor((sent / total) * 100);
        if (pct !== lastPct && pct % 10 === 0) console.log(`  ${pct}% (${sent}/${total})`);
        lastPct = pct;
      },
    },
  );
  console.log(`concluído em ${((Date.now() - t0) / 1000).toFixed(1)} s; partSize=${sessions[0].partSize}`);
  console.log(`episódio: ${episode.id} state=${episode.state} sizeBytes=${episode.sizeBytes}`);
  console.log(`pico de RSS do cliente: ${(peakRss / 1048576).toFixed(0)} MiB`);

  if (episode.sizeBytes !== file.size) throw new Error('tamanho do episódio não confere');
  const get = await authed(`/api/episodes/${episode.id}`);
  if (!get.ok) throw new Error(`episódio não encontrado: ${get.status}`);
  console.log('GET /api/episodes/:id ->', get.status, 'OK');
  const st = await authed(`/api/uploads/${sessions[0].uploadId}`);
  console.log(`upload removido do servidor após concluir: GET -> ${st.status} (esperado 404)`);
  console.log('RESULT: OK');
  if (process.env.KEEP_EPISODE !== '1') await authed(`/api/episodes/${episode.id}`, { method: 'DELETE' });
} finally {
  await rm(dir, { recursive: true, force: true });
}

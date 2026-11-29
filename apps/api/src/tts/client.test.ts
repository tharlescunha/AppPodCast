import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { TtsError, createTtsClient } from './client.js';
import { makeWav } from './wav-fixtures.js';

let server: Server | null = null;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server!.close(r));
  }
  server = null;
});

async function serve(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server!.close(r));
  }
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler(req, res, body));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const wav = makeWav(22050, 100);

describe('cliente do serviço tts', () => {
  it('sem URL configurada o serviço é considerado desabilitado', async () => {
    const c = createTtsClient({ url: undefined, timeoutMs: 1000 });
    expect(c.enabled).toBe(false);
    expect(await c.status()).toEqual({ available: false });
  });

  it('status: lista as vozes (id e nome) quando o serviço responde', async () => {
    const url = await serve((_req, res) =>
      json(res, 200, {
        voices: [{ id: 'a', name: 'A', language: 'pt-BR', sampleRate: 22050 }, { id: 5 }, { id: 'b', name: 'B' }],
      }),
    );
    const c = createTtsClient({ url, timeoutMs: 1000 });
    expect(await c.status()).toEqual({
      available: true,
      voices: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
    });
  });

  it('status: inalcançável, 5xx, JSON ruim, lista vazia ou lento -> available:false (nunca lança)', async () => {
    const dead = createTtsClient({ url: 'http://127.0.0.1:1', timeoutMs: 500 });
    expect(await dead.status()).toEqual({ available: false });

    const u500 = await serve((_r, res) => json(res, 500, { error: 'x' }));
    expect(await createTtsClient({ url: u500, timeoutMs: 500 }).status()).toEqual({ available: false });

    const bad = await serve((_r, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('nao-json');
    });
    expect(await createTtsClient({ url: bad, timeoutMs: 500 }).status()).toEqual({ available: false });

    const empty = await serve((_r, res) => json(res, 200, { voices: [] }));
    expect(await createTtsClient({ url: empty, timeoutMs: 500 }).status()).toEqual({ available: false });

    const slow = await serve(() => {
      /* nunca responde */
    });
    const t0 = Date.now();
    expect(await createTtsClient({ url: slow, timeoutMs: 60000, statusTimeoutMs: 150 }).status()).toEqual({
      available: false,
    });
    // bem abaixo do timeoutMs de 60 s: prova que statusTimeoutMs (150 ms) é que vale
    expect(Date.now() - t0).toBeLessThan(10000);
  });

  it('synthesize: envia text/voice em JSON e devolve o WAV', async () => {
    let seen: { method?: string; ct?: string; url?: string; body?: unknown } = {};
    const url = await serve((req, res, body) => {
      seen = { method: req.method, ct: req.headers['content-type'], url: req.url, body: JSON.parse(body) };
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(wav);
    });
    const out = await createTtsClient({ url, timeoutMs: 2000 }).synthesize('Olá', 'v1');
    expect(Buffer.compare(out, wav)).toBe(0);
    expect(seen).toMatchObject({
      method: 'POST',
      ct: 'application/json',
      url: '/synthesize',
      body: { text: 'Olá', voice: 'v1' },
    });
  });

  it('synthesize: 5xx é repetido (2 tentativas); persistente vira failed', async () => {
    let n = 0;
    const url = await serve((_r, res) => {
      n++;
      if (n === 1) return json(res, 500, { error: 'synthesis_failed' });
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(wav);
    });
    const c = createTtsClient({ url, timeoutMs: 2000, retryBackoffMs: 5 });
    expect((await c.synthesize('x', 'v')).length).toBe(wav.length);
    expect(n).toBe(2);

    n = 0;
    const always = await serve((_r, res) => {
      n++;
      json(res, 503, { error: 'busy' });
    });
    const err = await createTtsClient({ url: always, timeoutMs: 2000, retryBackoffMs: 5 })
      .synthesize('x', 'v')
      .catch((e) => e);
    expect(err).toBeInstanceOf(TtsError);
    expect(err.kind).toBe('failed');
    expect(n).toBe(2);
  });

  it('synthesize: serviço fora do ar -> unavailable', async () => {
    const err = await createTtsClient({ url: 'http://127.0.0.1:1', timeoutMs: 500, retryBackoffMs: 5 })
      .synthesize('x', 'v')
      .catch((e) => e);
    expect(err).toBeInstanceOf(TtsError);
    expect(err.kind).toBe('unavailable');
  });

  it('synthesize: 4xx não é repetido e vira rejected (sem o texto na mensagem)', async () => {
    let n = 0;
    const url = await serve((_r, res) => {
      n++;
      json(res, 422, { error: 'validation_error', message: 'texto-secreto' });
    });
    const err = await createTtsClient({ url, timeoutMs: 2000, retryBackoffMs: 5 })
      .synthesize('texto-secreto', 'v')
      .catch((e) => e);
    expect(err.kind).toBe('rejected');
    expect(n).toBe(1);
    expect(String(err.message)).not.toContain('texto-secreto');
  });

  it('synthesize: tempo limite por bloco é repetido uma vez e vira unavailable', async () => {
    let n = 0;
    const url = await serve(() => {
      n++; // nunca responde
    });
    const t0 = Date.now();
    const err = await createTtsClient({ url, timeoutMs: 150, retryBackoffMs: 5 })
      .synthesize('x', 'v')
      .catch((e) => e);
    expect(err.kind).toBe('unavailable');
    expect(n).toBe(2);
    // duas tentativas de 150 ms; folga para máquina carregada
    expect(Date.now() - t0).toBeLessThan(15000);
  });

  it('synthesize: corpo que não é WAV é falha', async () => {
    const url = await serve((_r, res) => {
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(Buffer.from('nao e um wav de verdade'));
    });
    const err = await createTtsClient({ url, timeoutMs: 1000, retryBackoffMs: 5 })
      .synthesize('x', 'v')
      .catch((e) => e);
    expect(err.kind).toBe('failed');
  });

  it('synthesize: o sinal de cancelamento interrompe sem repetir', async () => {
    let n = 0;
    const url = await serve(() => {
      n++;
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const err = await createTtsClient({ url, timeoutMs: 5000, retryBackoffMs: 5 })
      .synthesize('x', 'v', ac.signal)
      .catch((e) => e);
    expect(err.kind).toBe('aborted');
    expect(n).toBe(1);
  });
});

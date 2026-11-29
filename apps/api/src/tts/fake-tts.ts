import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeWav } from './wav-fixtures.js';

/** Serviço tts falso para os testes: mesma API do servidor Piper, WAV de senoide. */
export interface FakeTts {
  url: string;
  /** Textos recebidos em /synthesize, na ordem. */
  texts: string[];
  /** Vozes recebidas em /synthesize. */
  voicesSeen: string[];
  /** Muda o comportamento: 'ok' | 'fail' (HTTP 500) | 'reject' (HTTP 422). */
  mode: 'ok' | 'fail' | 'reject';
  /** Se definido, o pedido de número N (1 = primeiro) fica parado até gate(N).release(). */
  holdAt: number | null;
  release(): void;
  /** Resolve quando N pedidos de /synthesize já chegaram. */
  waitForRequests(n: number): Promise<void>;
  close(): Promise<void>;
}

export interface FakeTtsOptions {
  voices?: { id: string; name: string }[];
  rate?: number;
  /** Amostras por bloco (padrão 0,1 s). */
  samplesPerChunk?: number;
}

export async function startFakeTts(opts: FakeTtsOptions = {}): Promise<FakeTts> {
  const voices = opts.voices ?? [
    { id: 'pt_BR-faber-medium', name: 'Faber' },
    { id: 'pt_BR-cadu-medium', name: 'Cadu' },
  ];
  const rate = opts.rate ?? 22050;
  const samples = opts.samplesPerChunk ?? Math.round(rate * 0.1);
  const wav = makeWav(rate, samples);
  let releaseHold: (() => void) | null = null;
  let waiters: { n: number; resolve: () => void }[] = [];
  const sockets = new Set<import('node:net').Socket>();

  const fake: FakeTts = {
    url: '',
    texts: [],
    voicesSeen: [],
    mode: 'ok',
    holdAt: null,
    release() {
      releaseHold?.();
    },
    waitForRequests(n) {
      if (fake.texts.length >= n) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ n, resolve }));
    },
    async close() {
      releaseHold?.();
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };

  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      if (req.method === 'GET' && req.url === '/voices') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ voices: voices.map((v) => ({ ...v, language: 'pt-BR', sampleRate: rate })) }));
      }
      if (req.method === 'POST' && req.url === '/synthesize') {
        const data = JSON.parse(body) as { text: string; voice: string };
        fake.texts.push(data.text);
        fake.voicesSeen.push(data.voice);
        const n = fake.texts.length;
        waiters = waiters.filter((w) => {
          if (n >= w.n) {
            w.resolve();
            return false;
          }
          return true;
        });
        if (fake.holdAt === n) await new Promise<void>((r) => (releaseHold = r));
        if (fake.mode === 'fail') {
          res.writeHead(500, { 'content-type': 'application/json' });
          return void res.end(JSON.stringify({ error: 'synthesis_failed' }));
        }
        if (fake.mode === 'reject') {
          res.writeHead(422, { 'content-type': 'application/json' });
          return void res.end(JSON.stringify({ error: 'validation_error' }));
        }
        res.writeHead(200, { 'content-type': 'audio/wav' });
        return void res.end(wav);
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not_found"}');
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}

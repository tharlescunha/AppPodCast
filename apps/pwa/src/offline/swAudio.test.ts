import { describe, expect, it } from 'vitest';
import { asCaches, bytesOf, FakeCacheStorage } from './fakes.test-helper';
import { AUDIO_CACHE, audioCacheKey, handleAudioRequest, respondFromDownloads } from './swAudio';

const ORIGIN = 'https://app.test';
const URL1 = '/api/episodes/ep-1/audio?v=v1';
const data = bytesOf(1000);

async function setup() {
  const store = new FakeCacheStorage();
  await store.cache(AUDIO_CACHE).put(
    URL1,
    new Response(new Blob([data]), {
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1000', ETag: '"v1"' },
    }),
  );
  return store;
}
const req = (path: string, init: RequestInit & { origin?: string } = {}) =>
  new Request((init.origin ?? ORIGIN) + path, init);

describe('audioCacheKey', () => {
  it('só GET/HEAD de /api/episodes/:id/audio na mesma origem; a chave é caminho + query', () => {
    expect(audioCacheKey(req(URL1), ORIGIN)).toBe(URL1);
    expect(audioCacheKey(req('/api/episodes/ep-1/audio'), ORIGIN)).toBe('/api/episodes/ep-1/audio');
    expect(audioCacheKey(req(URL1, { method: 'HEAD' }), ORIGIN)).toBe(URL1);
    expect(audioCacheKey(req(URL1, { method: 'POST', body: 'x' }), ORIGIN)).toBeNull();
    expect(audioCacheKey(req(URL1, { origin: 'https://outro.test' }), ORIGIN)).toBeNull();
    expect(audioCacheKey(req('/api/episodes/ep-1'), ORIGIN)).toBeNull();
    expect(audioCacheKey(req('/api/episodes/ep-1/cover?size=512'), ORIGIN)).toBeNull();
    expect(audioCacheKey(req('/api/episodes/ep-1/audio/extra'), ORIGIN)).toBeNull();
    expect(audioCacheKey(req('/x/api/episodes/ep-1/audio'), ORIGIN)).toBeNull();
    expect(audioCacheKey(req('/api/progress/ep-1'), ORIGIN)).toBeNull();
  });
});

describe('respondFromDownloads', () => {
  it('em cache + Range: 206 com os bytes certos (vindos do Blob)', async () => {
    const store = await setup();
    const res = await respondFromDownloads(req(URL1, { headers: { Range: 'bytes=100-199' } }), asCaches(store), ORIGIN);
    expect(res?.status).toBe(206);
    expect(res?.headers.get('Content-Range')).toBe('bytes 100-199/1000');
    expect(res?.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(res?.headers.get('ETag')).toBe('"v1"');
    expect(new Uint8Array(await res!.arrayBuffer())).toEqual(data.slice(100, 200));
  });

  it('em cache sem Range: 200 com tudo; Range insatisfazível: 416', async () => {
    const store = await setup();
    const full = await respondFromDownloads(req(URL1), asCaches(store), ORIGIN);
    expect(full?.status).toBe(200);
    expect((await full!.arrayBuffer()).byteLength).toBe(1000);
    const bad = await respondFromDownloads(req(URL1, { headers: { Range: 'bytes=5000-' } }), asCaches(store), ORIGIN);
    expect(bad?.status).toBe(416);
  });

  it('fora do cache (outra versão, outro episódio): null = deixa ir à rede', async () => {
    const store = await setup();
    expect(await respondFromDownloads(req('/api/episodes/ep-1/audio?v=v2'), asCaches(store), ORIGIN)).toBeNull();
    expect(await respondFromDownloads(req('/api/episodes/ep-2/audio?v=v1'), asCaches(store), ORIGIN)).toBeNull();
    expect(await respondFromDownloads(req('/api/episodes/ep-1/audio'), asCaches(store), ORIGIN)).toBeNull();
  });

  it('URL que não é áudio, outra origem ou método de escrita: ignorado (null), sem nem abrir o cache', async () => {
    let opened = 0;
    const spy = {
      open: async () => {
        opened++;
        throw new Error('não devia abrir');
      },
    } as unknown as CacheStorage;
    expect(await respondFromDownloads(req('/api/episodes'), spy, ORIGIN)).toBeNull();
    expect(await respondFromDownloads(req(URL1, { origin: 'https://outro.test' }), spy, ORIGIN)).toBeNull();
    expect(await respondFromDownloads(req(URL1, { method: 'POST', body: 'x' }), spy, ORIGIN)).toBeNull();
    expect(opened).toBe(0);
  });

  it('HEAD: mesmos cabeçalhos, sem corpo', async () => {
    const store = await setup();
    const res = await respondFromDownloads(
      req(URL1, { method: 'HEAD', headers: { Range: 'bytes=0-9' } }),
      asCaches(store),
      ORIGIN,
    );
    expect(res?.status).toBe(206);
    expect(res?.headers.get('Content-Length')).toBe('10');
    expect((await res!.arrayBuffer()).byteLength).toBe(0);
  });

  it('falha ao abrir o cache: null (cai na rede em vez de quebrar a reprodução)', async () => {
    const broken = {
      open: async () => {
        throw new Error('boom');
      },
    } as unknown as CacheStorage;
    expect(await respondFromDownloads(req(URL1), broken, ORIGIN)).toBeNull();
  });

  it('o mesmo download pode ser servido várias vezes (seek repetido)', async () => {
    const store = await setup();
    for (const r of ['bytes=0-9', 'bytes=500-', 'bytes=0-9']) {
      const res = await respondFromDownloads(req(URL1, { headers: { Range: r } }), asCaches(store), ORIGIN);
      expect(res?.status).toBe(206);
      await res!.arrayBuffer();
    }
  });
});

describe('handleAudioRequest', () => {
  const net = (res: Response) => async () => res;
  const offline = async (): Promise<Response> => {
    throw new TypeError('Failed to fetch');
  };

  it('download com a versão pedida: serve do cache sem ir à rede', async () => {
    const store = await setup();
    let calls = 0;
    const res = await handleAudioRequest(req(URL1), asCaches(store), ORIGIN, async () => {
      calls++;
      return new Response('rede');
    });
    expect(res.status).toBe(200);
    expect(calls).toBe(0);
  });

  it('sem rede e sem a versão exata: serve o download desatualizado (mesmo episódio)', async () => {
    const store = await setup();
    const res = await handleAudioRequest(req('/api/episodes/ep-1/audio?v=v2'), asCaches(store), ORIGIN, offline);
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBe(1000);
  });

  it('com rede e sem a versão exata: vai à rede, não ao download antigo', async () => {
    const store = await setup();
    const res = await handleAudioRequest(
      req('/api/episodes/ep-1/audio?v=v2'),
      asCaches(store),
      ORIGIN,
      net(new Response('novo', { status: 200 })),
    );
    expect(await res.text()).toBe('novo');
  });

  it('sem rede e sem nenhum download do episódio: o erro de rede segue', async () => {
    const store = await setup();
    await expect(
      handleAudioRequest(req('/api/episodes/ep-2/audio?v=v1'), asCaches(store), ORIGIN, offline),
    ).rejects.toThrow('Failed to fetch');
  });
});

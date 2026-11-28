import { describe, expect, it } from 'vitest';
import { asCaches, FakeCacheStorage } from './fakes.test-helper';
import { COVERS_CACHE, DOWNLOAD_COVERS_CACHE, findCoverFallback, isCoverRequest } from './swCovers';

const O = 'https://app.test';
const r = (path: string, method = 'GET', origin = O) => new Request(origin + path, { method });

describe('isCoverRequest', () => {
  it('só GET de capa de episódio/tema na mesma origem', () => {
    expect(isCoverRequest(r('/api/episodes/e1/cover?size=256&v=c1'), O)).toBe(true);
    expect(isCoverRequest(r('/api/topics/t1/cover'), O)).toBe(true);
    expect(isCoverRequest(r('/api/episodes/e1/audio?v=1'), O)).toBe(false);
    expect(isCoverRequest(r('/api/episodes/e1'), O)).toBe(false);
    expect(isCoverRequest(r('/api/episodes/e1/cover', 'POST'), O)).toBe(false);
    expect(isCoverRequest(r('/api/episodes/e1/cover', 'GET', 'https://x.test'), O)).toBe(false);
    expect(isCoverRequest(r('/api/auth/me'), O)).toBe(false);
  });
});

describe('findCoverFallback', () => {
  const img = (tag: string) => new Response(new Blob([tag]));
  it('devolve a maior variante da mesma capa (mesmo v), dos dois caches', async () => {
    const store = new FakeCacheStorage();
    await store.cache(COVERS_CACHE).put('/api/episodes/e1/cover?size=1024&v=c1', img('big'));
    await store.cache(DOWNLOAD_COVERS_CACHE).put('/api/episodes/e1/cover?size=256&v=c1', img('small'));
    await store.cache(DOWNLOAD_COVERS_CACHE).put('/api/episodes/e1/cover?size=512&v=c0', img('old-v'));
    await store.cache(DOWNLOAD_COVERS_CACHE).put('/api/episodes/e2/cover?size=512&v=c1', img('other'));
    const res = await findCoverFallback(`${O}/api/episodes/e1/cover?size=512&v=c1`, asCaches(store));
    expect(await res?.text()).toBe('big');
  });

  it('sem nenhuma variante: undefined', async () => {
    const store = new FakeCacheStorage();
    await store.cache(COVERS_CACHE).put('/api/episodes/e1/cover?size=512&v=old', img('x'));
    expect(await findCoverFallback(`${O}/api/episodes/e1/cover?size=512&v=new`, asCaches(store))).toBeUndefined();
    expect(await findCoverFallback(`${O}/api/episodes/zz/cover?size=512&v=old`, asCaches(store))).toBeUndefined();
  });
});

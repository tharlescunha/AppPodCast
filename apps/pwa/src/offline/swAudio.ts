import { sliceRange } from './range';

/**
 * Lógica de decisão do service worker para o áudio baixado (módulo puro: sem `self`, para ser
 * testável em Node). O SW só responde por áudio que o usuário baixou de propósito; tudo o mais
 * (inclusive áudio não baixado) vai à rede sem ser tocado.
 */
export const AUDIO_CACHE = 'audio-v1';

const AUDIO_PATH = /^\/api\/episodes\/[^/]+\/audio$/;

/**
 * Chave de cache (caminho + query) de uma requisição de áudio do próprio app, ou null se a
 * requisição não é um GET/HEAD de `/api/episodes/:id/audio` na mesma origem.
 */
export function audioCacheKey(request: Pick<Request, 'url' | 'method'>, origin: string): string | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  let u: URL;
  try {
    u = new URL(request.url);
  } catch {
    return null;
  }
  if (u.origin !== origin || !AUDIO_PATH.test(u.pathname)) return null;
  return u.pathname + u.search;
}

/**
 * Se o áudio pedido está baixado (mesma URL exata, incluindo `?v=`), responde a partir do cache
 * com suporte a Range; senão devolve null e o chamador deixa a requisição seguir para a rede
 * (onde o servidor trata Range/If-Range de verdade).
 *
 * O corpo vem como Blob (`response.blob()` no Cache Storage fica em disco) e é fatiado com
 * `Blob.slice`: o arquivo nunca é carregado inteiro num ArrayBuffer.
 */
export async function respondFromDownloads(
  request: Request,
  cacheStorage: Pick<CacheStorage, 'open'>,
  origin: string,
  cacheName: string = AUDIO_CACHE,
  opts: { ignoreSearch?: boolean } = {},
): Promise<Response | null> {
  const key = audioCacheKey(request, origin);
  if (key === null) return null;
  try {
    const cache = await cacheStorage.open(cacheName);
    // string, não o Request: o `Range` do pedido não pode participar da busca no cache
    const cached = await cache.match(origin + key, opts.ignoreSearch ? { ignoreSearch: true } : undefined);
    if (!cached) return null;
    const blob = await cached.blob();
    const type = cached.headers.get('Content-Type') ?? blob.type ?? 'application/octet-stream';
    const res = sliceRange(blob, request.headers.get('Range'), type);
    const etag = cached.headers.get('ETag');
    if (etag) res.headers.set('ETag', etag);
    if (request.method === 'HEAD') return new Response(null, { status: res.status, headers: res.headers });
    return res;
  } catch {
    return null; // qualquer falha de armazenamento: tenta a rede
  }
}

/**
 * Handler do SW para áudio: download com a versão exata primeiro; depois a rede; e, se a rede
 * falhar (offline) e não há a versão exata, o download desatualizado do mesmo episódio
 * (`ignoreSearch`) ainda toca. Com rede, a versão antiga nunca é servida no lugar da nova.
 */
export async function handleAudioRequest(
  request: Request,
  cacheStorage: Pick<CacheStorage, 'open'>,
  origin: string,
  fetchFn: (r: Request) => Promise<Response>,
): Promise<Response> {
  const exact = await respondFromDownloads(request, cacheStorage, origin);
  if (exact) return exact;
  try {
    return await fetchFn(request);
  } catch (err) {
    const stale = await respondFromDownloads(request, cacheStorage, origin, AUDIO_CACHE, { ignoreSearch: true });
    if (stale) return stale;
    throw err;
  }
}

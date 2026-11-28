/**
 * Capas no service worker (módulo puro, testável em Node). As capas são imagens pequenas e a única
 * coisa de `/api/` que o SW guarda além do áudio baixado de propósito.
 */
/** Cache geral de capas (stale-while-revalidate, com limite de itens e de idade). */
export const COVERS_CACHE = 'covers-v1';
/** Capas dos episódios baixados: não expiram (a tela Downloads precisa delas sem rede). */
export const DOWNLOAD_COVERS_CACHE = 'downloads-covers-v1';

const COVER_PATH = /^\/api\/(episodes|topics)\/[^/]+\/cover$/;

export function isCoverRequest(request: Pick<Request, 'url' | 'method'>, origin: string): boolean {
  if (request.method !== 'GET') return false;
  try {
    const u = new URL(request.url);
    return u.origin === origin && COVER_PATH.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Sem rede e sem a variante exata (`size=`) no cache, serve outra variante da MESMA capa (mesmo
 * caminho e mesmo `v=`), a maior disponível: uma capa um pouco menor ou maior é melhor que o
 * gradiente genérico.
 */
export async function findCoverFallback(
  url: string,
  cacheStorage: Pick<CacheStorage, 'open'>,
  names: string[] = [COVERS_CACHE, DOWNLOAD_COVERS_CACHE],
): Promise<Response | undefined> {
  const want = new URL(url);
  const wantV = want.searchParams.get('v');
  let best: { size: number; cache: Cache; req: Request } | null = null;
  for (const name of names) {
    let cache: Cache;
    try {
      cache = await cacheStorage.open(name);
    } catch {
      continue;
    }
    for (const req of await cache.keys()) {
      const u = new URL(req.url);
      if (u.pathname !== want.pathname || u.searchParams.get('v') !== wantV) continue;
      const size = Number(u.searchParams.get('size')) || 0;
      if (!best || size > best.size) best = { size, cache, req };
    }
  }
  return best ? best.cache.match(best.req) : undefined;
}

/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { ExpirationPlugin } from 'workbox-expiration';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { StaleWhileRevalidate } from 'workbox-strategies';
import { audioCacheKey, respondFromDownloads } from './offline/swAudio';
import { COVERS_CACHE, findCoverFallback, isCoverRequest } from './offline/swCovers';
import { NAV_DENYLIST } from './swRoutes';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

// O que este service worker guarda e serve:
//  1. a casca do app (precache do Workbox + fallback de navegação para /index.html);
//  2. o ÁUDIO que o usuário baixou de propósito (cache `audio-v1`, escrito pela página), com Range;
//  3. capas de episódios/temas (`covers-v1`, stale-while-revalidate com limite).
// Todo o resto de /api/ (JSON, login, progresso, áudio não baixado) passa direto para a rede, sem
// cache: nenhum dado de conta fica no cache do SW.
//
// Uma nova versão fica em espera até a página mandar SKIP_WAITING (src/update.ts decide
// quando: nunca com áudio tocando), para nunca trocar o app por baixo de uma reprodução.
self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | undefined)?.type === 'SKIP_WAITING') void self.skipWaiting();
});
clientsClaim();

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Navegações do SPA caem no index.html; API, /admin/ e /gateway-health nunca.
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: NAV_DENYLIST }));

const ORIGIN = self.location.origin;

// Áudio baixado: a MESMA url (incluindo ?v=audioVersion) no cache `audio-v1` responde direto do
// disco, com Range (o <audio> exige 206 para arrastar a barra). Fora do cache, vai à rede como
// veio (o servidor trata Range/If-Range).
const audioHandler = async ({ request }: { request: Request }): Promise<Response> =>
  (await respondFromDownloads(request, self.caches, ORIGIN)) ?? fetch(request);
const isAudio = ({ request }: { request: Request }) => audioCacheKey(request, ORIGIN) !== null;
registerRoute(isAudio, audioHandler, 'GET');
registerRoute(isAudio, audioHandler, 'HEAD');

// Capas: servidas do cache e atualizadas em segundo plano. Só respostas 200 entram no cache.
const covers = new StaleWhileRevalidate({
  cacheName: COVERS_CACHE,
  plugins: [new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true })],
});
registerRoute(
  ({ request }) => isCoverRequest(request, ORIGIN),
  async (options) => {
    try {
      return await covers.handle(options);
    } catch (err) {
      // sem rede e sem esta variante em cache: outra variante da mesma capa serve
      const fallback = await findCoverFallback(options.request.url, self.caches);
      if (fallback) return fallback;
      throw err;
    }
  },
);

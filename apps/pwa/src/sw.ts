/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NAV_DENYLIST } from './swRoutes';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

// Casca mínima da Task 13: só o precache do app shell. A Task 16 completa este arquivo
// (cache de capas, áudio offline, etc.).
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

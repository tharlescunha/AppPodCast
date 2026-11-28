/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

// Casca mínima da Task 13: só o precache do app shell. A Task 16 completa este arquivo
// (cache de capas, áudio offline, etc.).
//
// Uma nova versão fica em espera até a página mandar SKIP_WAITING (main.tsx faz isso
// quando não há nada tocando), para nunca trocar o app por baixo de um áudio em reprodução.
self.addEventListener('message', (event) => {
  if ((event.data as { type?: string } | undefined)?.type === 'SKIP_WAITING') void self.skipWaiting();
});
clientsClaim();

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Navegações do SPA caem no index.html; a API nunca.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }),
);

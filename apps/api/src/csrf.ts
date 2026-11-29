import type { FastifyInstance } from 'fastify';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Guard global contra CSRF nas mutações de /api/: se o navegador informa `Sec-Fetch-Site` e o valor
 * não é `same-origin` (nosso painel/PWA) nem `none` (ação direta do usuário), a requisição veio de
 * outro site e é recusada com 403, antes de ler o corpo e de qualquer autenticação ou efeito.
 * Sem o cabeçalho (curl, scripts, navegadores antigos, testes) a requisição passa como antes.
 * É uma camada a mais além do cookie SameSite e do exigir JSON; não substitui nenhuma delas.
 */
export function registerCsrfGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (SAFE_METHODS.has(req.method)) return;
    const path = req.url.split('?', 1)[0]!;
    if (!path.startsWith('/api/')) return;
    const site = req.headers['sec-fetch-site'];
    if (site === undefined) return;
    if (site === 'same-origin' || site === 'none') return;
    return reply.code(403).header('Cache-Control', 'no-store').send({ error: 'forbidden' });
  });
}

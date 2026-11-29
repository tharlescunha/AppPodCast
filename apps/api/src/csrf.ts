import type { FastifyInstance } from 'fastify';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Guard global contra CSRF em TODA mutação (qualquer método que não seja GET/HEAD/OPTIONS), sem
 * olhar o caminho: o roteador decodifica escapes (`/%61pi/...`) e o gateway repassa a URL crua,
 * então um filtro por prefixo poderia ser contornado. Todas as rotas que alteram algo ficam em
 * /api; fora dela o guard só troca um 404 por 403 em requisições cross-site. Deve ser registrado
 * DEPOIS do guard do feed (que responde o 404 uniforme a mutações em /feed antes deste). Se o navegador informa `Sec-Fetch-Site` e o valor
 * não é `same-origin` (nosso painel/PWA) nem `none` (ação direta do usuário), a requisição veio de
 * outro site e é recusada com 403, antes de ler o corpo e de qualquer autenticação ou efeito.
 * Sem o cabeçalho (curl, scripts, navegadores antigos, testes) a requisição passa como antes.
 * É uma camada a mais além do cookie SameSite e do exigir JSON; não substitui nenhuma delas.
 */
export function registerCsrfGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (SAFE_METHODS.has(req.method)) return;
    const site = req.headers['sec-fetch-site'];
    if (site === undefined) return;
    if (site === 'same-origin' || site === 'none') return;
    return reply.code(403).header('Cache-Control', 'no-store').send({ error: 'forbidden' });
  });
}

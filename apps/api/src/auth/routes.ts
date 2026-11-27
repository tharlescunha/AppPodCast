import { loginSchema } from '@appodcast/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { users } from '../db/schema.js';
import { hashPassword, verifyPassword } from './password.js';
import { FailureLimiter } from './rate-limit.js';
import {
  clearSessionCookie,
  createSession,
  deleteSession,
  findSessionUser,
  setSessionCookie,
  tokenFromRequest,
} from './session.js';

declare module 'fastify' {
  interface FastifyInstance {
    requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
  interface FastifyRequest {
    user?: { id: string; username: string };
  }
}

// hash argon2id descartável, mesmos parâmetros dos hashes reais
const dummyHash = hashPassword('senha-descartavel-sem-uso');

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const limiter = new FailureLimiter(
    app.config.loginRateLimitMax,
    app.config.loginRateLimitWindowMs,
  );

  app.decorateRequest('user', undefined);
  app.decorate('requireAuth', async (req: FastifyRequest, reply: FastifyReply) => {
    const token = tokenFromRequest(req);
    const user = token ? await findSessionUser(app.db, token) : null;
    if (!user) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
    req.user = user;
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const ticket = limiter.reserve(req.ip);
    if (ticket === null) {
      return reply.code(429).send({ error: 'too_many_attempts' });
    }
    const { username, password } = parsed.data;
    let user: typeof users.$inferSelect | undefined;
    let ok = false;
    try {
      [user] = await app.db.select().from(users).where(eq(users.username, username)).limit(1);
      // usuário inexistente também paga o custo do argon2 (evita revelar o usuário pelo tempo)
      ok = await verifyPassword(user ? user.passwordHash : await dummyHash, password);
      if (!user) ok = false;
    } catch (err) {
      limiter.release(req.ip, ticket);
      throw err;
    }
    if (!user || !ok) {
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    limiter.release(req.ip, ticket);
    const token = await createSession(app.db, user.id);
    setSessionCookie(req, reply, token);
    return { username: user.username };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = tokenFromRequest(req);
    if (token) await deleteSession(app.db, token);
    clearSessionCookie(req, reply);
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: app.requireAuth }, async (req) => {
    return { username: req.user!.username };
  });
}

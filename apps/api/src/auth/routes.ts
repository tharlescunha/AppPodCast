import { loginSchema } from '@appodcast/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { users } from '../db/schema.js';
import { verifyPassword } from './password.js';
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
    if (limiter.isBlocked(req.ip)) {
      return reply.code(429).send({ error: 'too_many_attempts' });
    }
    const { username, password } = parsed.data;
    const [user] = await app.db.select().from(users).where(eq(users.username, username)).limit(1);
    const ok = user ? await verifyPassword(user.passwordHash, password) : false;
    if (!user || !ok) {
      limiter.recordFailure(req.ip);
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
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

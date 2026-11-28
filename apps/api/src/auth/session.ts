import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema.js';

export const SESSION_COOKIE = 'session';
export const SESSION_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
/** Renovação deslizante: com menos que isto para expirar, a sessão volta a valer 90 dias. */
export const SESSION_RENEW_BELOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A sessão deve ser renovada? (< 30 dias restantes.) Depois de renovar restam 90 dias, então o
 * próximo UPDATE só acontece ~60 dias depois: no máximo uma gravação por sessão a cada 60 dias,
 * nunca uma por requisição.
 */
export function shouldRenewSession(expiresAt: Date, now: number = Date.now()): boolean {
  return expiresAt.getTime() - now < SESSION_RENEW_BELOW_MS;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt: new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000),
  });
  return token;
}

export async function findSessionUser(
  db: Db,
  token: string,
): Promise<{ id: string; username: string; expiresAt: Date } | null> {
  const rows = await db
    .select({ id: users.id, username: users.username, expiresAt: sessions.expiresAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return rows[0] ?? null;
}

/** Estende a sessão para agora + 90 dias (condicional: requisições simultâneas gravam o mesmo valor). */
export async function renewSession(db: Db, token: string): Promise<void> {
  const now = Date.now();
  await db
    .update(sessions)
    .set({ expiresAt: new Date(now + SESSION_MAX_AGE_SECONDS * 1000) })
    .where(
      and(eq(sessions.id, hashToken(token)), lt(sessions.expiresAt, new Date(now + SESSION_RENEW_BELOW_MS))),
    );
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

export function tokenFromRequest(req: FastifyRequest): string | undefined {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE] || undefined;
}

function isHttps(req: FastifyRequest): boolean {
  const h = req.headers['x-forwarded-proto'];
  const v = Array.isArray(h) ? h[0] : h;
  return v?.split(',')[0]?.trim().toLowerCase() === 'https';
}

function buildCookie(req: FastifyRequest, value: string, maxAge: number): string {
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string): void {
  reply.header('set-cookie', buildCookie(req, token, SESSION_MAX_AGE_SECONDS));
}

export function clearSessionCookie(req: FastifyRequest, reply: FastifyReply): void {
  reply.header('set-cookie', buildCookie(req, '', 0));
}

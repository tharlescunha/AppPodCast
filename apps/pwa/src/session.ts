import { ApiError } from './api';

export type SessionState =
  | { kind: 'authenticated'; username: string }
  | { kind: 'login' }
  /** sem rede ou servidor fora: mantém o app aberto (a sessão pode estar válida) */
  | { kind: 'offline' };

export type MeResult = { ok: true; username: string } | { ok: false; error: unknown };

/** Só um 401 de verdade manda para o login; qualquer outra falha mantém o app. */
export function resolveSession(r: MeResult): SessionState {
  if (r.ok) return { kind: 'authenticated', username: r.username };
  if (r.error instanceof ApiError && r.error.status === 401) return { kind: 'login' };
  return { kind: 'offline' };
}

/** 'done': pode ir ao login; 'offline': o cookie continua válido; 'failed': erro do servidor. */
export function logoutOutcome(err: unknown): 'done' | 'offline' | 'failed' {
  if (err === null || err === undefined) return 'done';
  if (err instanceof ApiError) return err.status === 401 ? 'done' : 'failed';
  return 'offline';
}

const KEY = 'appodcast.username';

export function cachedUsername(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function cacheUsername(name: string): void {
  try {
    localStorage.setItem(KEY, name);
  } catch {
    /* sem armazenamento */
  }
}
export function clearCachedUsername(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* sem armazenamento */
  }
}

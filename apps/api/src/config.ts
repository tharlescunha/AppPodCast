import { PART_SIZE } from '@appodcast/shared';
import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/** Prefixo dos valores de exemplo do .env.example (ex.: troque-esta-senha); recusados em produção. */
export const PLACEHOLDER_PREFIX = 'troque';

/** Variável vazia (ou só espaços) equivale a não definida. */
const emptyToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const envSchema = z.object({
  // Ou DATABASE_URL pronta, ou as partes POSTGRES_* (a senha é codificada na URL por nós).
  DATABASE_URL: z.string().optional(),
  POSTGRES_PASSWORD: z.string().optional(),
  POSTGRES_USER: z.string().min(1).default('podcast'),
  POSTGRES_HOST: z.string().min(1).default('postgres'),
  POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  POSTGRES_DB: z.string().min(1).default('podcast'),
  SESSION_SECRET: z.string().min(16, 'deve ter ao menos 16 caracteres'),
  ADMIN_USERNAME: z.string().min(1),
  ADMIN_PASSWORD: z.string().min(1),
  MEDIA_DIR: z.string().min(1).default('./media'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
  UPLOAD_PART_SIZE: z.coerce.number().int().min(1).default(PART_SIZE),
  LOG_LEVEL: z.enum(logLevels).default('info'),
  // 'true' | 'false' | número de saltos. O gateway (nginx) DEVE sobrescrever X-Forwarded-For
  // com o IP real do cliente; só então 'true' é seguro (senão o cliente forja o IP).
  TRUST_PROXY: z
    .string()
    .default('false')
    .transform((v, ctx): boolean | number => {
      const s = v.trim().toLowerCase();
      if (s === 'true') return true;
      if (s === 'false' || s === '') return false;
      if (/^[1-9]\d*$/.test(s)) return Number(s);
      ctx.addIssue({ code: 'custom', message: "use 'true', 'false' ou um inteiro positivo" });
      return z.NEVER;
    }),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(5),
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1).default(60_000),
  // Feed RSS privado: falhas de token permitidas por IP na janela (sucessos nunca consomem).
  // Vazio = não definido (o docker-compose repassa `${VAR:-}`): vale o padrão, nunca 0.
  FEED_RATE_LIMIT_MAX: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(30)),
  FEED_RATE_LIMIT_WINDOW_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).default(600_000)),
  // Origem pública (ex.: https://podcast.seudominio.com) usada nas URLs do feed. Vazio = deduzir
  // de Host / X-Forwarded-Proto.
  PUBLIC_BASE_URL: z.string().optional(),
  // Texto para áudio (opcional): origem do serviço `tts` (ex.: http://tts:5002). Vazio = recurso
  // desligado. TTS_TIMEOUT_MS é o tempo limite de CADA bloco de texto sintetizado.
  TTS_URL: z.string().optional(),
  TTS_TIMEOUT_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1000).default(120_000),
  ),
});

export interface Config {
  databaseUrl: string;
  mediaDir: string;
  sessionSecret: string;
  adminUsername: string;
  adminPassword: string;
  port: number;
  ffmpegPath: string;
  ffprobePath: string;
  /** Tamanho das partes do upload (padrão PART_SIZE; testes usam valores pequenos). */
  uploadPartSize?: number;
  logLevel: (typeof logLevels)[number];
  /** Repassado ao Fastify (req.ip via X-Forwarded-For). Ver comentário em TRUST_PROXY. */
  trustProxy: boolean | number;
  /** Falhas de login permitidas por IP na janela; a seguinte recebe 429. */
  loginRateLimitMax: number;
  loginRateLimitWindowMs: number;
  /** Falhas de token do feed por IP na janela; a seguinte recebe 429. */
  feedRateLimitMax: number;
  feedRateLimitWindowMs: number;
  /** Origem pública normalizada (sem barra final); undefined = deduzir de Host/X-Forwarded-Proto. */
  publicBaseUrl?: string;
  /** Origem do serviço de voz (sem barra final); undefined = texto para áudio desligado. */
  ttsUrl?: string;
  /** Tempo limite por bloco sintetizado. */
  ttsTimeoutMs: number;
}

/** Valida TTS_URL: origem http(s) sem credenciais, caminho, query ou fragmento. Vazio → undefined. */
export function parseTtsUrl(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error('TTS_URL: não é uma URL válida (ex.: http://tts:5002)');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('TTS_URL: deve começar com http:// ou https://');
  if (u.username || u.password) throw new Error('TTS_URL: não pode conter usuário/senha');
  if (u.search || u.hash || v.includes('?') || v.includes('#') || u.pathname !== '/') {
    throw new Error('TTS_URL: informe só a origem, sem caminho, query nem fragmento (ex.: http://tts:5002)');
  }
  return u.origin;
}

/**
 * Valida PUBLIC_BASE_URL: http(s)://host[:porta] sem usuário/senha, caminho, query ou fragmento
 * (uma barra final é tolerada e removida). Vazio/ausente → undefined. Lança Error em pt-BR.
 */
export function parsePublicBaseUrl(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error('PUBLIC_BASE_URL: não é uma URL válida (ex.: https://podcast.seudominio.com)');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('PUBLIC_BASE_URL: deve começar com http:// ou https://');
  }
  if (u.username || u.password) throw new Error('PUBLIC_BASE_URL: não pode conter usuário/senha');
  if (u.search || u.hash || v.includes('?') || v.includes('#')) {
    throw new Error('PUBLIC_BASE_URL: não pode conter query nem fragmento');
  }
  if (u.pathname !== '/') {
    throw new Error('PUBLIC_BASE_URL: informe só a origem, sem caminho (ex.: https://podcast.seudominio.com)');
  }
  return u.origin;
}

/**
 * Monta a URL do banco. `DATABASE_URL` pronta tem de ser uma URL válida; sem ela, usa as partes
 * `POSTGRES_*` com usuário/senha/banco passados por encodeURIComponent (uma senha com / @ : + = %
 * não quebra a URL). Lança Error em pt-BR com a causa.
 */
export function resolveDatabaseUrl(e: {
  DATABASE_URL?: string;
  POSTGRES_PASSWORD?: string;
  POSTGRES_USER: string;
  POSTGRES_HOST: string;
  POSTGRES_PORT: number;
  POSTGRES_DB: string;
}): string {
  const given = e.DATABASE_URL?.trim();
  if (given) {
    let u: URL;
    try {
      u = new URL(given);
      decodeURIComponent(u.password);
      decodeURIComponent(u.username);
    } catch {
      throw new Error(
        'DATABASE_URL: não é uma URL válida. Se a senha do banco tem caracteres especiais (/ @ : + = % #), ' +
          'use POSTGRES_PASSWORD (a API monta a URL e codifica a senha) ou codifique a senha na URL; ' +
          'para gerar uma senha segura sem caracteres especiais: openssl rand -hex 24',
      );
    }
    if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
      throw new Error("DATABASE_URL: deve começar com postgres:// ou postgresql://");
    }
    return given;
  }
  if (e.POSTGRES_PASSWORD === undefined || e.POSTGRES_PASSWORD === '') {
    throw new Error('DATABASE_URL: informe DATABASE_URL ou POSTGRES_PASSWORD (com POSTGRES_HOST/USER/DB se necessário)');
  }
  const enc = encodeURIComponent;
  return `postgres://${enc(e.POSTGRES_USER)}:${enc(e.POSTGRES_PASSWORD)}@${e.POSTGRES_HOST}:${e.POSTGRES_PORT}/${enc(e.POSTGRES_DB)}`;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    if (!env.DATABASE_URL?.trim() && !env.POSTGRES_PASSWORD) {
      issues.unshift('DATABASE_URL: informe DATABASE_URL ou POSTGRES_PASSWORD');
    }
    const detalhes = issues.join('; ');
    throw new Error(`Configuração inválida (variáveis de ambiente): ${detalhes}`);
  }
  const e = parsed.data;
  let databaseUrl: string;
  try {
    databaseUrl = resolveDatabaseUrl(e);
  } catch (err) {
    throw new Error(`Configuração inválida (variáveis de ambiente): ${(err as Error).message}`);
  }
  let publicBaseUrl: string | undefined;
  try {
    publicBaseUrl = parsePublicBaseUrl(e.PUBLIC_BASE_URL);
  } catch (err) {
    throw new Error(`Configuração inválida (variáveis de ambiente): ${(err as Error).message}`);
  }
  let ttsUrl: string | undefined;
  try {
    ttsUrl = parseTtsUrl(e.TTS_URL);
  } catch (err) {
    throw new Error(`Configuração inválida (variáveis de ambiente): ${(err as Error).message}`);
  }
  if (env.NODE_ENV === 'production') {
    const problemas: string[] = [];
    const isPlaceholder = (v: string) => v.trim().toLowerCase().startsWith(PLACEHOLDER_PREFIX);
    if (e.SESSION_SECRET.length < 32) {
      problemas.push('SESSION_SECRET: em produção deve ter ao menos 32 caracteres (ex.: openssl rand -base64 48)');
    }
    if (isPlaceholder(e.SESSION_SECRET)) {
      problemas.push('SESSION_SECRET: valor de exemplo do .env.example; gere um segredo aleatório');
    }
    if (e.ADMIN_PASSWORD.length < 12) {
      problemas.push('ADMIN_PASSWORD: em produção deve ter ao menos 12 caracteres');
    }
    if (isPlaceholder(e.ADMIN_PASSWORD)) {
      problemas.push('ADMIN_PASSWORD: valor de exemplo do .env.example; defina uma senha própria');
    }
    if (problemas.length) {
      throw new Error(`Configuração insegura para produção: ${problemas.join('; ')}`);
    }
  }
  return {
    databaseUrl,
    mediaDir: e.MEDIA_DIR,
    sessionSecret: e.SESSION_SECRET,
    adminUsername: e.ADMIN_USERNAME,
    adminPassword: e.ADMIN_PASSWORD,
    port: e.PORT,
    ffmpegPath: e.FFMPEG_PATH,
    ffprobePath: e.FFPROBE_PATH,
    uploadPartSize: e.UPLOAD_PART_SIZE,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    loginRateLimitMax: e.LOGIN_RATE_LIMIT_MAX,
    loginRateLimitWindowMs: e.LOGIN_RATE_LIMIT_WINDOW_MS,
    feedRateLimitMax: e.FEED_RATE_LIMIT_MAX,
    feedRateLimitWindowMs: e.FEED_RATE_LIMIT_WINDOW_MS,
    publicBaseUrl,
    ttsUrl,
    ttsTimeoutMs: e.TTS_TIMEOUT_MS,
  };
}

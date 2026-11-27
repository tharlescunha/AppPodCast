import { PART_SIZE } from '@appodcast/shared';
import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

/** Prefixo dos valores de exemplo do .env.example (ex.: troque-esta-senha); recusados em produção. */
export const PLACEHOLDER_PREFIX = 'troque';

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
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
      if (/^[1-9]d*$/.test(s)) return Number(s);
      ctx.addIssue({ code: 'custom', message: "use 'true', 'false' ou um inteiro positivo" });
      return z.NEVER;
    }),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(5),
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1).default(60_000),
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
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const detalhes = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Configuração inválida (variáveis de ambiente): ${detalhes}`);
  }
  const e = parsed.data;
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
    databaseUrl: e.DATABASE_URL,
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
  };
}

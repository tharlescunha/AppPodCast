import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(16, 'deve ter ao menos 16 caracteres'),
  ADMIN_USERNAME: z.string().min(1),
  ADMIN_PASSWORD: z.string().min(1),
  MEDIA_DIR: z.string().min(1).default('./media'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
  LOG_LEVEL: z.enum(logLevels).default('info'),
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
  logLevel: (typeof logLevels)[number];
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
  return {
    databaseUrl: e.DATABASE_URL,
    mediaDir: e.MEDIA_DIR,
    sessionSecret: e.SESSION_SECRET,
    adminUsername: e.ADMIN_USERNAME,
    adminPassword: e.ADMIN_PASSWORD,
    port: e.PORT,
    ffmpegPath: e.FFMPEG_PATH,
    ffprobePath: e.FFPROBE_PATH,
    logLevel: e.LOG_LEVEL,
    loginRateLimitMax: e.LOGIN_RATE_LIMIT_MAX,
    loginRateLimitWindowMs: e.LOGIN_RATE_LIMIT_WINDOW_MS,
  };
}

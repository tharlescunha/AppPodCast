import { scrubFeedText } from './feed/token.js';

type ErrLike = Error & {
  code?: unknown;
  statusCode?: unknown;
  constraint_name?: unknown;
  constraint?: unknown;
  validation?: unknown;
  cause?: unknown;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/** Só os caminhos dos campos inválidos (nunca valores, parâmetros ou mensagens com o dado enviado). */
function validationPaths(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const item of v.slice(0, 20)) {
    const e = (item ?? {}) as { instancePath?: unknown; params?: { missingProperty?: unknown } };
    const base = str(e.instancePath) ?? '';
    const missing = str(e.params?.missingProperty);
    out.push(missing ? `${base}/${missing}` : base || '/');
  }
  return out;
}

/**
 * Serializador de erros do log. Mantém o que ajuda a diagnosticar (tipo, mensagem, stack, código,
 * status HTTP, nome da constraint do Postgres, causa e campos inválidos) e descarta o que pode
 * carregar dados de linha (`detail`, `where`, parâmetros, corpo). Todo texto passa pela redação do
 * token do feed.
 */
export function serializeErr(err: ErrLike): { type: string; message: string; stack: string; [k: string]: unknown } {
  const out: { type: string; message: string; stack: string; [k: string]: unknown } = {
    type: err.name,
    message: scrubFeedText(String(err.message)),
    stack: scrubFeedText(err.stack ?? ''),
    code: str(err.code) ?? num(err.code),
  };
  const status = num(err.statusCode);
  if (status !== undefined) out.statusCode = status;
  const constraint = str(err.constraint_name) ?? str(err.constraint);
  if (constraint) out.constraint = scrubFeedText(constraint);
  const paths = validationPaths(err.validation);
  if (paths) out.validation = paths.map((p) => scrubFeedText(p));
  const cause = err.cause as ErrLike | undefined;
  if (cause && typeof cause === 'object') {
    out.cause = {
      type: str(cause.name),
      message: scrubFeedText(String(cause.message ?? '')),
      code: str(cause.code) ?? num(cause.code),
    };
  }
  return out;
}

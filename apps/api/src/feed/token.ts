import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 32 bytes aleatórios do CSPRNG em base64url (43 caracteres, 256 bits de entropia). */
export function generateFeedToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Comparação em tempo constante. Os dois lados passam por SHA-256 antes do timingSafeEqual:
 * ficam com o mesmo tamanho (timingSafeEqual exige) sem revelar o tamanho do token real nem
 * o prefixo comum. Vazio / ausente nunca casa.
 */
export function tokensEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') return false;
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Esconde o token de URLs do feed para logs: `/feed/<token>/feed.xml` → `/feed/***\/feed.xml`.
 * Decodifica antes (o roteador aceita `/%66eed/...`); se o caminho decodificado cai sob /feed/,
 * o segmento do token é descartado, venha como vier (inclusive URL absoluta ou barras duplas).
 * URLs fora de /feed/ passam intactas.
 */
export function redactFeedUrl(url: string): string {
  const q = url.search(/[?#]/);
  const rawPath = q === -1 ? url : url.slice(0, q);
  const rest = q === -1 ? '' : url.slice(q);
  const path = safeDecode(rawPath).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  const m = /^\/+feed(?:\/+([^/]*))?(\/.*)?$/i.exec(path);
  if (!m) return url;
  return `/feed/***${m[2] ?? ''}${rest}`;
}

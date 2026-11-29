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

/** Decodifica %XX (até 3 camadas); sequência inválida decodifica só os pares válidos, nunca lança. */
function decodeDeep(input: string): string {
  let s = input;
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(s);
    } catch {
      next = s.replace(/%([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
    }
    if (next === s) break;
    s = next;
  }
  return s;
}

const LONG_TOKEN_RE = /[A-Za-z0-9_-]{20,}/g;
const UUID_ONLY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Esconde runs longos base64url, poupando UUIDs (ids de episódio/tema são úteis no log e públicos no feed). */
const hideLong = (s: string): string => s.replace(LONG_TOKEN_RE, (m) => (UUID_ONLY_RE.test(m) ? m : '***'));

/** Segmentos do caminho depois de resolver `.`/`..` e barras repetidas (como o nginx/roteador veem). */
function resolvedSegments(path: string): string[] {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out;
}

/**
 * O caminho pertence ao feed? Decodifica, colapsa barras, resolve `..` e compara o primeiro
 * segmento sem diferenciar caixa: `//Feed/x`, `/api/%2e%2e/feed/x` e `/%66eed/x` contam.
 */
export function isFeedPath(url: string): boolean {
  const d = decodeDeep(url).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  const q = d.search(/[?#]/);
  const segs = resolvedSegments(q === -1 ? d : d.slice(0, q));
  return segs[0]?.toLowerCase() === 'feed';
}

/**
 * Esconde o token de URLs para logs. Generoso de propósito: se, depois de decodificar, algum
 * segmento do caminho é `feed` (qualquer caixa/posição), esconde (a) o segmento seguinte quando o
 * `feed` é a raiz da rota e (b) QUALQUER segmento/valor de query com 20+ caracteres base64url.
 * `/api/feed/settings` e demais URLs sem segmento `feed` passam intactas. O resultado, quando há
 * redação, usa o caminho decodificado (só para log).
 */
export function redactFeedUrl(url: string): string {
  const d = decodeDeep(url).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  const q = d.search(/[?#]/);
  const path = q === -1 ? d : d.slice(0, q);
  const rest = q === -1 ? '' : d.slice(q);
  const segs = path.split('/');
  if (!segs.some((s) => s.toLowerCase() === 'feed')) return url;
  const hide = new Set<number>();
  segs.forEach((s, i) => {
    if (s.toLowerCase() !== 'feed' || segs[i - 1]?.toLowerCase() === 'api') return;
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[j] !== '') {
        hide.add(j);
        break;
      }
    }
  });
  const outPath = segs
    .map((s, i) => (hide.has(i) ? '***' : hideLong(s)))
    .join('/');
  return `${outPath}${hideLong(rest)}`;
}

/** Texto livre (mensagens de erro/stack): se menciona `feed`, esconde runs longos base64url. */
export function scrubFeedText(text: string): string {
  const d = decodeDeep(text);
  if (!/feed/i.test(d)) return text;
  return hideLong(d);
}

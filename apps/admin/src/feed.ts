import type { FeedSettingsDTO } from '@appodcast/shared';

export const FEED_WARNING =
  'Quem tiver este endereço pode ouvir os episódios publicados; não compartilhe. ' +
  'Se ele vazar, use "Gerar novo endereço".';

export interface FeedRow {
  key: string;
  label: string;
  url: string;
}

/** Linhas da tela: o feed geral e um por tema (na ordem dos temas). Sem URLs (feed desligado): vazio. */
export function buildFeedRows(s: Pick<FeedSettingsDTO, 'urls'>): FeedRow[] {
  if (!s.urls) return [];
  return [
    { key: 'all', label: 'Todos os episódios publicados', url: s.urls.all },
    ...s.urls.topics.map((t) => ({ key: t.id, label: t.name, url: t.url })),
  ];
}

export interface BaseUrlHint {
  tone: 'ok' | 'warn';
  text: string;
}

function isLocalHost(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost');
  } catch {
    return false;
  }
}

/** Explica de onde vem a base dos endereços e quando vale fixá-la em PUBLIC_BASE_URL. */
export function baseUrlHint(s: Pick<FeedSettingsDTO, 'baseUrl' | 'baseUrlConfigured'>): BaseUrlHint {
  if (s.baseUrlConfigured) {
    return { tone: 'ok', text: `Endereço público configurado (PUBLIC_BASE_URL): ${s.baseUrl}` };
  }
  const local = isLocalHost(s.baseUrl)
    ? ' Este é um endereço local: só funciona neste computador ou na sua rede, não pelo celular fora de casa.'
    : '';
  return {
    tone: 'warn',
    text:
      `Os endereços usam ${s.baseUrl}, deduzido do endereço que você está acessando agora.${local} ` +
      'Para fixar o endereço público (por exemplo, o do túnel Cloudflare), defina PUBLIC_BASE_URL no .env e reinicie a API.',
  };
}

export interface CopyDeps {
  /** navigator.clipboard.writeText (ausente fora de HTTPS/localhost). */
  writeText?: (text: string) => Promise<void>;
  /** Plano B: textarea + document.execCommand('copy'); true se copiou. */
  execCopy?: (text: string) => boolean;
}

function browserDeps(): CopyDeps {
  return {
    writeText:
      typeof navigator !== 'undefined' && navigator.clipboard?.writeText
        ? (t) => navigator.clipboard.writeText(t)
        : undefined,
    execCopy: (text) => {
      if (typeof document === 'undefined') return false;
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        return document.execCommand('copy');
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    },
  };
}

/** Copia para a área de transferência; 'failed' quando nada funcionou (a tela pede cópia manual). */
export async function copyText(text: string, deps: CopyDeps = browserDeps()): Promise<'ok' | 'failed'> {
  if (deps.writeText) {
    try {
      await deps.writeText(text);
      return 'ok';
    } catch {
      /* permissão negada / contexto inseguro: tenta o plano B */
    }
  }
  try {
    return deps.execCopy?.(text) ? 'ok' : 'failed';
  } catch {
    return 'failed';
  }
}

import { markdownToPlain } from '@appodcast/shared';
import { el, oneLine, textEl, truncate, xmlDocument, type XmlElement } from './xml.js';

/** Limite do campo de descrição aceito pelos diretórios (Apple: 4000 caracteres). */
export const MAX_DESCRIPTION_CHARS = 4000;
export const MAX_TITLE_CHARS = 255;
export const FEED_AUTHOR = 'AppPodCast';

export interface FeedItem {
  /** UUID do episódio: vira o guid estável (não muda se o áudio for trocado). */
  id: string;
  title: string;
  /** Markdown; vira texto simples. */
  description: string;
  createdAt: Date;
  durationSeconds: number | null;
  enclosureUrl: string;
  enclosureLength: number;
  enclosureType: string;
  imageUrl: string | null;
  /** Posição dentro do tema (1 = primeiro da ordem do tema); omitido no feed geral. */
  episodeNumber?: number;
}

export interface FeedChannel {
  title: string;
  /** Markdown/texto; vira texto simples. */
  description: string;
  /** Página do canal (a origem pública). */
  link: string;
  /** URL deste feed (atom:link rel=self). */
  selfUrl: string;
  imageUrl: string;
  /** `serial` nos feeds de tema (cursos: os apps tocam em ordem de itunes:episode). */
  type: 'episodic' | 'serial';
  items: FeedItem[];
}

const plain = (md: string, max: number) => truncate(markdownToPlain(md.replace(/\u0000/g, '')), max);

function itemElement(it: FeedItem): XmlElement {
  const title = truncate(oneLine(it.title), MAX_TITLE_CHARS) || 'Episódio';
  const description = plain(it.description, MAX_DESCRIPTION_CHARS) || title;
  const kids: XmlElement[] = [
    textEl('title', title),
    textEl('description', description),
    textEl('itunes:summary', description),
    el('enclosure', {
      url: it.enclosureUrl,
      length: Math.max(0, Math.trunc(it.enclosureLength)),
      type: it.enclosureType,
    }),
    textEl('guid', it.id, { isPermaLink: 'false' }),
    textEl('pubDate', it.createdAt.toUTCString()),
  ];
  if (it.durationSeconds !== null && Number.isFinite(it.durationSeconds)) {
    kids.push(textEl('itunes:duration', String(Math.max(0, Math.round(it.durationSeconds)))));
  }
  if (it.episodeNumber !== undefined) kids.push(textEl('itunes:episode', String(it.episodeNumber)));
  kids.push(textEl('itunes:explicit', 'false'));
  if (it.imageUrl) kids.push(el('itunes:image', { href: it.imageUrl }));
  return el('item', {}, ...kids);
}

/** RSS 2.0 + namespace iTunes. Todo texto passa pelo escapador do serializador. */
export function buildFeedXml(ch: FeedChannel): string {
  const title = truncate(oneLine(ch.title), MAX_TITLE_CHARS) || FEED_AUTHOR;
  const description = plain(ch.description, MAX_DESCRIPTION_CHARS) || title;
  const channel = el(
    'channel',
    {},
    textEl('title', title),
    textEl('link', ch.link),
    textEl('description', description),
    textEl('language', 'pt-br'),
    el('atom:link', { href: ch.selfUrl, rel: 'self', type: 'application/rss+xml' }),
    el('image', {}, textEl('url', ch.imageUrl), textEl('title', title), textEl('link', ch.link)),
    textEl('itunes:author', FEED_AUTHOR),
    textEl('itunes:summary', description),
    el('itunes:image', { href: ch.imageUrl }),
    el('itunes:category', { text: 'Education' }),
    textEl('itunes:explicit', 'false'),
    textEl('itunes:type', ch.type),
    // feed privado: pede aos diretórios que não o listem
    textEl('itunes:block', 'Yes'),
    ...ch.items.map(itemElement),
  );
  const rss = el(
    'rss',
    {
      version: '2.0',
      'xmlns:itunes': 'http://www.itunes.com/dtds/podcast-1.0.dtd',
      'xmlns:atom': 'http://www.w3.org/2005/Atom',
    },
    channel,
  );
  return xmlDocument(rss);
}

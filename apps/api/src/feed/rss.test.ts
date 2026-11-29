import { XMLParser } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { assertWellFormed } from '../test/xml.js';
import { buildFeedXml, type FeedChannel, type FeedItem } from './rss.js';
import { escapeXml, oneLine, stripInvalidXml, truncate } from './xml.js';

const item = (o: Partial<FeedItem> = {}): FeedItem => ({
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Título',
  description: 'Descrição',
  createdAt: new Date('2026-03-04T05:06:07Z'),
  durationSeconds: 61.4,
  enclosureUrl: 'https://x.test/feed/T/audio/1.mp3',
  enclosureLength: 1234,
  enclosureType: 'audio/mpeg',
  imageUrl: null,
  ...o,
});
const channel = (o: Partial<FeedChannel> = {}): FeedChannel => ({
  title: 'AppPodCast',
  description: 'Desc',
  link: 'https://x.test',
  selfUrl: 'https://x.test/feed/T/feed.xml',
  imageUrl: 'https://x.test/icons/icon-512.png',
  type: 'episodic',
  items: [item()],
  ...o,
});
const parse = (xml: string) =>
  new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false }).parse(xml);

describe('escapeXml / stripInvalidXml', () => {
  it('escapa & < > aspas', () => {
    expect(escapeXml(`a & b < c > d "e" 'f'`)).toBe('a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;');
  });
  it('remove controles, NUL, substitutos soltos e U+FFFE/FFFF; mantém emoji e \\t \\n', () => {
    expect(stripInvalidXml('a\u0000b\u0001c\u001fd\u007fe\u0085f￾g￿h')).toBe('abcdefgh');
    expect(stripInvalidXml('x\ud800y\udc00z')).toBe('xyz');
    expect(stripInvalidXml('ok 🎧\tfim\n')).toBe('ok 🎧\tfim\n');
  });
  it('oneLine colapsa espaços e quebras; truncate não parte emoji', () => {
    expect(oneLine('  a \n\n b\t c ')).toBe('a b c');
    const t = truncate('🎧'.repeat(10), 5);
    expect([...t]).toHaveLength(5);
    expect(t.endsWith('…')).toBe(true);
    expect(t).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(truncate('curto', 10)).toBe('curto');
  });
});

describe('buildFeedXml', () => {
  it('estrutura RSS 2.0 + iTunes completa', () => {
    const xml = buildFeedXml(channel({ items: [item({ imageUrl: 'https://x.test/capa?v=1&w=2', episodeNumber: 3 })] }));
    assertWellFormed(xml);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    const rss = parse(xml).rss;
    expect(rss['@_version']).toBe('2.0');
    expect(rss['@_xmlns:itunes']).toBe('http://www.itunes.com/dtds/podcast-1.0.dtd');
    const ch = rss.channel;
    expect(ch.title).toBe('AppPodCast');
    expect(ch.language).toBe('pt-br');
    expect(ch['itunes:author']).toBe('AppPodCast');
    expect(ch['itunes:explicit']).toBe('false');
    expect(ch['itunes:type']).toBe('episodic');
    expect(ch['itunes:image']['@_href']).toBe('https://x.test/icons/icon-512.png');
    expect(ch['atom:link']['@_rel']).toBe('self');
    const it = ch.item;
    expect(it.title).toBe('Título');
    expect(it.guid['#text']).toBe('11111111-1111-4111-8111-111111111111');
    expect(it.guid['@_isPermaLink']).toBe('false');
    expect(it.pubDate).toBe('Wed, 04 Mar 2026 05:06:07 GMT');
    expect(it['itunes:duration']).toBe('61');
    expect(it['itunes:episode']).toBe('3');
    expect(it.enclosure['@_url']).toBe('https://x.test/feed/T/audio/1.mp3');
    expect(it.enclosure['@_length']).toBe('1234');
    expect(it.enclosure['@_type']).toBe('audio/mpeg');
    expect(it['itunes:image']['@_href']).toBe('https://x.test/capa?v=1&w=2');
  });

  it('descrição vira texto simples (sem marcadores Markdown) e itunes:summary a repete', () => {
    const xml = buildFeedXml(
      channel({ items: [item({ description: '# Olá\n\nTexto **forte** com [link](https://a.test) e `code`.\n\n- um\n- dois' })] }),
    );
    assertWellFormed(xml);
    const it = parse(xml).rss.channel.item;
    for (const s of [it.description, it['itunes:summary']]) {
      expect(s).toContain('Olá');
      expect(s).toContain('Texto forte com');
      expect(s).not.toMatch(/[*#`]|\]\(/);
    }
  });

  it('sem duração e sem número de episódio: os campos somem', () => {
    const xml = buildFeedXml(channel({ items: [item({ durationSeconds: null })] }));
    const it = parse(xml).rss.channel.item;
    expect(it['itunes:duration']).toBeUndefined();
    expect(it['itunes:episode']).toBeUndefined();
    expect(it['itunes:image']).toBeUndefined();
  });

  it('descrição vazia cai para o título', () => {
    const it = parse(buildFeedXml(channel({ items: [item({ title: 'T1', description: '' })] }))).rss.channel.item;
    expect(it.description).toBe('T1');
  });

  it('títulos hostis: &, <, aspas, emoji, controles, substitutos soltos, markup injetado', () => {
    const evil = [
      'Tom & Jerry <script>alert(1)</script> "aspas" \'apóstrofo\' 🎧',
      'controle\u0000\u0001\u0008\u000b\u000c\u001f\u007f fim',
      'solto\ud800 e \udc00 fim',
      ']]><evil/><![CDATA[x',
      '<?xml version="1.0"?>',
      '&amp; &lt; &#x1F600; &#0;',
    ];
    const xml = buildFeedXml(
      channel({
        title: 'Canal & <Tema> 🎧',
        description: 'x & y < z',
        items: evil.map((title, i) =>
          item({ id: `11111111-1111-4111-8111-11111111111${i}`, title, description: title }),
        ),
      }),
    );
    assertWellFormed(xml);
    const ch = parse(xml).rss.channel;
    expect(ch.title).toBe('Canal & <Tema> 🎧');
    const items = ch.item as { title: string; guid: { '#text': string } }[];
    expect(items).toHaveLength(evil.length);
    expect(items[0]!.title).toBe('Tom & Jerry <script>alert(1)</script> "aspas" \'apóstrofo\' 🎧');
    expect(items[1]!.title).toBe('controle fim');
    expect(items[2]!.title).toBe('solto e fim');
    expect(xml).not.toContain('<script>');
    expect(xml).not.toContain('<evil/>');
    expect(xml.match(/<\?xml/g)).toHaveLength(1);
  });

  it('título muito longo é truncado (255) e continua válido; descrição em 4000', () => {
    const xml = buildFeedXml(channel({ items: [item({ title: 'ã&<'.repeat(5000), description: 'palavra '.repeat(5000) })] }));
    assertWellFormed(xml);
    const it = parse(xml).rss.channel.item;
    expect([...it.title].length).toBeLessThanOrEqual(255);
    expect([...it.description].length).toBeLessThanOrEqual(4000);
  });

  it('atributos também são escapados (URL com & e aspas)', () => {
    const xml = buildFeedXml(channel({ items: [item({ enclosureUrl: 'https://x.test/a?b=1&c="2"<3>' })] }));
    assertWellFormed(xml);
    expect(parse(xml).rss.channel.item.enclosure['@_url']).toBe('https://x.test/a?b=1&c="2"<3>');
  });

  it('tipo serial nos feeds de tema', () => {
    expect(parse(buildFeedXml(channel({ type: 'serial' }))).rss.channel['itunes:type']).toBe('serial');
  });
});

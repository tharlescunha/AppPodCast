import { describe, expect, it } from 'vitest';
import { episodeCoverUrl } from '../covers/images.js';
import type { episodes } from '../db/schema.js';
import { toEpisodeDTO } from './dto.js';

const row = (o: Partial<typeof episodes.$inferSelect> = {}) =>
  ({
    id: 'ep-1',
    title: 'T',
    description: '',
    notes: '',
    topicId: 'tp-1',
    order: 0,
    state: 'published',
    errorMessage: null,
    durationSeconds: 60,
    sizeBytes: 10,
    mime: 'audio/mpeg',
    audioVersion: 'v1',
    coverPath: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...o,
  }) as typeof episodes.$inferSelect;

describe('capa do episódio (herda do tema)', () => {
  it('capa própria: usa a marca do episódio', () => {
    const dto = toEpisodeDTO(row({ coverPath: 'covers/episode/ep-1.1700' }), null, 'covers/topic/tp-1.9');
    expect(dto.coverUrl).toBe('/api/episodes/ep-1/cover?size=512&v=1700');
  });

  it('sem capa própria e com capa do tema: mesma rota do episódio, versão t<marca do tema>', () => {
    const dto = toEpisodeDTO(row(), null, 'covers/topic/tp-1.9000');
    expect(dto.coverUrl).toBe('/api/episodes/ep-1/cover?size=512&v=t9000');
  });

  it('a versão muda quando a capa do tema muda', () => {
    const a = episodeCoverUrl('ep-1', null, 'covers/topic/tp-1.1');
    const b = episodeCoverUrl('ep-1', null, 'covers/topic/tp-1.2');
    expect(a).not.toBe(b);
  });

  it('sem nenhuma capa (ou sem o parâmetro): null', () => {
    expect(toEpisodeDTO(row(), null, null).coverUrl).toBeNull();
    expect(toEpisodeDTO(row(), null).coverUrl).toBeNull();
    expect(toEpisodeDTO(row({ topicId: null }), null, null).coverUrl).toBeNull();
  });

  it('o size=512 continua reescrevível pelo cliente (coverSize troca só o size)', () => {
    const url = episodeCoverUrl('ep-1', null, 'covers/topic/tp-1.9000')!;
    expect(url.replace(/([?&])size=\d+/, '$1size=256')).toBe('/api/episodes/ep-1/cover?size=256&v=t9000');
  });
});

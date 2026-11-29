import { describe, expect, it } from 'vitest';
import {
  NO_TOPIC_NAME,
  NO_TOPIC_SLUG,
  apiTopicParam,
  noTopicCard,
  parseTopicFilter,
  showNoTopic,
} from './noTopic';

describe('"Sem tema"', () => {
  it('só aparece quando existe episódio sem tema', () => {
    expect(showNoTopic(0)).toBe(false);
    expect(showNoTopic(undefined)).toBe(false);
    expect(showNoTopic(-1)).toBe(false);
    expect(showNoTopic(1)).toBe(true);
  });

  it('o card usa a rota /tema/sem-tema e a contagem', () => {
    expect(noTopicCard(3)).toEqual({ id: NO_TOPIC_SLUG, name: NO_TOPIC_NAME, episodeCount: 3 });
    expect(NO_TOPIC_SLUG).toBe('sem-tema');
    expect(NO_TOPIC_NAME).toBe('Sem tema');
  });

  it('a rota vira o parâmetro da API (topicId=none) e os ids reais passam direto', () => {
    expect(apiTopicParam('sem-tema')).toBe('none');
    const id = '5d2f0c4e-0000-4000-8000-000000000000';
    expect(apiTopicParam(id)).toBe(id);
  });

  it('filtro da Biblioteca: só "sem-tema" é aceito', () => {
    expect(parseTopicFilter('sem-tema')).toBe('none');
    expect(parseTopicFilter('outro')).toBeUndefined();
    expect(parseTopicFilter(null)).toBeUndefined();
  });
});

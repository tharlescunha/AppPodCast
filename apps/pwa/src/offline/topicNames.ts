import type { TopicDTO } from '@appodcast/shared';

const KEY = 'appodcast.topicNames';

/** Guarda os nomes dos temas para a tela Downloads mostrá-los sem rede (melhor esforço). */
export function cacheTopicNames(topics: Pick<TopicDTO, 'id' | 'name'>[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(topics.map((t) => [t.id, t.name]))));
  } catch {
    /* sem armazenamento */
  }
}

export function cachedTopicNames(): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

import type { TopicDTO } from '@appodcast/shared';

export const LAST_TOPIC_KEY = 'appodcast-admin:upload-topic';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const defaultStore = (): Store | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** Temas em ordem alfabética (pt-BR, sem diferenciar maiúsculas/acentos); não altera a lista recebida. */
export function sortTopics<T extends Pick<TopicDTO, 'name'>>(topics: T[]): T[] {
  return [...topics].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }));
}

/** Último tema escolhido no envio; `null` ("Sem tema") se não existir mais ou o storage falhar. */
export function readLastTopic(
  topics: Pick<TopicDTO, 'id'>[],
  store: Store | undefined = defaultStore(),
): string | null {
  try {
    const id = store?.getItem(LAST_TOPIC_KEY);
    return id && topics.some((t) => t.id === id) ? id : null;
  } catch {
    return null;
  }
}

export function writeLastTopic(id: string | null, store: Store | undefined = defaultStore()): void {
  try {
    if (id) store?.setItem(LAST_TOPIC_KEY, id);
    else store?.removeItem(LAST_TOPIC_KEY);
  } catch {
    /* storage indisponível: só não lembramos */
  }
}

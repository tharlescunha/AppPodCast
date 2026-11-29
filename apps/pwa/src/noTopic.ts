import type { TopicDTO } from '@appodcast/shared';

/** Segmento da rota (/tema/sem-tema) e valor do filtro da Biblioteca (?tema=sem-tema). */
export const NO_TOPIC_SLUG = 'sem-tema';
export const NO_TOPIC_NAME = 'Sem tema';
export const NO_TOPIC_DESCRIPTION = 'Episódios que ainda não foram colocados em um tema.';

/** "Sem tema" só existe para o ouvinte quando há episódio publicado sem tema. */
export function showNoTopic(count: number | undefined): boolean {
  return typeof count === 'number' && count > 0;
}

/** Entrada com a forma de um tema para o card da grade. */
export function noTopicCard(count: number): Pick<TopicDTO, 'id' | 'name' | 'episodeCount'> {
  return { id: NO_TOPIC_SLUG, name: NO_TOPIC_NAME, episodeCount: count };
}

/** Valor de `topicId` na API para o id da rota ('none' = episódios sem tema). */
export function apiTopicParam(routeId: string): string {
  return routeId === NO_TOPIC_SLUG ? 'none' : routeId;
}

/** `?tema=` da Biblioteca → `topicId` da API (só "sem-tema" é aceito). */
export function parseTopicFilter(v: string | null): 'none' | undefined {
  return v === NO_TOPIC_SLUG ? 'none' : undefined;
}

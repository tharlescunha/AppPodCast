import type { TopicDTO } from '@appodcast/shared';
import { Link } from 'react-router-dom';
import { CoverImage } from './CoverImage';

export function TopicCard({ topic }: { topic: Pick<TopicDTO, 'id' | 'name' | 'episodeCount'> & { coverUrl?: string | null } }) {
  return (
    <Link to={`/tema/${topic.id}`} className="topic-card">
      <CoverImage url={topic.coverUrl ?? null} name={topic.name} className="topic-cover" />
      <span className="topic-name clamp-2">{topic.name}</span>
      <span className="muted small">
        {topic.episodeCount} {topic.episodeCount === 1 ? 'episódio' : 'episódios'}
      </span>
    </Link>
  );
}

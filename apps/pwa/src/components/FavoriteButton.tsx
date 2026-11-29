import type { EpisodeDTO } from '@appodcast/shared';
import { useEffect } from 'react';
import { favoriteLabel } from '../lib/favorites';
import { favoriteStore, useFavorite, useFavoriteSnapshot } from '../lib/favoritesApp';
import { HeartIcon } from './Icons';

/**
 * Coração "Ouvir depois". `icon` (44px) vai nas linhas de lista e no topo do player; `full` na
 * tela do episódio. aria-pressed + rótulo que diz a ação; fica aria-disabled (não disabled) com o
 * pedido em andamento para o foco do teclado não se perder.
 */
export function FavoriteButton({ ep, variant = 'icon' }: { ep: EpisodeDTO; variant?: 'icon' | 'full' }) {
  const { favorite, pending, toggle } = useFavorite(ep);
  const label = favoriteLabel(favorite);
  const onClick = () => {
    if (!pending) toggle();
  };
  if (variant === 'full') {
    return (
      <button
        type="button"
        className={favorite ? 'btn btn-lg fav-full on' : 'btn btn-lg fav-full'}
        aria-pressed={favorite}
        aria-disabled={pending}
        onClick={onClick}
      >
        <HeartIcon filled={favorite} /> {label}
      </button>
    );
  }
  return (
    <button
      type="button"
      className={favorite ? 'icon-btn fav-btn on' : 'icon-btn fav-btn'}
      aria-pressed={favorite}
      aria-label={label}
      aria-disabled={pending}
      onClick={onClick}
    >
      <HeartIcon filled={favorite} />
    </button>
  );
}

/** Tempo que o aviso de falha fica na tela. */
const NOTICE_MS = 4000;

/**
 * Aviso curto de falha ao favoritar (sem rede, etc.), flutuante e anunciado por leitor de tela.
 * Vive no Layout: o coração já voltou ao valor anterior quando ele aparece.
 */
export function FavoriteNotice() {
  const { notice } = useFavoriteSnapshot();
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => favoriteStore.dismissNotice(notice.seq), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);
  return (
    <div className="fav-notice-wrap" role="status">
      {notice && (
        <span key={notice.seq} className="fav-notice">
          {notice.message}
        </span>
      )}
    </div>
  );
}

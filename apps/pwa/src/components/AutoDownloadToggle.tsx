import { useId } from 'react';
import type { EpisodeDTO } from '@appodcast/shared';
import { Link } from 'react-router-dom';
import { runAutoDownloadNow } from '../offline/autoDownloadApp';
import { autoDownloadPrefs, autoTopicKey, useAutoDownload } from '../offline/autoDownloadState';

/**
 * Interruptor "Manter os novos episódios baixados" de um tema (ou do "Sem tema").
 * Ligar tira o "dispensado" dos episódios deste tema (foi uma decisão nova) e verifica na hora.
 */
export function AutoDownloadToggle({
  topicId,
  episodes,
  downloadedCount,
}: {
  topicId: string;
  /** episódios publicados do tema (undefined enquanto carrega) */
  episodes: EpisodeDTO[] | undefined;
  downloadedCount: number;
}) {
  const on = useAutoDownload(topicId);
  const descId = useId();

  function change(next: boolean) {
    autoDownloadPrefs().setTopic(autoTopicKey(topicId), next, next ? episodes?.map((e) => e.id) : undefined);
    if (next) runAutoDownloadNow();
  }

  return (
    <div className="auto-dl">
      <label className="auto-dl-row">
        <span className="auto-dl-text">
          <strong>Manter os novos episódios baixados</strong>
          {episodes && episodes.length > 0 && (
            <span className="muted small" aria-live="polite">
              {downloadedCount} de {episodes.length} baixados
            </span>
          )}
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={on}
          aria-describedby={descId}
          onChange={(e) => change(e.target.checked)}
        />
      </label>
      <p className="muted small" id={descId}>
        Baixa sozinho os episódios novos deste tema quando você abre o app no Wi-Fi. Só funciona com o app aberto: no
        iPhone, e em geral no celular, o app não baixa com a tela apagada ou fechado. Nada é apagado automaticamente.{' '}
        <Link to="/downloads" className="auto-dl-link">
          Ver o status
        </Link>
      </p>
    </div>
  );
}

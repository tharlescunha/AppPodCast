import { useSyncExternalStore } from 'react';
import { updateEpisode } from '../api';
import { UploadQueue, type QueueItem } from './queue';

/**
 * Fila única do painel. Vive no módulo (fora dos componentes), então trocar de página
 * não perde a fila nem interrompe o envio em andamento.
 */
export const uploadQueue = new UploadQueue({ fetch: (...args) => fetch(...args), updateEpisode });

const isActive = (items: QueueItem[]) =>
  items.some((i) => i.status === 'uploading' || i.status === 'waiting');

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (isActive(uploadQueue.getItems())) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

export function useUploadItems(): QueueItem[] {
  return useSyncExternalStore(uploadQueue.onChange, uploadQueue.getItems);
}

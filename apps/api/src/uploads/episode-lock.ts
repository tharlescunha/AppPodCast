const tails = new Map<string, Promise<void>>();

/**
 * Exclusão mútua por episódio dentro do processo (defesa em profundidade, além da trava de linha do
 * Postgres): a troca de áudio (da trava até apagar o backup) e a etapa final do worker de conversão
 * (rename da saída + atualização do banco) nunca andam juntas para o mesmo episódio.
 */
export async function withEpisodeLock<T>(episodeId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(episodeId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const tail = prev.then(() => gate);
  tails.set(episodeId, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(episodeId) === tail) tails.delete(episodeId);
  }
}

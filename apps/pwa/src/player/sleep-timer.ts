export interface SleepTimer {
  /** Programa o timer em minutos (15/30/45/60); troca qualquer timer anterior. Valor inválido é ignorado. */
  start(minutes: number): void;
  /** Pausa ao fim do episódio atual (o player consulta `consumeEndOfEpisode` no `ended`). */
  startAtEndOfEpisode(): void;
  cancel(): void;
  /** Tempo restante do timer de minutos (0 se inativo ou no modo "fim do episódio"). */
  remainingMs(): number;
  /** Há timer de minutos ou marca de fim de episódio ativa. */
  isActive(): boolean;
  isEndOfEpisode(): boolean;
  /** Lê e limpa a marca de fim de episódio (true = o player deve pausar em vez de avançar). */
  consumeEndOfEpisode(): boolean;
  /** Dispara agora se o prazo já passou (o player chama a cada `timeupdate`: timers podem ser estrangulados em segundo plano). */
  tick(): void;
}

export interface SleepTimerOptions {
  /** Relógio monotônico em ms (padrão `performance.now`): não é afetado por mudança de data/hora. */
  now?: () => number;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

export function createSleepTimer(
  setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
  onFire: () => void,
  opts: SleepTimerOptions = {},
): SleepTimer {
  const now = opts.now ?? (() => performance.now());
  const clearFn = opts.clearTimeoutFn ?? ((id) => clearTimeout(id));
  let handle: ReturnType<typeof setTimeout> | null = null;
  let deadline: number | null = null;
  let endOfEpisode = false;

  function clear(): void {
    if (handle !== null) clearFn(handle);
    handle = null;
    deadline = null;
    endOfEpisode = false;
  }

  function fire(): void {
    if (deadline === null) return;
    clear();
    onFire();
  }

  return {
    start(minutes) {
      if (!Number.isFinite(minutes) || minutes <= 0) return;
      clear();
      const ms = minutes * 60_000;
      deadline = now() + ms;
      handle = setTimeoutFn(fire, ms);
    },
    startAtEndOfEpisode() {
      clear();
      endOfEpisode = true;
    },
    cancel: clear,
    remainingMs() {
      return deadline === null ? 0 : Math.max(0, deadline - now());
    },
    isActive: () => deadline !== null || endOfEpisode,
    isEndOfEpisode: () => endOfEpisode,
    consumeEndOfEpisode() {
      const was = endOfEpisode;
      endOfEpisode = false;
      return was;
    },
    tick() {
      if (deadline !== null && now() >= deadline) fire();
    },
  };
}

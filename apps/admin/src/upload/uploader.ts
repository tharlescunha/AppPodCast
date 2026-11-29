import type { EpisodeDTO } from '@appodcast/shared';

/** Mesmo teto do servidor (MAX_UPLOAD_BYTES): 2 GiB. */
export const MAX_FILE_BYTES = 2 * 1024 ** 3;
export const ACCEPTED_EXTENSIONS = ['mp3', 'm4a', 'aac', 'ogg', 'wav', 'flac'] as const;
const PARALLEL_PARTS = 2;
const MAX_ATTEMPTS = 3;
/** Espera antes da 2ª e da 3ª tentativa de uma parte. */
const BACKOFF_MS = [500, 1500];
const COMPLETE_ATTEMPTS = 3;
const COMPLETE_BACKOFF_MS = [1000, 3000];

export class UploadError extends Error {
  /** `complete` pode ter dado certo no servidor: não reenviar sem o usuário decidir. */
  unconfirmed = false;
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

/** Sessão de upload no servidor; guardada para retomar sem recomeçar. */
export interface UploadSession {
  uploadId: string;
  partSize: number;
  /** `complete` foi tentado e a resposta se perdeu (resultado desconhecido). */
  completeAmbiguous?: boolean;
}

function unconfirmedError(replacing = false): UploadError {
  const e = new UploadError(
    replacing
      ? 'Não foi possível confirmar se o áudio foi trocado. Confira o episódio (duração e tamanho) antes de tentar de novo.'
      : 'Não foi possível confirmar a conclusão do envio. Confira a lista de episódios antes de reenviar.',
    404,
  );
  e.unconfirmed = true;
  return e;
}

export interface UploadDeps {
  fetch: typeof fetch;
  /** Espera entre tentativas; injetável nos testes. */
  sleep?: (ms: number) => Promise<void>;
}

export interface UploadHooks {
  onProgress(sent: number, total: number): void;
  signal?: AbortSignal;
  /** Só enviado se o usuário editou; o servidor deriva o mesmo do nome do arquivo. */
  title?: string;
  /** Continua um upload anterior (se ainda existir no servidor). */
  resume?: UploadSession;
  /** Chamado assim que a sessão existe (nova ou retomada). */
  onSession?(session: UploadSession): void;
  /** Troca o áudio de um episódio existente em vez de criar um novo (o `complete` leva estes campos). */
  replace?: { episodeId: string; resetProgress: boolean };
  /** Chamado logo antes de cada requisição final de `complete` (a partir daí o servidor pode concluir). */
  onCompleting?(): void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function abortError(): DOMException {
  return new DOMException('Envio cancelado.', 'AbortError');
}

export function isAbortError(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === 'AbortError';
}

/** Valida o arquivo antes de qualquer requisição. */
export function validateFile(file: { name: string; size: number }): void {
  if (file.size === 0) throw new UploadError('O arquivo está vazio.');
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new UploadError(`Formato não suportado. Use: ${ACCEPTED_EXTENSIONS.join(', ')}.`);
  }
  if (file.size > MAX_FILE_BYTES) throw new UploadError('O arquivo passa do limite de 2 GiB.');
}

async function errorFrom(res: Response, fallback: string): Promise<UploadError> {
  let message = '';
  try {
    const data = (await res.json()) as { message?: string };
    message = data.message ?? '';
  } catch {
    /* corpo vazio */
  }
  if (res.status === 401) message = 'Sessão expirada. Entre novamente.';
  return new UploadError(message || `${fallback} (erro ${res.status}).`, res.status);
}

/** Código `error` do corpo JSON da resposta (sem consumir o corpo), ou '' se não houver. */
async function errorCodeOf(res: Response): Promise<string> {
  try {
    const data = (await res.clone().json()) as { error?: unknown };
    return typeof data.error === 'string' ? data.error : '';
  } catch {
    return '';
  }
}

const retryable = (status: number) => status >= 500 || status === 408 || status === 429;

export async function uploadFile(file: File, deps: UploadDeps, hooks: UploadHooks): Promise<EpisodeDTO> {
  validateFile(file);
  const { signal } = hooks;
  const sleep = deps.sleep ?? defaultSleep;
  const total = file.size;
  if (signal?.aborted) throw abortError();

  // aborta as requisições em voo também quando uma parte falha de vez
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  signal?.addEventListener('abort', onOuterAbort);
  const send = async (url: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await deps.fetch(url, { credentials: 'same-origin', ...init, signal: inner.signal });
    } catch (e) {
      if (signal?.aborted) throw abortError();
      if (isAbortError(e)) throw e;
      throw new UploadError('Falha de conexão com o servidor.');
    }
  };
  let session: UploadSession | null = null;

  try {
    // 1. sessão: retoma a anterior ou cria uma nova; descobre as partes já recebidas
    let received = new Set<number>();
    if (hooks.resume) {
      const res = await send(`/api/uploads/${hooks.resume.uploadId}`);
      if (res.ok) {
        session = hooks.resume;
        received = new Set(((await res.json()) as { receivedParts: number[] }).receivedParts);
      } else if (res.status === 404 || res.status === 410) {
        if (hooks.resume.completeAmbiguous) throw unconfirmedError(!!hooks.replace);
      } else {
        throw await errorFrom(res, 'Não foi possível consultar o envio');
      }
    }
    if (!session) {
      const res = await send('/api/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, size: total }),
      });
      if (!res.ok) throw await errorFrom(res, 'Não foi possível iniciar o envio');
      const init = (await res.json()) as { uploadId: string; partSize: number };
      session = { uploadId: init.uploadId, partSize: init.partSize };
      const st = await send(`/api/uploads/${session.uploadId}`);
      if (!st.ok) throw await errorFrom(st, 'Não foi possível consultar o envio');
      received = new Set(((await st.json()) as { receivedParts: number[] }).receivedParts);
    }
    hooks.onSession?.(session);
    const { uploadId, partSize } = session;
    const partCount = Math.ceil(total / partSize);
    const partBytes = (n: number) => (n < partCount - 1 ? partSize : total - partSize * (partCount - 1));

    const pushParts = async (received: Set<number>): Promise<void> => {
      let sent = 0;
      for (const n of received) if (n >= 0 && n < partCount) sent += partBytes(n);
      hooks.onProgress(sent, total);

      // 2. partes que faltam, 2 em paralelo, até 3 tentativas cada
      const pending: number[] = [];
      for (let n = 0; n < partCount; n++) if (!received.has(n)) pending.push(n);

      const sendPart = async (n: number) => {
        const start = n * partSize;
        const body = file.slice(start, start + partBytes(n));
        for (let attempt = 1; ; attempt++) {
          if (inner.signal.aborted) throw abortError();
          let failure: UploadError;
          const res = await send(`/api/uploads/${uploadId}/parts/${n}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body,
          }).catch((e: unknown) => {
            if (isAbortError(e)) throw e;
            return e as UploadError; // falha de rede: retentável
          });
          if (res instanceof Response) {
            if (res.ok) {
              await res.body?.cancel().catch(() => undefined);
              sent += partBytes(n);
              hooks.onProgress(sent, total);
              return;
            }
            failure = await errorFrom(res, `Falha ao enviar a parte ${n + 1} de ${partCount}`);
            if (!retryable(res.status)) throw failure;
          } else failure = res;
          if (attempt >= MAX_ATTEMPTS) throw failure;
          await sleep(BACKOFF_MS[attempt - 1] ?? BACKOFF_MS.at(-1)!);
        }
      };

      let next = 0;
      const worker = async () => {
        try {
          while (next < pending.length) {
            if (inner.signal.aborted) throw abortError();
            await sendPart(pending[next++]!);
          }
        } catch (e) {
          inner.abort(); // não deixa as outras partes seguirem
          throw e;
        }
      };
      const results = await Promise.allSettled(
        Array.from({ length: Math.min(PARALLEL_PARTS, pending.length) }, worker),
      );
      const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) {
        // prefere o erro real ao AbortError causado pelo cancelamento interno
        const real = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected' && !isAbortError(r.reason),
        );
        throw signal?.aborted ? abortError() : (real ?? failed).reason;
      }
      if (signal?.aborted) throw abortError();

    };
    await pushParts(received);

    // 3. conclusão: resposta perdida (rede/502/503/504) é ambígua, pois o servidor pode ter
    // concluído; retenta e, se ainda assim não souber, marca a sessão para a retomada não duplicar
    let ambiguous = false;
    let reconciled = false;
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw abortError();
      let failure: UploadError;
      let res: Response | undefined;
      try {
        hooks.onCompleting?.();
        res = await send(`/api/uploads/${uploadId}/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            hooks.replace
              ? { replaceEpisodeId: hooks.replace.episodeId, resetProgress: hooks.replace.resetProgress }
              : hooks.title
                ? { title: hooks.title }
                : {},
          ),
        });
      } catch (e) {
        if (isAbortError(e)) throw e;
        failure = e as UploadError;
        ambiguous = true;
      }
      if (res) {
        if (res.ok) {
          hooks.onProgress(total, total);
          return (await res.json()) as EpisodeDTO;
        }
        const code = res.status === 404 || res.status === 409 ? await errorCodeOf(res) : '';
        if (res.status === 404 && ambiguous && code !== 'episode_not_found') {
          hooks.onSession?.({ uploadId, partSize, completeAmbiguous: true });
          throw unconfirmedError(!!hooks.replace);
        }
        if (res.status === 409 && !reconciled && code !== 'episode_busy') {
          // faltam partes no servidor: reenvia só o que falta e conclui de novo
          reconciled = true;
          const st = await send(`/api/uploads/${uploadId}`);
          if (!st.ok) throw await errorFrom(st, 'Não foi possível consultar o envio');
          await pushParts(new Set(((await st.json()) as { receivedParts: number[] }).receivedParts));
          attempt--;
          continue;
        }
        failure = await errorFrom(res, 'Não foi possível concluir o envio');
        if (res.status >= 500) ambiguous = true;
        if (code === 'episode_busy' || code === 'episode_not_found') {
          // o episódio não aceita a troca agora: o envio não serve mais, libera o espaço no servidor
          await deps
            .fetch(`/api/uploads/${uploadId}`, { method: 'DELETE', credentials: 'same-origin' })
            .then((r) => r.body?.cancel())
            .catch(() => undefined);
          throw failure;
        }
        if (![502, 503, 504].includes(res.status)) {
          if (ambiguous) hooks.onSession?.({ uploadId, partSize, completeAmbiguous: true });
          throw failure;
        }
      }
      if (attempt >= COMPLETE_ATTEMPTS) {
        hooks.onSession?.({ uploadId, partSize, completeAmbiguous: true });
        throw failure!;
      }
      await sleep(COMPLETE_BACKOFF_MS[attempt - 1] ?? COMPLETE_BACKOFF_MS.at(-1)!);
    }
  } catch (e) {
    if (signal?.aborted && session) {
      // melhor esforço: libera o espaço no servidor
      await deps
        .fetch(`/api/uploads/${session.uploadId}`, { method: 'DELETE', credentials: 'same-origin' })
        .then((r) => r.body?.cancel())
        .catch(() => undefined);
    }
    throw signal?.aborted && !isAbortError(e) ? abortError() : e;
  } finally {
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

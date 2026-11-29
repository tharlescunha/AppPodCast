import { ACCEPTED_EXTENSIONS, UploadError, validateFile } from './upload/uploader';

/** Atributo `accept` do seletor de arquivo (mesmas extensões da página Enviar). */
export const AUDIO_ACCEPT = ACCEPTED_EXTENSIONS.map((e) => `.${e}`).join(',');

/** O áudio só pode ser trocado com o episódio parado (a API devolve 409 nos demais estados). */
export function canReplaceAudio(state: string): boolean {
  return state === 'draft' || state === 'published' || state === 'error';
}

/** Mensagem de erro de validação do arquivo escolhido (mesma regra do envio), ou null se serve. */
export function fileProblem(file: { name: string; size: number }): string | null {
  try {
    validateFile(file);
    return null;
  } catch (e) {
    return e instanceof UploadError ? e.message : 'Arquivo inválido.';
  }
}

export interface ReplaceFailure {
  text: string;
  /** O servidor pode ter concluído a troca: recarregar o episódio e conferir antes de repetir. */
  unconfirmed: boolean;
}

/** Cancelamento (ou queda da página) com o `complete` já em voo: o servidor pode ter trocado o áudio. */
export function abortedWhileCompleting(): ReplaceFailure {
  return {
    text: 'O envio foi interrompido no último passo. Não dá para saber se o áudio foi trocado: confira o episódio (duração e tamanho) antes de tentar de novo.',
    unconfirmed: true,
  };
}

/** Texto em português para uma falha ao trocar o áudio. */
export function describeReplaceError(err: unknown): ReplaceFailure {
  if (!(err instanceof UploadError)) {
    return { text: 'Algo deu errado ao trocar o áudio. Tente de novo.', unconfirmed: false };
  }
  if (err.unconfirmed) return { text: err.message, unconfirmed: true };
  switch (err.status) {
    case 409:
      return {
        text: 'O episódio está em conversão ou em envio. Espere terminar e tente de novo.',
        unconfirmed: false,
      };
    case 404:
      return { text: 'O episódio não existe mais.', unconfirmed: false };
    case 415:
      return { text: `Formato não suportado. Use: ${ACCEPTED_EXTENSIONS.join(', ')}.`, unconfirmed: false };
    case 422:
      return {
        text: `O servidor recusou o arquivo: ${err.message} O episódio não foi alterado.`,
        unconfirmed: false,
      };
    default:
      return { text: err.message, unconfirmed: false };
  }
}

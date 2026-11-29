import { TTS_MAX_CHARS, estimateSpokenMinutes, scriptLength, type EpisodeDTO } from '@appodcast/shared';
import { ApiError } from './api';

export const ENABLE_COMMAND = 'docker compose --profile tts up -d --build';
const fmt = (n: number) => n.toLocaleString('pt-BR');

export interface CounterInfo {
  count: number;
  over: boolean;
  /** "1.234 / 60.000" */
  text: string;
}

/** Contador do texto (normalizado como no servidor: quebras de linha e pontas). */
export function counterInfo(raw: string): CounterInfo {
  const count = scriptLength(raw);
  return { count, over: count > TTS_MAX_CHARS, text: `${fmt(count)} / ${fmt(TTS_MAX_CHARS)}` };
}

/** "~5 min (estimativa)": a duração real depende da voz e do texto. */
export function estimateLabel(chars: number): string {
  const min = estimateSpokenMinutes(chars);
  if (min === 0) return '—';
  if (min < 60) return `~${min} min (estimativa)`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `~${h} h${m ? ` ${m} min` : ''} (estimativa)`;
}

export interface FormErrors {
  title?: string;
  text?: string;
  voice?: string;
  /** Erro geral do formulário (serviço indisponível, falha de rede). */
  form?: string;
}

export function validateForm(v: { title: string; text: string; voice: string; available: boolean }): FormErrors {
  const errors: FormErrors = {};
  const title = v.title.trim();
  if (!title) errors.title = 'Informe o título.';
  else if ([...title].length > 200) errors.title = 'O título pode ter no máximo 200 caracteres.';
  const c = counterInfo(v.text);
  if (c.count === 0) errors.text = 'Cole ou escreva o texto.';
  else if (c.over) errors.text = `O texto passa do limite de ${fmt(TTS_MAX_CHARS)} caracteres.`;
  if (!v.voice) errors.voice = 'Escolha a voz.';
  if (!v.available) errors.form = 'O serviço de voz não está no ar.';
  return errors;
}

export function progressPercent(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((100 * done) / total)));
}

export interface Phase {
  kind: 'voice' | 'convert' | 'done' | 'error';
  /** null = indeterminado */
  percent: number | null;
  text: string;
}

/** Em que ponto está um episódio criado do texto: voz (por blocos), conversão, pronto ou erro. */
export function describePhase(ep: Pick<EpisodeDTO, 'state' | 'errorMessage'> & { ttsProgress?: EpisodeDTO['ttsProgress'] }): Phase {
  if (ep.state === 'error') {
    return { kind: 'error', percent: null, text: ep.errorMessage ?? 'Falha ao gerar o áudio.' };
  }
  if (ep.state === 'draft' || ep.state === 'published') {
    return { kind: 'done', percent: 100, text: 'Pronto! O episódio está como rascunho.' };
  }
  if (ep.ttsProgress) {
    const { done, total } = ep.ttsProgress;
    return {
      kind: 'voice',
      percent: progressPercent(done, total),
      text: done === 0 ? 'Na fila para gerar a voz…' : `Gerando a voz: ${done} de ${total} blocos`,
    };
  }
  return { kind: 'convert', percent: null, text: 'Convertendo o áudio…' };
}

/** Erros do POST /api/tts em mensagens para a tela. */
export function generateError(err: unknown): FormErrors {
  if (err instanceof ApiError) {
    if (err.status === 503) {
      return {
        form: `O serviço de voz não está no ar. Para habilitar, rode no servidor: ${ENABLE_COMMAND}`,
      };
    }
    if (err.status === 422) {
      const fe = err.fieldErrors();
      const out: FormErrors = {};
      if (fe.title) out.title = fe.title;
      if (fe.text) out.text = fe.text;
      if (fe.voice) out.voice = fe.voice;
      if (fe.topicId) out.form = `Tema: ${fe.topicId}`;
      if (Object.keys(out).length) return out;
    }
  }
  return { form: 'Não foi possível gerar o episódio. Tente de novo.' };
}

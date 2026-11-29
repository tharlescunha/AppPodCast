import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import {
  ENABLE_COMMAND,
  counterInfo,
  describePhase,
  estimateLabel,
  generateError,
  progressPercent,
  validateForm,
} from './tts';

describe('contador de caracteres', () => {
  it('formata x / 60 000 em pt-BR e conta o texto normalizado', () => {
    expect(counterInfo('')).toMatchObject({ count: 0, over: false, text: '0 / 60.000' });
    expect(counterInfo('  ab\r\ncd  ').count).toBe(5);
    expect(counterInfo('a'.repeat(1234)).text).toBe('1.234 / 60.000');
    expect(counterInfo('🎧'.repeat(10)).count).toBe(10);
  });
  it('avisa ao passar do limite', () => {
    expect(counterInfo('a'.repeat(60000)).over).toBe(false);
    const over = counterInfo('a'.repeat(60001));
    expect(over.over).toBe(true);
    expect(over.text).toBe('60.001 / 60.000');
  });
});

describe('estimativa de duração', () => {
  it('~900 caracteres por minuto, rotulada como estimativa', () => {
    expect(estimateLabel(0)).toBe('—');
    expect(estimateLabel(900)).toBe('~1 min (estimativa)');
    expect(estimateLabel(4500)).toBe('~5 min (estimativa)');
    expect(estimateLabel(60000)).toBe('~1 h 7 min (estimativa)');
    expect(estimateLabel(54000)).toBe('~1 h (estimativa)');
  });
});

describe('validação do formulário', () => {
  const ok = { title: 'Aula 1', text: 'Olá mundo.', voice: 'v', available: true };
  it('válido', () => {
    expect(validateForm(ok)).toEqual({});
  });
  it('título e texto obrigatórios (só espaços não vale)', () => {
    expect(validateForm({ ...ok, title: '   ' }).title).toBe('Informe o título.');
    expect(validateForm({ ...ok, text: ' \n ' }).text).toBe('Cole ou escreva o texto.');
  });
  it('título passa de 200 caracteres (pontos de código)', () => {
    expect(validateForm({ ...ok, title: 'a'.repeat(201) }).title).toMatch(/200/);
    expect(validateForm({ ...ok, title: '🎧'.repeat(200) }).title).toBeUndefined();
  });
  it('texto acima do limite', () => {
    expect(validateForm({ ...ok, text: 'a'.repeat(60001) }).text).toMatch(/60\.000/);
  });
  it('sem voz ou serviço indisponível', () => {
    expect(validateForm({ ...ok, voice: '' }).voice).toBe('Escolha a voz.');
    expect(validateForm({ ...ok, available: false }).form).toMatch(/serviço de voz/i);
  });
});

describe('progresso e fases', () => {
  it('percentual limitado entre 0 e 100', () => {
    expect(progressPercent(0, 0)).toBe(0);
    expect(progressPercent(1, 4)).toBe(25);
    expect(progressPercent(5, 4)).toBe(100);
    expect(progressPercent(-1, 4)).toBe(0);
  });

  const base = { state: 'processing', errorMessage: null } as const;
  it('gerando a voz', () => {
    expect(describePhase({ ...base, ttsProgress: { done: 2, total: 5 } })).toEqual({
      kind: 'voice',
      percent: 40,
      text: 'Gerando a voz: 2 de 5 blocos',
    });
    expect(describePhase({ ...base, ttsProgress: { done: 0, total: 5 } }).text).toBe('Na fila para gerar a voz…');
  });
  it('convertendo depois da voz', () => {
    expect(describePhase({ ...base })).toEqual({ kind: 'convert', percent: null, text: 'Convertendo o áudio…' });
  });
  it('pronto, publicado e erro', () => {
    expect(describePhase({ state: 'draft', errorMessage: null })).toMatchObject({ kind: 'done' });
    expect(describePhase({ state: 'published', errorMessage: null })).toMatchObject({ kind: 'done' });
    expect(describePhase({ state: 'error', errorMessage: 'Falhou.' })).toEqual({
      kind: 'error',
      percent: null,
      text: 'Falhou.',
    });
    expect(describePhase({ state: 'error', errorMessage: null }).text).toMatch(/falha/i);
  });
});

describe('erros ao gerar', () => {
  it('503: orienta a habilitar o serviço', () => {
    const e = new ApiError(503, 'tts_indisponivel', 'x');
    expect(generateError(e).form).toContain(ENABLE_COMMAND);
  });
  it('422: mensagens por campo', () => {
    const e = new ApiError(422, 'validation_error', 'x', {
      fieldErrors: { text: ['O texto passa do limite de 60.000 caracteres.'], title: ['Obrigatório'] },
    });
    expect(generateError(e)).toEqual({
      title: 'Obrigatório',
      text: 'O texto passa do limite de 60.000 caracteres.',
    });
  });
  it('rede ou outro erro: mensagem genérica', () => {
    expect(generateError(new TypeError('Failed to fetch')).form).toMatch(/tente de novo/i);
    expect(generateError(new ApiError(500, 'internal', 'x')).form).toMatch(/tente de novo/i);
  });
});

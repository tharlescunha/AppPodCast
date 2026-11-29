import { describe, expect, it } from 'vitest';
import {
  TTS_MAX_CHARS,
  estimateSpokenMinutes,
  normalizeScriptText,
  scriptLength,
  ttsRequestSchema,
} from './tts.js';

describe('texto para áudio (compartilhado)', () => {
  it('normaliza quebras de linha e as pontas', () => {
    expect(normalizeScriptText('  a\r\nb\rc  ')).toBe('a\nb\nc');
  });

  it('conta pontos de código, não unidades UTF-16', () => {
    expect(scriptLength('🎧'.repeat(10))).toBe(10);
    expect(scriptLength('  ab \r\n')).toBe(2);
  });

  it('estimativa de duração: ~900 caracteres por minuto, mínimo 1, 0 para vazio', () => {
    expect(estimateSpokenMinutes(0)).toBe(0);
    expect(estimateSpokenMinutes(1)).toBe(1);
    expect(estimateSpokenMinutes(900)).toBe(1);
    expect(estimateSpokenMinutes(901)).toBe(2);
    expect(estimateSpokenMinutes(TTS_MAX_CHARS)).toBe(67);
  });

  it('schema aceita o mínimo e normaliza o texto', () => {
    const r = ttsRequestSchema.safeParse({ title: 'T', text: '  Olá\r\nmundo  ' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.text).toBe('Olá\nmundo');
  });

  it('schema recusa título vazio/longo/NUL e campos extras', () => {
    expect(ttsRequestSchema.safeParse({ title: '', text: 'a' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ title: 'a'.repeat(201), text: 'a' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ title: '🎧'.repeat(200), text: 'a' }).success).toBe(true);
    expect(ttsRequestSchema.safeParse({ title: 'a\u0000', text: 'a' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ title: 'a', text: 'a', extra: 1 }).success).toBe(false);
  });

  it('schema recusa texto vazio, só espaços, NUL e acima do limite (após normalizar)', () => {
    expect(ttsRequestSchema.safeParse({ title: 'a', text: '' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ title: 'a', text: ' \r\n ' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ title: 'a', text: 'a\u0000b' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ title: 'a', text: 'a'.repeat(TTS_MAX_CHARS) }).success).toBe(true);
    expect(ttsRequestSchema.safeParse({ title: 'a', text: 'a'.repeat(TTS_MAX_CHARS + 1) }).success).toBe(false);
    // CRLF vira LF: 30 000 linhas de 1 caractere + CRLF cabem; o limite é sobre o texto normalizado
    const crlf = Array.from({ length: 30000 }, () => 'a').join('\r\n');
    expect(crlf.length).toBeGreaterThan(TTS_MAX_CHARS);
    expect(ttsRequestSchema.safeParse({ title: 'a', text: crlf }).success).toBe(true);
    // emoji conta 1
    expect(ttsRequestSchema.safeParse({ title: 'a', text: '🎧'.repeat(TTS_MAX_CHARS) }).success).toBe(true);
  });

  it('schema valida topicId (uuid ou null) e voice', () => {
    const ok = { title: 'a', text: 'b' };
    expect(ttsRequestSchema.safeParse({ ...ok, topicId: 'nao-uuid' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ ...ok, topicId: null }).success).toBe(true);
    expect(ttsRequestSchema.safeParse({ ...ok, topicId: '3f1f4b52-8f2d-4d79-9d49-6c0d9a7f2a11' }).success).toBe(true);
    expect(ttsRequestSchema.safeParse({ ...ok, voice: '' }).success).toBe(false);
    expect(ttsRequestSchema.safeParse({ ...ok, voice: 'pt_BR-faber-medium' }).success).toBe(true);
  });
});

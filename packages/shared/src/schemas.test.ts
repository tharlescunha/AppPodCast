import { describe, it, expect } from 'vitest';
import {
  episodeUpdateSchema,
  topicInputSchema,
  progressInputSchema,
  uploadInitSchema,
  uploadCompleteSchema,
  PART_SIZE,
} from './index.js';

describe('schemas', () => {
  it('episodeUpdateSchema rejeita título com 201 caracteres', () => {
    expect(episodeUpdateSchema.safeParse({ title: 'a'.repeat(201) }).success).toBe(false);
  });
  it('episodeUpdateSchema aceita título com emoji de 200 caracteres', () => {
    const title = '🎙️'.repeat(1) + 'a'.repeat(198);
    expect([...title].length).toBeLessThanOrEqual(200);
    expect(episodeUpdateSchema.safeParse({ title }).success).toBe(true);
    expect(episodeUpdateSchema.safeParse({ title: '🎧'.repeat(200) }).success).toBe(true);
  });
  it('progressInputSchema rejeita positionSeconds negativo', () => {
    expect(progressInputSchema.safeParse({ positionSeconds: -1, clientUpdatedAt: 1 }).success).toBe(false);
  });
  it('uploadInitSchema rejeita size 0 e acima de 2 GiB', () => {
    expect(uploadInitSchema.safeParse({ filename: 'a.mp3', size: 0 }).success).toBe(false);
    expect(uploadInitSchema.safeParse({ filename: 'a.mp3', size: 2147483649 }).success).toBe(false);
    expect(uploadInitSchema.safeParse({ filename: 'a.mp3', size: 2147483648 }).success).toBe(true);
  });
  it('rejeita NUL (\u0000) em título, descrição, notas, tema e filename', () => {
    const bad = 'a\u0000b';
    expect(episodeUpdateSchema.safeParse({ title: bad }).success).toBe(false);
    expect(episodeUpdateSchema.safeParse({ description: bad }).success).toBe(false);
    expect(episodeUpdateSchema.safeParse({ notes: bad }).success).toBe(false);
    expect(topicInputSchema.safeParse({ name: bad }).success).toBe(false);
    expect(topicInputSchema.safeParse({ name: 'ok', description: bad }).success).toBe(false);
    expect(uploadInitSchema.safeParse({ filename: bad, size: 1 }).success).toBe(false);
    expect(episodeUpdateSchema.safeParse({ title: 'ok', description: 'ok', notes: 'ok' }).success).toBe(true);
  });
  it('uploadCompleteSchema valida título, replaceEpisodeId e resetProgress', () => {
    const id = '3f2b8c1e-9d4a-4b6e-8f1a-2c7d5e9b0a11';
    expect(uploadCompleteSchema.safeParse({}).success).toBe(true);
    expect(uploadCompleteSchema.safeParse({ title: 'Ok' }).success).toBe(true);
    expect(uploadCompleteSchema.safeParse({ title: '   ' }).success).toBe(false);
    expect(uploadCompleteSchema.safeParse({ title: 'a\u0000b' }).success).toBe(false);
    expect(uploadCompleteSchema.safeParse({ title: 'a'.repeat(201) }).success).toBe(false);
    expect(uploadCompleteSchema.safeParse({ replaceEpisodeId: id, resetProgress: true }).success).toBe(true);
    expect(uploadCompleteSchema.safeParse({ replaceEpisodeId: 'nao-uuid' }).success).toBe(false);
    expect(uploadCompleteSchema.safeParse({ resetProgress: 'sim' }).success).toBe(false);
    expect(uploadCompleteSchema.parse({ replaceEpisodeId: id }).resetProgress).toBeUndefined();
  });
  it('episodeUpdateSchema aceita favorite sozinho e só booleano', () => {
    expect(episodeUpdateSchema.safeParse({ favorite: true }).success).toBe(true);
    expect(episodeUpdateSchema.safeParse({ favorite: false }).success).toBe(true);
    expect(episodeUpdateSchema.safeParse({ favorite: 'true' }).success).toBe(false);
    expect(episodeUpdateSchema.safeParse({ favorite: null }).success).toBe(false);
  });
  it('episodeUpdateSchema é estrito: chaves desconhecidas são recusadas', () => {
    expect(episodeUpdateSchema.safeParse({ favorite: true, extra: 1 }).success).toBe(false);
    expect(episodeUpdateSchema.safeParse({ title: 'ok', bogus: true }).success).toBe(false);
    expect(episodeUpdateSchema.safeParse({}).success).toBe(true);
  });
  it('PART_SIZE é 20 MiB', () => {
    expect(PART_SIZE).toBe(20971520);
  });
});

import { describe, it, expect } from 'vitest';
import {
  episodeUpdateSchema,
  progressInputSchema,
  uploadInitSchema,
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
  it('PART_SIZE é 20 MiB', () => {
    expect(PART_SIZE).toBe(20971520);
  });
});

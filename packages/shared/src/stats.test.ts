import { describe, expect, it } from 'vitest';
import { addDays, diffDays, isValidDay, listeningBatchSchema } from './stats.js';

const id = '3f2a9c1e-5b7d-4c8e-9a10-0123456789ab';

describe('dias', () => {
  it('isValidDay rejeita formatos e datas inexistentes', () => {
    expect(isValidDay('2026-02-28')).toBe(true);
    expect(isValidDay('2028-02-29')).toBe(true);
    expect(isValidDay('2026-02-29')).toBe(false);
    expect(isValidDay('2026-13-01')).toBe(false);
    expect(isValidDay('2026-1-1')).toBe(false);
    expect(isValidDay('hoje')).toBe(false);
  });
  it('addDays e diffDays atravessam mês e ano', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(diffDays('2027-01-01', '2026-12-31')).toBe(1);
    expect(diffDays('2026-11-01', '2026-11-29')).toBe(-28);
  });
});

describe('listeningBatchSchema', () => {
  const ok = { batchId: id, entries: [{ day: '2026-11-29', topicId: null, seconds: 30 }] };
  it('aceita lote válido', () => {
    expect(listeningBatchSchema.safeParse(ok).success).toBe(true);
  });
  it.each([
    ['batchId ruim', { ...ok, batchId: 'x' }],
    ['sem entradas', { ...ok, entries: [] }],
    ['101 entradas', { ...ok, entries: Array.from({ length: 101 }, () => ok.entries[0]) }],
    ['segundos 0', { ...ok, entries: [{ ...ok.entries[0], seconds: 0 }] }],
    ['segundos fracionário', { ...ok, entries: [{ ...ok.entries[0], seconds: 1.5 }] }],
    ['segundos 86401', { ...ok, entries: [{ ...ok.entries[0], seconds: 86_401 }] }],
    ['dia inválido', { ...ok, entries: [{ ...ok.entries[0], day: '2026-02-30' }] }],
    ['topicId ausente', { ...ok, entries: [{ day: '2026-11-29', seconds: 3 }] }],
    ['campo extra', { ...ok, extra: 1 }],
  ])('rejeita %s', (_n, body) => {
    expect(listeningBatchSchema.safeParse(body).success).toBe(false);
  });
  it('aceita 100 entradas e 86400 s', () => {
    const entries = Array.from({ length: 100 }, () => ({ day: '2026-11-29', topicId: id, seconds: 86_400 }));
    expect(listeningBatchSchema.safeParse({ batchId: id, entries }).success).toBe(true);
  });
});

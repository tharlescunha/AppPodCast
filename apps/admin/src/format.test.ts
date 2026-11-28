import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, formatHours } from './format';

describe('format', () => {
  it('bytes legíveis', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5,0 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3,0 GB');
  });
  it('duração', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
  it('horas de conteúdo', () => {
    expect(formatHours(5400)).toBe('1,5 h');
    expect(formatHours(0)).toBe('0 h');
  });
});

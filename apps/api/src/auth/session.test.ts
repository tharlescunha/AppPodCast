import { describe, expect, it } from 'vitest';
import { SESSION_MAX_AGE_SECONDS, SESSION_RENEW_BELOW_MS, shouldRenewSession } from './session.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

describe('shouldRenewSession', () => {
  it('renova com menos de 30 dias restantes', () => {
    expect(shouldRenewSession(new Date(NOW + 29 * DAY), NOW)).toBe(true);
    expect(shouldRenewSession(new Date(NOW + 1000), NOW)).toBe(true);
  });

  it('não renova com 30 dias ou mais restantes (nada de gravar a cada requisição)', () => {
    expect(shouldRenewSession(new Date(NOW + 30 * DAY), NOW)).toBe(false);
    expect(shouldRenewSession(new Date(NOW + 89 * DAY), NOW)).toBe(false);
  });

  it('depois de renovar (90 dias) só volta a renovar ~60 dias depois: no máximo 1 gravação por 60 dias', () => {
    const renewed = new Date(NOW + SESSION_MAX_AGE_SECONDS * 1000);
    expect(shouldRenewSession(renewed, NOW)).toBe(false);
    expect(shouldRenewSession(renewed, NOW + 59 * DAY)).toBe(false);
    expect(shouldRenewSession(renewed, NOW + 61 * DAY)).toBe(true);
    expect(SESSION_RENEW_BELOW_MS).toBe(30 * DAY);
  });
});

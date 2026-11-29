import { describe, expect, it } from 'vitest';
import { isShellNavigation } from './swRoutes';

describe('isShellNavigation', () => {
  it('rotas do PWA usam o shell', () => {
    for (const p of ['/', '/login', '/biblioteca', '/tema/abc', '/episodio/1', '/ajustes', '/downloads']) {
      expect(isShellNavigation(p)).toBe(true);
    }
  });
  it('API, admin, gateway-health e feed RSS nunca', () => {
    for (const p of [
      '/api/home',
      '/api/',
      '/admin',
      '/admin/',
      '/admin/episodes/1',
      '/gateway-health',
      '/feed',
      '/feed/',
      '/feed/abc123/feed.xml',
      '/feed/abc123/tema/x.xml',
      '/feed/abc123/audio/x.mp3',
    ]) {
      expect(isShellNavigation(p)).toBe(false);
    }
  });
  it('prefixos parecidos continuam sendo do PWA', () => {
    for (const p of ['/administrador', '/apiary', '/gateway-health-x', '/feedback', '/feeds']) {
      expect(isShellNavigation(p)).toBe(true);
    }
  });
});

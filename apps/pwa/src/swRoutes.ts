/**
 * Caminhos do mesmo domínio que NÃO são o PWA (o gateway serve outros apps na mesma origem).
 * O fallback de navegação do service worker nunca pode responder por eles.
 */
export const NAV_DENYLIST: RegExp[] = [
  /^\/api(\/|$)/,
  /^\/admin(\/|$)/,
  /^\/gateway-health$/,
  // feed RSS privado: abrir a URL do feed numa aba mostra o XML (ou o 404 da API), nunca o shell do PWA
  /^\/feed(\/|$)/,
];

export function isShellNavigation(pathname: string): boolean {
  return !NAV_DENYLIST.some((re) => re.test(pathname));
}

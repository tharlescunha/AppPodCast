/** Contador em memória de tentativas FALHAS por chave (IP), em janela deslizante. */
export class FailureLimiter {
  private readonly hits = new Map<string, number[]>();

  /**
   * `now` e `maxKeys` existem para teste. Com mais de `maxKeys` chaves (muitos IPs de origem) o
   * mapa é varrido (expirados saem) e, se ainda passar do teto, as chaves mais antigas são
   * despejadas: a memória nunca cresce sem limite.
   */
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys: number = 10_000,
  ) {}

  /** Número de chaves rastreadas (testes). */
  get size(): number {
    return this.hits.size;
  }

  private sweep(): void {
    if (this.hits.size <= this.maxKeys) return;
    const cutoff = this.now() - this.windowMs;
    for (const [k, list] of this.hits) {
      const kept = list.filter((t) => t > cutoff);
      if (kept.length === 0) this.hits.delete(k);
      else if (kept.length !== list.length) this.hits.set(k, kept);
    }
    // teto rígido: o Map preserva a ordem de inserção, então o primeiro é o mais antigo
    for (const k of this.hits.keys()) {
      if (this.hits.size <= this.maxKeys) break;
      this.hits.delete(k);
    }
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length > 0) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  /**
   * Reserva uma tentativa de forma síncrona (antes de qualquer await). Retorna null se
   * o limite já foi atingido; senão um ticket para liberar se o login der certo.
   */
  reserve(key: string): number | null {
    const list = this.recent(key);
    if (list.length >= this.max) return null;
    let ticket = this.now();
    while (list.includes(ticket)) ticket += 0.001;
    list.push(ticket);
    this.hits.set(key, list);
    this.sweep();
    return ticket;
  }

  /** Devolve a tentativa reservada (login bem-sucedido não consome o orçamento). */
  release(key: string, ticket: number): void {
    const list = this.hits.get(key);
    if (!list) return;
    const i = list.indexOf(ticket);
    if (i >= 0) list.splice(i, 1);
    if (list.length === 0) this.hits.delete(key);
  }

  /** Esta chave já esgotou o orçamento na janela? (Não consome nada.) */
  isLimited(key: string): boolean {
    return this.recent(key).length >= this.max;
  }

  /** Registra uma falha (padrão "só falhas": quem acerta nunca chama isto). */
  recordFailure(key: string): void {
    const list = this.recent(key);
    list.push(this.now());
    this.hits.set(key, list);
    this.sweep();
  }
}

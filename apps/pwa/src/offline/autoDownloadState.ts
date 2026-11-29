import { useSyncExternalStore } from 'react';
import { NO_TOPIC_SLUG } from '../noTopic';

/** Por que a rotina de downloads automáticos parou ou pulou (a tela Downloads mostra o texto). */
export type SkipReason =
  | 'cellular'
  | 'sem-wifi-detectado'
  | 'limite'
  | 'sem-espaco'
  | 'desligado'
  | 'offline'
  | 'erro-lista'
  | 'sessao'
  | 'erro';

type KV = Pick<Storage, 'getItem' | 'setItem'>;
/** Função (e não o objeto) porque só ler `localStorage` já lança em alguns navegadores (modo privado, dados bloqueados). */
type StorageGetter = () => KV | undefined;

const defaultStorage: StorageGetter = () => (typeof localStorage === 'undefined' ? undefined : localStorage);

function readJson(get: StorageGetter, key: string): unknown {
  try {
    const raw = get()?.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(get: StorageGetter, key: string, value: unknown): void {
  try {
    get()?.setItem(key, JSON.stringify(value));
  } catch {
    /* sem armazenamento: vale só nesta sessão */
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Chave da preferência de um tema: a rota "sem-tema" usa a chave especial `none` (a mesma da API). */
export function autoTopicKey(routeId: string): string {
  return routeId === NO_TOPIC_SLUG ? 'none' : routeId;
}

export const DEFAULT_LIMIT_GB = 2;
/** Opções do limite em Ajustes (null = sem limite). */
export const LIMIT_CHOICES_GB: ReadonlyArray<number | null> = [1, 2, 5, 10, 20, null];
/** Máximo de episódios "dispensados" lembrados (os mais antigos saem primeiro). */
export const MAX_DISMISSED = 2000;

const PREFS_KEY = 'appodcast.autoDownload';
const STATUS_KEY = 'appodcast.autoDownloadStatus';

export interface AutoPrefsSnapshot {
  /** temas marcados (chave do tema, ou `none`) */
  topics: Readonly<Record<string, true>>;
  /** limite de espaço em GB; null = sem limite */
  limitGB: number | null;
  /** episódios que o ouvinte removeu (ou cancelou) à mão: o automático não os baixa de novo */
  dismissed: readonly string[];
}

function parsePrefs(v: unknown): AutoPrefsSnapshot {
  const out: { topics: Record<string, true>; limitGB: number | null; dismissed: string[] } = {
    topics: {},
    limitGB: DEFAULT_LIMIT_GB,
    dismissed: [],
  };
  if (!isObj(v)) return out;
  if (isObj(v.topics)) {
    for (const [k, on] of Object.entries(v.topics)) if (on === true) out.topics[k] = true;
  }
  if (v.limitGB === null) out.limitGB = null;
  else if (typeof v.limitGB === 'number' && LIMIT_CHOICES_GB.includes(v.limitGB)) out.limitGB = v.limitGB;
  if (Array.isArray(v.dismissed)) {
    out.dismissed = v.dismissed.filter((x): x is string => typeof x === 'string').slice(-MAX_DISMISSED);
  }
  return out;
}

/**
 * Preferências do download automático, guardadas no aparelho (localStorage, com try/catch e cópia em
 * memória: se o armazenamento falha, vale pela sessão). Snapshot imutável para o useSyncExternalStore.
 */
export class AutoDownloadPrefs {
  private snap: AutoPrefsSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: StorageGetter = defaultStorage) {
    this.snap = parsePrefs(readJson(storage, PREFS_KEY));
  }

  getSnapshot = (): AutoPrefsSnapshot => this.snap;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private commit(next: AutoPrefsSnapshot): void {
    this.snap = next;
    writeJson(this.storage, PREFS_KEY, next);
    this.listeners.forEach((l) => l());
  }

  isEnabled(key: string): boolean {
    return this.snap.topics[key] === true;
  }

  /** Temas marcados, na ordem em que foram marcados. */
  enabledTopics(): string[] {
    return Object.keys(this.snap.topics);
  }

  /** `clearDismissed`: ao ligar o tema de novo, o que o ouvinte tinha removido volta a valer (decisão nova). */
  setTopic(key: string, on: boolean, clearDismissed: readonly string[] = []): void {
    const had = this.isEnabled(key);
    const drop = on ? new Set(clearDismissed) : new Set<string>();
    const kept = drop.size ? this.snap.dismissed.filter((id) => !drop.has(id)) : this.snap.dismissed;
    const dismissed = kept.length === this.snap.dismissed.length ? this.snap.dismissed : kept;
    if (had === on && dismissed === this.snap.dismissed) return;
    const topics = { ...this.snap.topics };
    if (on) topics[key] = true;
    else delete topics[key];
    this.commit({ ...this.snap, topics, dismissed });
  }

  setLimitGB(gb: number | null): void {
    if (gb !== null && !LIMIT_CHOICES_GB.includes(gb)) return;
    if (gb === this.snap.limitGB) return;
    this.commit({ ...this.snap, limitGB: gb });
  }

  limitBytes(): number | null {
    return this.snap.limitGB === null ? null : this.snap.limitGB * 1024 ** 3;
  }

  isDismissed(id: string): boolean {
    return this.snap.dismissed.includes(id);
  }

  dismiss(id: string): void {
    if (this.isDismissed(id)) return;
    this.commit({ ...this.snap, dismissed: [...this.snap.dismissed, id].slice(-MAX_DISMISSED) });
  }

  undismiss(ids: readonly string[]): void {
    const drop = new Set(ids);
    const dismissed = this.snap.dismissed.filter((id) => !drop.has(id));
    if (dismissed.length === this.snap.dismissed.length) return;
    this.commit({ ...this.snap, dismissed });
  }
}

// ------------------------------------------------------------------ status da última execução

export interface AutoStatusSnapshot {
  /** rodando agora */
  running: boolean;
  /** o episódio sendo baixado agora pela rotina */
  current: { id: string; title: string } | null;
  /** quando terminou a última execução (hora de parede, só para exibir) */
  lastRunAt: number | null;
  /** por que parou/pulou na última execução (null = terminou normalmente) */
  reason: SkipReason | null;
  downloaded: number;
  failed: number;
  /** episódios que a rotina desistiu de baixar nesta sessão (falharam seguido) */
  parked: number;
}

const REASONS: readonly string[] = [
  'cellular',
  'sem-wifi-detectado',
  'limite',
  'sem-espaco',
  'desligado',
  'offline',
  'erro-lista',
  'sessao',
  'erro',
];

export class AutoDownloadStatusStore {
  private snap: AutoStatusSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: StorageGetter = defaultStorage) {
    const v = readJson(storage, STATUS_KEY);
    const base: AutoStatusSnapshot = { running: false, current: null, lastRunAt: null, reason: null, downloaded: 0, failed: 0, parked: 0 };
    if (isObj(v)) {
      if (typeof v.lastRunAt === 'number') base.lastRunAt = v.lastRunAt;
      if (typeof v.reason === 'string' && REASONS.includes(v.reason)) base.reason = v.reason as SkipReason;
      if (typeof v.downloaded === 'number') base.downloaded = v.downloaded;
      if (typeof v.failed === 'number') base.failed = v.failed;
      if (typeof v.parked === 'number') base.parked = v.parked;
    }
    this.snap = base;
  }

  getSnapshot = (): AutoStatusSnapshot => this.snap;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private set(patch: Partial<AutoStatusSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((l) => l());
  }

  setRunning(running: boolean): void {
    if (this.snap.running === running) return;
    this.set(running ? { running } : { running, current: null });
  }

  setCurrent(current: { id: string; title: string } | null): void {
    this.set({ current });
  }

  record(r: { at: number; reason: SkipReason | null; downloaded: number; failed: number; parked?: number }): void {
    const parked = r.parked ?? 0;
    this.set({ lastRunAt: r.at, reason: r.reason, downloaded: r.downloaded, failed: r.failed, parked, current: null });
    writeJson(this.storage, STATUS_KEY, {
      lastRunAt: r.at,
      reason: r.reason,
      downloaded: r.downloaded,
      failed: r.failed,
      parked,
    });
  }
}

// ------------------------------------------------------------------ instâncias do app e hooks

let prefsInstance: AutoDownloadPrefs | null = null;
let statusInstance: AutoDownloadStatusStore | null = null;

export function autoDownloadPrefs(): AutoDownloadPrefs {
  return (prefsInstance ??= new AutoDownloadPrefs());
}
export function autoDownloadStatus(): AutoDownloadStatusStore {
  return (statusInstance ??= new AutoDownloadStatusStore());
}

export function useAutoDownloadPrefs(): AutoPrefsSnapshot {
  const p = autoDownloadPrefs();
  return useSyncExternalStore(p.subscribe, p.getSnapshot, p.getSnapshot);
}

/** O tema (chave da API ou rota) está marcado para manter os novos episódios baixados? */
export function useAutoDownload(topicId: string): boolean {
  return useAutoDownloadPrefs().topics[autoTopicKey(topicId)] === true;
}

export function useAutoDownloadStatus(): AutoStatusSnapshot {
  const s = autoDownloadStatus();
  return useSyncExternalStore(s.subscribe, s.getSnapshot, s.getSnapshot);
}

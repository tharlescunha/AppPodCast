import type { ProgressDTO } from '@appodcast/shared';
import type { ProgressApi } from './progress-sync';

export const FAKE_DURATION = 1000;

/**
 * Servidor falso que espelha as regras reais de apps/api/src/progress (rules.ts + routes.ts):
 * escrita só vale se `clientUpdatedAt` (limitado a "agora") for ESTRITAMENTE maior que o gravado;
 * `completed` é pegajoso; reset/complete usam max(agora, gravado).
 */
export function createFakeServer(baseNow: () => number) {
  // cada chamada de rede leva 1 ms (como na vida real): a hora do servidor nunca fica parada
  let ticks = 0;
  const serverNow = () => baseNow() + ticks;
  const rows = new Map<string, ProgressDTO>();
  const log: string[] = [];
  const puts: { id: string; positionSeconds: number; clientUpdatedAt: number }[] = [];
  const completes: string[] = [];
  const resets: string[] = [];
  const control = {
    offline: false,
    getAllCalls: 0,
    gateHits: 0,
    gate: null as (() => Promise<void>) | null,
    failWith: null as unknown,
  };

  const guard = async () => {
    ticks++;
    if (control.offline) throw new TypeError('Failed to fetch');
    if (control.failWith) throw control.failWith;
    if (control.gate) {
      control.gateHits++;
      await control.gate();
    }
  };
  const clone = (r: ProgressDTO): ProgressDTO => ({ ...r });
  const iso = () => new Date(serverNow()).toISOString();

  const api: ProgressApi = {
    async putProgress(id, body) {
      await guard();
      log.push(`put:${id}`);
      puts.push({ id, ...body });
      const stored = rows.get(id) ?? null;
      const ts = Math.min(body.clientUpdatedAt, serverNow());
      if (stored && ts <= stored.clientUpdatedAt) return clone(stored);
      const row: ProgressDTO = {
        episodeId: id,
        positionSeconds: Math.min(Math.max(0, body.positionSeconds), FAKE_DURATION),
        completed: stored?.completed ?? false,
        playCount: stored?.playCount ?? 0,
        clientUpdatedAt: ts,
        lastPlayedAt: iso(),
      };
      rows.set(id, row);
      return clone(row);
    },
    async getAllProgress() {
      await guard();
      control.getAllCalls++;
      return [...rows.values()].map(clone);
    },
    async complete(id) {
      await guard();
      log.push(`complete:${id}`);
      completes.push(id);
      const stored = rows.get(id) ?? null;
      const row: ProgressDTO = {
        episodeId: id,
        positionSeconds: FAKE_DURATION,
        completed: true,
        playCount: (stored?.playCount ?? 0) + (stored?.completed ? 0 : 1),
        clientUpdatedAt: Math.max(serverNow(), stored?.clientUpdatedAt ?? 0),
        lastPlayedAt: iso(),
      };
      rows.set(id, row);
      return clone(row);
    },
    async reset(id) {
      await guard();
      log.push(`reset:${id}`);
      resets.push(id);
      const stored = rows.get(id) ?? null;
      const row: ProgressDTO = {
        episodeId: id,
        positionSeconds: 0,
        completed: false,
        playCount: stored?.playCount ?? 0,
        clientUpdatedAt: Math.max(serverNow(), stored?.clientUpdatedAt ?? 0),
        lastPlayedAt: iso(),
      };
      rows.set(id, row);
      return clone(row);
    },
  };

  const seed = (r: Partial<ProgressDTO> & { episodeId: string; clientUpdatedAt: number }) => {
    const row: ProgressDTO = {
      positionSeconds: 0,
      completed: false,
      playCount: 0,
      lastPlayedAt: iso(),
      ...r,
    };
    rows.set(row.episodeId, row);
    return row;
  };

  return { api, now: serverNow, rows, log, puts, completes, resets, control, seed };
}

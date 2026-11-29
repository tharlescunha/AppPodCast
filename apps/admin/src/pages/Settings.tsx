import type { FeedSettingsDTO } from '@appodcast/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getFeedSettings, regenerateFeed, setFeedEnabled } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { baseUrlHint, buildFeedRows, copyText, FEED_WARNING, type FeedRow } from '../feed';

function FeedUrlRow({ row, onCopied }: { row: FeedRow; onCopied: (msg: string) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const [manual, setManual] = useState(false);

  async function copy() {
    const r = await copyText(row.url);
    if (r === 'ok') {
      setManual(false);
      onCopied(`Endereço copiado: ${row.label}`);
    } else {
      // sem permissão para copiar: seleciona o texto para o Ctrl+C manual
      setManual(true);
      inputRef.current?.focus();
      inputRef.current?.select();
      onCopied('Não foi possível copiar automaticamente. O endereço foi selecionado: use Ctrl+C.');
    }
  }

  return (
    <li className="feed-row">
      <div className="field">
        <span id={labelId} className="clamp-2">{row.label}</span>
        <div className="feed-url">
          <input
            ref={inputRef}
            readOnly
            aria-labelledby={labelId}
            value={row.url}
            onFocus={(e) => e.currentTarget.select()}
            spellCheck={false}
            autoComplete="off"
          />
          <button type="button" className="btn btn-sm" onClick={() => void copy()} aria-label={`Copiar endereço: ${row.label}`}>
            Copiar
          </button>
        </div>
      </div>
      {manual && <p className="muted small">Selecione o endereço acima e copie com Ctrl+C.</p>}
    </li>
  );
}

export function Settings() {
  const [settings, setSettings] = useState<FeedSettingsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    try {
      setSettings(await getFeedSettings());
      setError(null);
    } catch {
      setError('Não foi possível carregar os ajustes.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function toggle() {
    if (!settings || saving) return;
    setSaving(true);
    setError(null);
    try {
      const next = await setFeedEnabled(!settings.enabled);
      setSettings(next);
      setStatus(next.enabled ? 'Feed RSS ligado.' : 'Feed RSS desligado.');
    } catch {
      setError('Não foi possível alterar o feed RSS.');
    } finally {
      setSaving(false);
    }
  }

  async function regenerate() {
    setSaving(true);
    setError(null);
    try {
      setSettings(await regenerateFeed());
      setStatus('Novo endereço gerado. O anterior deixou de funcionar.');
      setConfirmRegen(false);
    } catch {
      setError('Não foi possível gerar um novo endereço.');
      setConfirmRegen(false);
    } finally {
      setSaving(false);
    }
  }

  const rows = settings ? buildFeedRows(settings) : [];
  const hint = settings ? baseUrlHint(settings) : null;

  return (
    <>
      <h1 className="page-title">Ajustes</h1>

      <section className="card form" aria-labelledby="feed-title">
        <div className="feed-head">
          <div className="min0 grow">
            <h2 id="feed-title" className="section-title feed-title">Feed RSS privado</h2>
            <p className="muted" id="feed-desc">
              Ouça os episódios publicados em outros aplicativos de podcast (Pocket Casts, AntennaPod, Apple Podcasts…)
              assinando um endereço secreto. Fica desligado até você ligar.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={settings?.enabled ?? false}
            aria-labelledby="feed-title"
            aria-describedby="feed-desc"
            disabled={!settings || saving}
            onClick={() => void toggle()}
          />
        </div>

        {error && <p className="form-error" role="alert">{error}</p>}
        <p className="sr-only" role="status" aria-live="polite">{status}</p>

        {settings === null && !error && <p className="muted">Carregando…</p>}

        {settings && !settings.enabled && (
          <p className="muted">Feed desligado: nenhum endereço funciona e nada é exposto fora do painel.</p>
        )}

        {settings?.enabled && (
          <>
            <p className="notice-warn" role="note">
              <strong>Atenção.</strong> {FEED_WARNING}
            </p>
            <ul className="feed-list">
              {rows.map((r) => (
                <FeedUrlRow key={r.key} row={r} onCopied={setStatus} />
              ))}
            </ul>
            {rows.length === 1 && (
              <p className="muted small">Crie temas para ter também um endereço por tema (ideal para cursos).</p>
            )}
            <div className="feed-foot">
              <button type="button" className="btn btn-danger-ghost" disabled={saving} onClick={() => setConfirmRegen(true)}>
                Gerar novo endereço
              </button>
              <p className="muted small">Revoga o endereço atual na hora: apps já configurados deixam de receber episódios.</p>
            </div>
          </>
        )}

        {hint && (
          <p className={hint.tone === 'ok' ? 'form-ok' : 'muted small'} id="feed-base">
            {hint.text}
          </p>
        )}
      </section>

      {confirmRegen && (
        <ConfirmDialog
          title="Gerar novo endereço?"
          confirmLabel="Gerar novo endereço"
          busy={saving}
          busyLabel="Gerando…"
          onConfirm={() => void regenerate()}
          onCancel={() => setConfirmRegen(false)}
        >
          <p>
            O endereço atual <strong>para de funcionar imediatamente</strong>. Os aplicativos que já usam o feed
            precisarão ser configurados de novo com o endereço novo.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

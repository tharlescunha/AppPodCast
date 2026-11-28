import type { TopicDTO } from '@appodcast/shared';
import { useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ApiError, createTopic } from '../api';
import { sortTopics } from '../topics';

const NEW = '__new__';
const PICK = '__pick__';

interface Props {
  /** Id do tema escolhido; null = "Sem tema"; undefined (só com `placeholder`) = nada escolhido. */
  value: string | null | undefined;
  onChange: (topicId: string | null) => void;
  /** Se informado, a 1ª opção (desabilitada) é este texto e `value` pode ser undefined. */
  placeholder?: string;
  /** Avisa quando a criação inline de tema abre/fecha (o pai pode travar ações enquanto isso). */
  onCreatingChange?: (creating: boolean) => void;
  topics: TopicDTO[];
  /** Chamado com o tema recém-criado (o pai o acrescenta à lista); em seguida onChange o seleciona. */
  onTopicCreated: (topic: TopicDTO) => void;
  label: string;
  /** Esconde o rótulo visualmente (continua lido por leitores de tela). */
  hideLabel?: boolean;
  loading?: boolean;
  loadError?: boolean;
  onRetry?: () => void;
  disabled?: boolean;
}

function creationError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return 'Já existe um tema com esse nome.';
    if (err.status === 422) {
      const msg = err.fieldErrors().name;
      return msg ?? 'Nome inválido.';
    }
  }
  return 'Não foi possível criar o tema. Tente de novo.';
}

export function TopicSelect({
  value,
  onChange,
  topics,
  onTopicCreated,
  label,
  hideLabel,
  placeholder,
  onCreatingChange,
  loading,
  loadError,
  onRetry,
  disabled,
}: Props) {
  const uid = useId();
  const selectId = `${uid}-select`;
  const nameId = `${uid}-name`;
  const errId = `${uid}-err`;
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  const sorted = useMemo(() => sortTopics(topics), [topics]);
  const setCreatingState = (v: boolean) => {
    setCreating(v);
    onCreatingChange?.(v);
  };

  function cancel() {
    setCreatingState(false);
    setName('');
    setError(null);
    select.current?.focus();
  }

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Informe o nome do tema.');
      return;
    }
    if (topics.some((t) => t.name.localeCompare(trimmed, 'pt-BR', { sensitivity: 'base' }) === 0)) {
      setError('Já existe um tema com esse nome.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const topic = await createTopic({ name: trimmed });
      onTopicCreated(topic);
      onChange(topic.id);
      setCreatingState(false);
      setName('');
      select.current?.focus();
    } catch (err) {
      setError(creationError(err));
    } finally {
      setBusy(false);
    }
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  }

  return (
    <div className="topic-select">
      <label className={hideLabel ? 'sr-only' : 'topic-select-label'} htmlFor={selectId}>
        {label}
      </label>
      <select
        id={selectId}
        ref={select}
        value={creating ? NEW : value === undefined ? PICK : (value ?? '')}
        disabled={disabled || loading}
        onChange={(e) => {
          if (e.target.value === NEW) {
            setCreatingState(true);
            setError(null);
          } else {
            setCreatingState(false);
            onChange(e.target.value || null);
          }
        }}
      >
        {placeholder !== undefined && (
          <option value={PICK} disabled>
            {placeholder}
          </option>
        )}
        <option value="">{loading ? 'Carregando temas…' : 'Sem tema'}</option>
        {sorted.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
        {!loadError && <option value={NEW}>+ Novo tema…</option>}
      </select>
      {loadError && (
        <p className="form-error" role="alert">
          Não foi possível carregar os temas.{' '}
          {onRetry && (
            <button type="button" className="link-btn" onClick={onRetry}>
              Tentar de novo
            </button>
          )}
        </p>
      )}
      {creating && (
        <div className="topic-select-new">
          <div className="row">
            <input
              id={nameId}
              aria-label="Nome do novo tema"
              placeholder="Nome do novo tema"
              value={name}
              maxLength={100}
              autoFocus
              disabled={busy}
              aria-invalid={!!error}
              aria-describedby={error ? errId : undefined}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={onKey}
            />
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>
              {busy ? 'Criando…' : 'Criar'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={cancel}>
              Cancelar
            </button>
          </div>
          {error && (
            <p id={errId} className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { IconAlert } from './Icons';

export interface ConfirmField {
  label: string;
  value: ReactNode;
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  fields: ConfirmField[];
  confirmText?: string;
  cancelText?: string;
  busy?: boolean;
  error?: string | null;
  modes?: { id: string; title: string; hint: string }[];
  mode?: string;
  onModeChange?: (mode: string) => void;
  extra?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Two-step confirmation used for every destructive action (stopping a GPU task
 * or a system process). Escape and backdrop clicks cancel.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  fields,
  confirmText = '确认停止',
  cancelText = '取消',
  busy = false,
  error = null,
  modes,
  mode,
  onModeChange,
  extra,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (open) setArmed(false);
  }, [open, title]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div className="modal-icon">
            <IconAlert size={18} />
          </div>
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
        </div>

        <div className="modal-body">
          <dl className="kv">
            {fields.map((f) => (
              <div key={f.label} style={{ display: 'contents' }}>
                <dt>{f.label}</dt>
                <dd>{f.value ?? '—'}</dd>
              </div>
            ))}
          </dl>

          {modes && modes.length > 0 && (
            <div className="radio-row">
              {modes.map((m) => (
                <label key={m.id} className={`radio-card ${mode === m.id ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name="kill-mode"
                    checked={mode === m.id}
                    disabled={busy}
                    onChange={() => onModeChange?.(m.id)}
                  />
                  <span>
                    <b>{m.title}</b>
                    <span>{m.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          )}

          {extra}

          {error && <div className="alert crit">{error}</div>}

          {!armed && (
            <div className="alert warn">
              此操作不可撤销。请再次点击下方「{confirmText}」以执行。
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onCancel} disabled={busy}>
            {cancelText}
          </button>
          <button
            className="btn danger"
            disabled={busy}
            onClick={() => {
              if (!armed) {
                setArmed(true);
                return;
              }
              onConfirm();
            }}
          >
            {busy ? '执行中…' : armed ? `再次确认 · ${confirmText}` : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

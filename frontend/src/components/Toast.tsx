import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

type Tone = 'ok' | 'err' | 'info';

interface ToastItem {
  id: number;
  title: string;
  message?: string;
  tone: Tone;
}

type PushToast = (toast: { title: string; message?: string; tone?: Tone }) => void;

const ToastContext = createContext<PushToast>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const push = useCallback<PushToast>(({ title, message, tone = 'info' }) => {
    seq.current += 1;
    const id = seq.current;
    setItems((prev) => [...prev.slice(-4), { id, title, message, tone }]);
    window.setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), tone === 'err' ? 7000 : 4200);
  }, []);

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            <span className={`dot ${t.tone === 'ok' ? 'ok' : t.tone === 'err' ? 'crit' : ''}`} style={{ marginTop: 5 }} />
            <div>
              <b>{t.title}</b>
              {t.message && <p>{t.message}</p>}
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): PushToast {
  return useContext(ToastContext);
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconRefresh } from '../components/Icons';
import { Chip, Empty, Panel } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import type { ConfigEntry } from '../lib/types';

export default function ConfigPage({ onSaved }: { onSaved?: () => void }) {
  const toast = useToast();
  const [groups, setGroups] = useState<{ group: string; items: ConfigEntry[] }[]>([]);
  const [system, setSystem] = useState<{
    note: string; items: { key: string; label: string; value: string }[];
  } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [data, deployment] = await Promise.all([api.config(), api.configSystem()]);
      setGroups(data.groups);
      setSystem(deployment);
      setValues(Object.fromEntries(data.entries.map((entry) => [entry.key, entry.value])));
    } catch (err) {
      toast({ tone: 'err', title: '加载配置失败', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const entries = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const original = useMemo(
    () => Object.fromEntries(entries.map((entry) => [entry.key, entry.value])),
    [entries],
  );

  const save = async (entry: ConfigEntry) => {
    const raw = values[entry.key];
    const value = entry.type === 'bool' ? raw === 'true' : raw;
    setSavingKey(entry.key);
    try {
      const result = await api.updateConfig(entry.key, value);
      setValues((prev) => ({ ...prev, [entry.key]: result.value }));
      toast({ tone: 'ok', title: `已保存：${entry.label}`, message: `新值 ${result.value}` });
      await load();
      onSaved?.();
    } catch (err) {
      toast({ tone: 'err', title: `保存 ${entry.label} 失败`, message: (err as Error).message });
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>配置管理</h1>
          <p>所有运行时参数均可在界面调整，保存后立即生效（历史采样点数会同步裁剪）。</p>
        </div>
        <div className="flex1" />
        <button className="btn" onClick={load}><IconRefresh /> 重新加载</button>
      </div>

      {loading ? (
        <Empty>正在加载配置…</Empty>
      ) : (
        groups.map((group) => (
          <Panel key={group.group} title={group.group} subtitle={`${group.items.length} 项`}>
            <div className="config-list">
              {group.items.map((entry) => {
                const current = values[entry.key] ?? entry.value;
                const dirty = current !== original[entry.key];
                return (
                  <div key={entry.key} className="config-row">
                    <div className="config-head">
                      <div>
                        <b>{entry.label}</b>
                        <code>{entry.key}</code>
                        {entry.env && <code className="env">{entry.env}</code>}
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        {dirty && <Chip tone="warn">未保存</Chip>}
                        {entry.updatedBy && <span className="cell-sub">由 {entry.updatedBy} 修改</span>}
                      </div>
                    </div>
                    <div className="config-body">
                      <div className="config-control">
                        {entry.type === 'bool' ? (
                          <label className="check switch-row">
                            <input
                              type="checkbox"
                              checked={current === 'true'}
                              onChange={(e) => setValues((prev) => ({
                                ...prev, [entry.key]: e.target.checked ? 'true' : 'false',
                              }))}
                            />
                            {current === 'true' ? '已启用' : '已关闭'}
                          </label>
                        ) : entry.type === 'string' ? (
                          <textarea
                            className="text"
                            rows={4}
                            value={current}
                            onChange={(e) => setValues((prev) => ({ ...prev, [entry.key]: e.target.value }))}
                          />
                        ) : (
                          <input
                            className="text"
                            type="number"
                            min={entry.min ?? undefined}
                            max={entry.max ?? undefined}
                            step={entry.type === 'float' ? 0.1 : 1}
                            value={current}
                            onChange={(e) => setValues((prev) => ({ ...prev, [entry.key]: e.target.value }))}
                          />
                        )}
                        <button className="btn sm primary" disabled={!dirty || savingKey === entry.key}
                          onClick={() => save(entry)}>
                          {savingKey === entry.key ? '保存中…' : '保存'}
                        </button>
                      </div>
                      <div className="config-desc">
                        {entry.description}
                        <div className="cell-sub">
                          默认 {entry.default}
                          {entry.min !== null && ` · 范围 ${entry.min} ~ ${entry.max ?? '∞'}`}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Panel>
        ))
      )}

      {system && (
        <Panel title="部署级参数" subtitle={system.note}>
          <div className="deploy-grid">
            {system.items.map((item) => (
              <div key={item.key} className="deploy-item">
                <div className="deploy-head">
                  <b>{item.label}</b>
                  <code>{item.key}</code>
                </div>
                <div className="mono muted">{item.value}</div>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
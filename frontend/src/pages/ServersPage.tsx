import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconPlus, IconRefresh, IconServer } from '../components/Icons';
import { Select } from '../components/Select';
import { Chip, Empty, Panel } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import type { ServerInfo, ServerTestResult } from '../lib/types';

type Transport = 'ssh' | 'local';

interface ServerForm {
  id: number | null;
  name: string;
  hostname: string;
  transport: Transport;
  ip: string;
  port: number;
  username: string;
  password: string;
  enabled: boolean;
  test: boolean;
}

const EMPTY_FORM: ServerForm = {
  id: null,
  name: '',
  hostname: '',
  transport: 'ssh',
  ip: '',
  port: 22,
  username: 'root',
  password: '',
  enabled: true,
  test: true,
};

const STATUS_LABEL: Record<string, { text: string; tone: 'ok' | 'warn' | 'crit' | '' }> = {
  online: { text: '在线', tone: 'ok' },
  error: { text: '连接异常', tone: 'crit' },
  offline: { text: '离线', tone: 'warn' },
  unknown: { text: '未检测', tone: '' },
};

function timeText(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export default function ServersPage({
  onChange, onOpen,
}: { onChange?: () => void; onOpen?: (id: number) => void }) {
  const toast = useToast();
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [localSupported, setLocalSupported] = useState(true);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<ServerForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<number | null>(null);
  const [removing, setRemoving] = useState<ServerInfo | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.servers();
      setServers(data.servers);
      setLocalSupported(data.localSupported ?? true);
    } catch (err) {
      toast({ tone: 'err', title: '加载服务器列表失败', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const openCreate = () => {
    setForm({ ...EMPTY_FORM });
    setFormError(null);
  };

  const openEdit = (server: ServerInfo) => {
    setForm({
      id: server.id,
      name: server.name,
      hostname: server.hostname,
      transport: server.transport ?? 'ssh',
      ip: server.ip,
      port: server.port,
      username: server.username,
      password: '',
      enabled: server.enabled,
      test: false,
    });
    setFormError(null);
  };

  const reportTest = (name: string, result: ServerTestResult | null) => {
    if (!result) return;
    if (result.ok) {
      toast({
        tone: 'ok',
        title: `${name} 连接成功`,
        message: `GPU ${result.gpuCount ?? 0} 张 · ${result.pythonVersion ?? result.python ?? ''}`.trim(),
      });
      if (result.uid !== 0 && result.sudoNonInteractive === false) {
        toast({
          tone: 'info',
          title: '该账号权限受限',
          message: `SSH 账号非 root 且 sudo 需要密码：只能终止该账号自己的进程。改用 root 或配置 NOPASSWD sudo 可解除限制。`,
        });
      }
    } else {
      toast({ tone: 'err', title: `${name} 连接失败`, message: result.error ?? '未知错误' });
    }
  };

  const save = async () => {
    if (!form) return;
    const isLocal = form.transport === 'local';
    if (!form.name.trim()) {
      setFormError('服务器名称不能为空');
      return;
    }
    if (!isLocal) {
      if (!form.ip.trim() || !form.username.trim()) {
        setFormError('服务器名称、IP 与 SSH 用户名不能为空');
        return;
      }
      if (form.id === null && !form.password) {
        setFormError('请填写 SSH 登录密码');
        return;
      }
    }
    setBusy(true);
    setFormError(null);
    try {
      if (form.id === null) {
        const created = await api.createServer({
          name: form.name.trim(),
          hostname: form.hostname.trim(),
          transport: form.transport,
          ip: isLocal ? undefined : form.ip.trim(),
          port: isLocal ? undefined : Number(form.port) || 22,
          username: isLocal ? undefined : form.username.trim(),
          password: isLocal ? undefined : form.password,
          enabled: form.enabled,
          test: form.test,
        });
        reportTest(created.server.name, created.test);
        toast({ tone: 'ok', title: `已添加服务器 ${created.server.name}` });
      } else {
        await api.updateServer(form.id, {
          name: form.name.trim(),
          hostname: form.hostname.trim(),
          transport: form.transport,
          ip: isLocal ? undefined : form.ip.trim(),
          port: isLocal ? undefined : Number(form.port) || 22,
          username: isLocal ? undefined : form.username.trim(),
          password: isLocal ? undefined : (form.password || undefined),
          enabled: form.enabled,
        });
        toast({ tone: 'ok', title: `已保存服务器 ${form.name.trim()}` });
      }
      setForm(null);
      await load();
      onChange?.();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const test = async (server: ServerInfo) => {
    setTesting(server.id);
    try {
      reportTest(server.name, await api.testServer(server.id));
      await load();
      onChange?.();
    } catch (err) {
      toast({ tone: 'err', title: `${server.name} 连接失败`, message: (err as Error).message });
    } finally {
      setTesting(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setDialogError(null);
    try {
      await api.deleteServer(removing.id);
      toast({ tone: 'ok', title: `已删除服务器 ${removing.name}` });
      setRemoving(null);
      await load();
      onChange?.();
    } catch (err) {
      setDialogError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>服务器管理</h1>
          <p>通过 SSH 接入多台服务器，或直接纳管本机；系统会自动采集指标并管理每台机器上的 GPU 分配。</p>
        </div>
        <div className="flex1" />
        <button className="btn" onClick={load}><IconRefresh /> 刷新</button>
        <button className="btn primary" onClick={openCreate}><IconPlus /> 添加服务器</button>
      </div>

      <Panel title="服务器列表" subtitle={loading ? '加载中…' : `共 ${servers.length} 台服务器`} flush>
        {!loading && servers.length === 0 ? (
          <Empty>尚未添加服务器，点击右上角「添加服务器」开始接入。</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 620 }}>
            <table className="data">
              <thead>
                <tr>
                  <th className="num">ID</th>
                  <th>名称</th>
                  <th>主机名</th>
                  <th>地址</th>
                  <th>SSH 账号</th>
                  <th>状态</th>
                  <th className="num">GPU</th>
                  <th>最近连接</th>
                  <th style={{ width: 220 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {servers.map((server) => {
                  const status = STATUS_LABEL[server.status] ?? STATUS_LABEL.unknown;
                  return (
                    <tr key={server.id}>
                      <td className="num muted">{server.id}</td>
                      <td>
                        {server.name}
                        {server.isLocal && <span className="tag">本机</span>}
                        {!server.enabled && <span className="tag">已停用</span>}
                      </td>
                      <td className="mono">{server.hostname || '—'}</td>
                      <td className="mono">
                        {server.isLocal ? '本机（免 SSH）' : `${server.ip}:${server.port}`}
                      </td>
                      <td className="mono">
                        {server.isLocal ? '—' : server.username}
                        {!server.isLocal && server.username !== 'root' && (
                          <span className="tag" title="非 root 账号：终止其它用户的进程需要免密 sudo">非 root</span>
                        )}
                      </td>
                      <td>
                        <Chip tone={status.tone} title={server.error ?? undefined}>{status.text}</Chip>
                      </td>
                      <td className="num">{server.gpuCount}</td>
                      <td className="mono muted">{timeText(server.lastSeenAt)}</td>
                      <td>
                        <div className="row" style={{ gap: 6 }}>
                          <button className="btn sm primary" onClick={() => onOpen?.(server.id)}>
                            查看
                          </button>
                          <button className="btn sm" disabled={testing === server.id}
                            onClick={() => test(server)}>
                            {testing === server.id
                              ? '检测中…'
                              : server.isLocal ? '检测本机' : '测试连接'}
                          </button>
                          <button className="btn sm" onClick={() => openEdit(server)}>编辑</button>
                          <button className="btn sm danger" onClick={() => {
                            setRemoving(server);
                            setDialogError(null);
                          }}>删除</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="接入说明">
        <ul className="mygpu-notice">
          <li>系统通过 SSH 以配置的账号登录服务器，并在 <code>/tmp/ssm-agent.py</code> 上传只依赖 python3 标准库的采集脚本。</li>
          <li>同一台正在运行本服务的机器可以选择「本机接入」：不经过 SSH，直接用同一套采集脚本在本机执行，指标、进程、GPU 与终端都无需额外配置 sshd。</li>
          <li>建议使用 root 账号或具备免密 sudo 权限的账号，这样才能读取全部进程并能终止任务。</li>
          <li>目标服务器需要安装 python3；GPU 指标依赖 nvidia-smi，未安装时 GPU 相关功能会自动降级。</li>
          <li>SSH 密码使用服务端密钥加密存储，接口只返回是否已设置密码，不会回显明文。</li>
          <li>添加或修改服务器后，顶栏的服务器选择器会自动同步，可切换查看不同机器的看板、GPU 与终端。</li>
        </ul>
      </Panel>

      {form && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && setForm(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="服务器信息">
            <div className="modal-head">
              <div className="modal-icon"><IconServer size={18} /></div>
              <div>
                <h2>{form.id === null ? '添加服务器' : `编辑服务器 · ${form.name}`}</h2>
                <p>{form.transport === 'local'
                  ? '直接纳管运行本服务的机器，指标 / 进程 / GPU / 终端均在本机执行'
                  : '填写 SSH 连接信息，系统会用它采集指标并管理 GPU'}</p>
              </div>
            </div>
            <div className="modal-body">
              <div className="form-grid">
                <label className="field">
                  <span>服务器名称</span>
                  <input className="text" value={form.name} placeholder="例如 gpu-node-1"
                    onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </label>
                <label className="field">
                  <span>连接方式</span>
                  <Select
                    value={form.transport}
                    ariaLabel="连接方式"
                    options={[
                      { value: 'ssh', label: 'SSH 接入', hint: '远程服务器，填写 IP 与账号' },
                      {
                        value: 'local',
                        label: '本机接入',
                        hint: localSupported ? '直接纳管本服务所在机器，无需 SSH' : '仅 Linux 部署环境可用',
                        disabled: !localSupported,
                      },
                    ]}
                    onChange={(value) => setForm({
                      ...form,
                      transport: value === 'local' ? 'local' : 'ssh',
                    })}
                  />
                </label>
              </div>

              {form.transport === 'local' ? (
                <div className="alert info">
                  将直接把运行本服务的机器纳入管理：指标、进程、GPU、终端都在本机直接执行，
                  不需要 SSH 账号或密码。本机接入只能添加一台，且需要 Linux 环境（采集依赖 /proc）。
                </div>
              ) : (
                <>
                  <div className="form-grid">
                    <label className="field">
                      <span>主机名（可选）</span>
                      <input className="text" value={form.hostname} placeholder="留空则自动获取"
                        onChange={(e) => setForm({ ...form, hostname: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>IP / 域名</span>
                      <input className="text mono" value={form.ip} placeholder="192.168.1.10"
                        onChange={(e) => setForm({ ...form, ip: e.target.value })} />
                    </label>
                  </div>
                  <div className="form-grid">
                    <label className="field">
                      <span>SSH 端口</span>
                      <input className="text" type="number" min={1} max={65535} value={form.port}
                        onChange={(e) => setForm({ ...form, port: Number(e.target.value) })} />
                    </label>
                    <label className="field">
                      <span>SSH 用户名</span>
                      <input className="text mono" value={form.username} placeholder="root"
                        onChange={(e) => setForm({ ...form, username: e.target.value })} />
                    </label>
                  </div>
                  <div className="form-grid">
                    <label className="field">
                      <span>SSH 密码{form.id === null ? '' : '（留空不修改）'}</span>
                      <input className="text" type="password" value={form.password}
                        autoComplete="new-password"
                        placeholder={form.id === null ? '登录密码' : '留空则保持原密码'}
                        onChange={(e) => setForm({ ...form, password: e.target.value })} />
                    </label>
                  </div>
                </>
              )}

              <div className="form-grid">
                <label className="field">
                  <span>启用状态</span>
                  <label className="check switch-row">
                    <input type="checkbox" checked={form.enabled}
                      onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
                    {form.enabled ? '启用（参与采集）' : '停用（暂停采集）'}
                  </label>
                </label>
                {form.id === null && (
                  <label className="field">
                    <span>连接测试</span>
                    <label className="check switch-row">
                      <input type="checkbox" checked={form.test}
                        onChange={(e) => setForm({ ...form, test: e.target.checked })} />
                      {form.transport === 'local' ? '创建后立即检测本机环境' : '创建后立即测试 SSH 连接'}
                    </label>
                  </label>
                )}
              </div>
              {formError && <div className="alert crit">{formError}</div>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setForm(null)} disabled={busy}>取消</button>
              <button className="btn primary" onClick={save} disabled={busy}>
                {busy ? '保存中…' : form.id === null ? '添加服务器' : '保存修改'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!removing}
        title="删除服务器"
        description="删除后该服务器的监控数据与 GPU 申请记录将一并移除，且无法恢复。"
        fields={removing ? [
          { label: '名称', value: removing.name },
          {
            label: '地址',
            value: removing.isLocal ? '本机（免 SSH）' : `${removing.ip}:${removing.port}`,
          },
          { label: 'SSH 账号', value: removing.isLocal ? '—' : removing.username },
        ] : []}
        confirmText="确认删除"
        busy={busy}
        error={dialogError}
        onCancel={() => !busy && setRemoving(null)}
        onConfirm={remove}
      />
    </div>
  );
}
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconKey, IconPlus, IconRefresh, IconSearch, IconUser } from '../components/Icons';
import { PasswordInput } from '../components/PasswordInput';
import { Select } from '../components/Select';
import { Chip, Empty, Panel } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { generatePassword, passwordProblem } from '../lib/password';
import type { AuthStatus, ManagedUser, RoleInfo } from '../lib/types';

interface FormState {
  id: number | null;
  account: string;
  name: string;
  email: string;
  roleId: number | '';
  password: string;
  active: boolean;
}

const EMPTY: FormState = {
  id: null, account: '', name: '', email: '', roleId: '', password: '', active: true,
};

export default function UsersPage({ auth }: { auth: AuthStatus }) {
  const toast = useToast();
  const minLength = auth.passwordMinLength || 8;
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');

  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [removing, setRemoving] = useState<ManagedUser | null>(null);
  const [resetting, setResetting] = useState<ManagedUser | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);
  const [resetGenerated, setResetGenerated] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [userData, roleData] = await Promise.all([api.users(), api.roles()]);
      setUsers(userData.users);
      setRoles(roleData.roles);
    } catch (err) {
      toast({ tone: 'err', title: '加载用户失败', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      [u.account, u.name, u.email ?? '', u.role.name].some((v) => v.toLowerCase().includes(q)));
  }, [users, query]);

  const openCreate = () => {
    setForm({ ...EMPTY, roleId: roles.find((r) => r.code === 'user')?.id ?? roles[0]?.id ?? '' });
    setFormError(null);
    setGeneratedPassword(null);
  };

  const openEdit = (user: ManagedUser) => {
    setForm({
      id: user.id,
      account: user.account,
      name: user.name,
      email: user.email ?? '',
      roleId: user.role.id,
      password: '',
      active: user.active,
    });
    setFormError(null);
    setGeneratedPassword(null);
  };

  const save = async () => {
    if (!form) return;
    setFormError(null);
    if (!form.account.trim() || !form.name.trim()) {
      setFormError('账号和用户名不能为空');
      return;
    }
    if (form.roleId === '') {
      setFormError('请选择角色');
      return;
    }
    if (form.id === null) {
      const problem = passwordProblem(form.password, minLength);
      if (problem) {
        setFormError(`初始密码不符合要求：${problem}`);
        return;
      }
    }
    setBusy(true);
    try {
      if (form.id === null) {
        await api.createUser({
          account: form.account.trim(),
          name: form.name.trim(),
          email: form.email.trim() || null,
          password: form.password,
          roleId: Number(form.roleId),
        });
        toast({ tone: 'ok', title: '用户已创建', message: form.account });
      } else {
        await api.updateUser(form.id, {
          account: form.account.trim(),
          name: form.name.trim(),
          email: form.email.trim() || null,
          roleId: Number(form.roleId),
          active: form.active,
        });
        toast({ tone: 'ok', title: '用户已更新', message: form.account });
      }
      setForm(null);
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setDialogError(null);
    try {
      await api.deleteUser(removing.id);
      toast({ tone: 'ok', title: `用户 ${removing.account} 已删除` });
      setRemoving(null);
      await load();
    } catch (err) {
      setDialogError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    if (!resetting) return;
    const problem = passwordProblem(newPassword, minLength);
    if (problem) {
      setDialogError(problem);
      return;
    }
    setBusy(true);
    setDialogError(null);
    try {
      await api.resetUserPassword(resetting.id, newPassword);
      toast({ tone: 'ok', title: `已重置 ${resetting.account} 的密码`, message: '对方需使用新密码重新登录' });
      setResetting(null);
      setNewPassword('');
      setResetGenerated(null);
    } catch (err) {
      setDialogError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (value: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      return false;
    }
  };

  const generateInitialPassword = async () => {
    if (!form) return;
    const value = generatePassword(Math.max(16, minLength));
    setForm({ ...form, password: value });
    setGeneratedPassword(value);
    setFormError(null);
    const copied = await copyText(value);
    toast({
      tone: 'ok',
      title: copied ? '已生成随机密码并复制' : '已生成随机密码',
      message: copied ? undefined : '可点击「复制」手动复制给新用户',
    });
  };

  const copyGeneratedPassword = async () => {
    if (!generatedPassword) return;
    const copied = await copyText(generatedPassword);
    toast(copied
      ? { tone: 'ok', title: '初始密码已复制' }
      : { tone: 'err', title: '复制失败', message: '请手动选择密码复制' });
  };

  const generateResetPassword = async () => {
    if (!resetting) return;
    const value = generatePassword(Math.max(16, minLength));
    setNewPassword(value);
    setResetGenerated(value);
    setDialogError(null);
    const copied = await copyText(value);
    toast({
      tone: 'ok',
      title: copied ? '已生成随机密码并复制' : '已生成随机密码',
      message: copied ? undefined : '可点击「复制」手动复制给该用户',
    });
  };

  const copyResetPassword = async () => {
    if (!resetGenerated) return;
    const copied = await copyText(resetGenerated);
    toast(copied
      ? { tone: 'ok', title: '新密码已复制' }
      : { tone: 'err', title: '复制失败', message: '请手动选择密码复制' });
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>用户管理</h1>
          <p>创建账号并分配角色；角色决定用户可访问的功能。</p>
        </div>
        <div className="flex1" />
        <div className="search-box">
          <IconSearch />
          <input className="text" placeholder="搜索账号 / 姓名 / 邮箱" value={query}
            onChange={(e) => setQuery(e.target.value)} />
        </div>
        <button className="btn" onClick={load}><IconRefresh /> 刷新</button>
        <button className="btn primary" onClick={openCreate}><IconPlus /> 新建用户</button>
      </div>

      <Panel title="用户列表" subtitle={loading ? '加载中…' : `共 ${filtered.length} 个账号`} flush>
        {filtered.length === 0 ? (
          <Empty>没有匹配的用户</Empty>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 620 }}>
            <table className="data">
              <thead>
                <tr>
                  <th className="num">ID</th>
                  <th>账号</th>
                  <th>用户名</th>
                  <th>邮箱</th>
                  <th>角色</th>
                  <th>状态</th>
                  <th>创建时间</th>
                  <th>最后登录</th>
                  <th style={{ width: 210 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((user) => {
                  const self = user.id === auth.user?.id;
                  return (
                    <tr key={user.id}>
                      <td className="num muted">{user.id}</td>
                      <td className="mono">
                        {user.account}
                        {self && <span className="tag">我</span>}
                      </td>
                      <td>{user.name}</td>
                      <td className="muted">{user.email ?? '—'}</td>
                      <td><Chip tone={user.role.code === 'admin' ? 'info' : ''}>{user.role.name}</Chip></td>
                      <td>
                        <Chip tone={user.active ? 'ok' : 'crit'}>{user.active ? '启用' : '停用'}</Chip>
                      </td>
                      <td className="mono muted">{user.createdAt ? new Date(user.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—'}</td>
                      <td className="mono muted">{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString('zh-CN', { hour12: false }) : '从未'}</td>
                      <td>
                        <div className="row" style={{ gap: 6 }}>
                          <button className="btn sm" onClick={() => openEdit(user)}>编辑</button>
                          <button className="btn sm" onClick={() => {
                            setResetting(user);
                            setNewPassword('');
                            setDialogError(null);
                            setResetGenerated(null);
                          }}>
                            <IconKey size={13} /> 密码
                          </button>
                          <button className="btn sm danger" disabled={self}
                            title={self ? '不能删除自己' : '删除用户'}
                            onClick={() => { setRemoving(user); setDialogError(null); }}>
                            删除
                          </button>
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

      {form && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && setForm(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="用户信息">
            <div className="modal-head">
              <div className="modal-icon"><IconUser size={18} /></div>
              <div>
                <h2>{form.id === null ? '新建用户' : `编辑用户 · ${form.account}`}</h2>
                <p>账号用于登录，用户名用于界面展示</p>
              </div>
            </div>
            <div className="modal-body">
              <div className="form-grid">
                <label className="field">
                  <span>账号</span>
                  <input className="text" value={form.account} placeholder="登录账号"
                    onChange={(e) => setForm({ ...form, account: e.target.value })} />
                </label>
                <label className="field">
                  <span>用户名</span>
                  <input className="text" value={form.name} placeholder="显示名称"
                    onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </label>
              </div>
              <label className="field">
                <span>邮箱</span>
                <input className="text" type="email" value={form.email} placeholder="name@example.com"
                  onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </label>
              <div className="form-grid">
                <label className="field">
                  <span>角色</span>
                  <Select
                    value={String(form.roleId)}
                    disabled={form.id === auth.user?.id}
                    ariaLabel="角色"
                    options={roles.map((role) => ({
                      value: String(role.id),
                      label: role.name,
                      hint: role.code,
                    }))}
                    onChange={(value) => setForm({ ...form, roleId: Number(value) })}
                  />
                </label>
                {form.id === null ? (
                  <div className="field">
                    <span>初始密码</span>
                    <div className="password-row">
                      <PasswordInput value={form.password} placeholder={`至少 ${minLength} 位`}
                        onChange={(e) => {
                          setForm({ ...form, password: e.target.value });
                          setGeneratedPassword(null);
                        }} />
                      <button type="button" className="btn sm" onClick={generateInitialPassword}
                        title="生成符合强密码要求的随机密码">随机生成</button>
                    </div>
                    <span className="field-hint">至少 {minLength} 位，需包含数字、英文字母与特殊符号</span>
                  </div>
                ) : (
                  <label className="field">
                    <span>账号状态</span>
                    <label className="check switch-row">
                      <input type="checkbox" checked={form.active} disabled={form.id === auth.user?.id}
                        onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                      {form.active ? '启用（可登录）' : '停用（禁止登录）'}
                    </label>
                  </label>
                )}
              </div>
              {form.id === null && generatedPassword && (
                <div className="generated-password">
                  <span>已生成的初始密码</span>
                  <code>{generatedPassword}</code>
                  <button type="button" className="btn sm ghost" onClick={copyGeneratedPassword}>复制</button>
                </div>
              )}
              {formError && <div className="alert crit">{formError}</div>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setForm(null)} disabled={busy}>取消</button>
              <button className="btn primary" onClick={save} disabled={busy}>
                {busy ? '保存中…' : form.id === null ? '创建用户' : '保存修改'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!removing}
        title="删除用户"
        description="删除后该用户的账号与 GPU 申请记录将一并移除，且无法恢复。"
        fields={removing ? [
          { label: '账号', value: removing.account },
          { label: '用户名', value: removing.name },
          { label: '角色', value: removing.role.name },
        ] : []}
        confirmText="确认删除"
        busy={busy}
        error={dialogError}
        onCancel={() => !busy && setRemoving(null)}
        onConfirm={remove}
      />

      {resetting && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && setResetting(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="重置密码">
            <div className="modal-head">
              <div className="modal-icon"><IconKey size={18} /></div>
              <div>
                <h2>重置密码 · {resetting.account}</h2>
                <p>重置后该用户的所有登录状态会立即失效</p>
              </div>
            </div>
            <div className="modal-body">
              <div className="field">
                <span>新密码</span>
                <div className="password-row">
                  <PasswordInput value={newPassword} autoFocus placeholder={`至少 ${minLength} 位`}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setResetGenerated(null);
                    }} />
                  <button type="button" className="btn sm" onClick={generateResetPassword}
                    title="生成符合强密码要求的随机密码">随机生成</button>
                </div>
                <span className="field-hint">至少 {minLength} 位，需包含数字、英文字母与特殊符号</span>
              </div>
              {resetGenerated && (
                <div className="generated-password">
                  <span>已生成的新密码</span>
                  <code>{resetGenerated}</code>
                  <button type="button" className="btn sm ghost" onClick={copyResetPassword}>复制</button>
                </div>
              )}
              {dialogError && <div className="alert crit">{dialogError}</div>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setResetting(null)} disabled={busy}>取消</button>
              <button className="btn primary" onClick={resetPassword} disabled={busy || newPassword.length < minLength}>
                {busy ? '重置中…' : '重置密码'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
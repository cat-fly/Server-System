import { useState } from 'react';
import { IconKey, IconUser } from '../components/Icons';
import { PasswordInput } from '../components/PasswordInput';
import { Chip, KeyValue, Panel } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { permissionLabel } from '../lib/access';
import { passwordProblem } from '../lib/password';
import type { AuthStatus } from '../lib/types';

export default function ProfilePage({ auth, onSaved }: { auth: AuthStatus; onSaved: () => void }) {
  const toast = useToast();
  const user = auth.user;
  const minLength = auth.passwordMinLength || 8;

  const [name, setName] = useState(user?.name ?? '');
  const [account, setAccount] = useState(user?.account ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  if (!user) return null;

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    setProfileError(null);
    if (!name.trim() || !account.trim()) {
      setProfileError('用户名和账号不能为空');
      return;
    }
    setSavingProfile(true);
    try {
      await api.updateProfile({
        name: name.trim(),
        account: account.trim(),
        email: email.trim() || null,
      });
      toast({ tone: 'ok', title: '个人信息已更新' });
      onSaved();
    } catch (err) {
      setProfileError((err as Error).message);
    } finally {
      setSavingProfile(false);
    }
  };

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPasswordError(null);
    if (next !== confirm) {
      setPasswordError('两次输入的新密码不一致');
      return;
    }
    const problem = passwordProblem(next, minLength);
    if (problem) {
      setPasswordError(`新${problem}`);
      return;
    }
    setSavingPassword(true);
    try {
      await api.changePassword({ current, new: next });
      toast({ tone: 'ok', title: '密码已修改', message: '其他设备上的登录状态已失效' });
      setCurrent('');
      setNext('');
      setConfirm('');
      onSaved();
    } catch (err) {
      setPasswordError((err as Error).message);
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="page-head">
        <div>
          <h1>个人中心</h1>
          <p>修改用户名、登录账号、邮箱与密码。</p>
        </div>
      </div>

      <div className="grid cols-2">
        <Panel title="账号信息" subtitle="用户名用于界面展示，账号用于登录">
          <form className="col" style={{ gap: 12 }} onSubmit={saveProfile}>
            <label className="field">
              <span>用户名</span>
              <input className="text" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>登录账号</span>
              <input className="text mono" value={account} onChange={(e) => setAccount(e.target.value)} />
            </label>
            <label className="field">
              <span>邮箱</span>
              <input className="text" type="email" value={email} placeholder="name@example.com"
                onChange={(e) => setEmail(e.target.value)} />
            </label>
            {profileError && <div className="alert crit">{profileError}</div>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn primary" type="submit" disabled={savingProfile}>
                <IconUser size={14} /> {savingProfile ? '保存中…' : '保存信息'}
              </button>
            </div>
          </form>
        </Panel>

        <Panel title="账号详情">
          <KeyValue items={[
            ['用户 ID', user.id],
            ['角色', <Chip tone={user.role.code === 'admin' ? 'info' : ''}>{user.role.name}（{user.role.code}）</Chip>],
            ['状态', <Chip tone={user.active ? 'ok' : 'crit'}>{user.active ? '启用' : '停用'}</Chip>],
            ['创建时间', user.createdAt ? new Date(user.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—'],
            ['最后登录', user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString('zh-CN', { hour12: false }) : '从未'],
            ['权限数量', `${auth.permissions.length} 项`],
          ]} />
          <div className="perm-chips">
            {auth.permissions.length === 0
              ? <span className="cell-sub">暂无权限</span>
              : auth.permissions.map((code) => (
                <code key={code} title={code}>{permissionLabel(code)}</code>
              ))}
          </div>
        </Panel>
      </div>

      <Panel title="修改密码"
        subtitle={`密码需至少 ${minLength} 位，且包含数字、英文字母与特殊符号；修改后其他设备需重新登录`}>
        <form className="grid cols-3" style={{ alignItems: 'end' }} onSubmit={savePassword}>
          <label className="field">
            <span>当前密码</span>
            <PasswordInput value={current} autoComplete="current-password"
              onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label className="field">
            <span>新密码</span>
            <PasswordInput value={next} autoComplete="new-password"
              placeholder={`至少 ${minLength} 位`}
              onChange={(e) => setNext(e.target.value)} />
          </label>
          <label className="field">
            <span>确认新密码</span>
            <PasswordInput value={confirm} autoComplete="new-password"
              onChange={(e) => setConfirm(e.target.value)} />
          </label>
          {passwordError && <div className="alert crit" style={{ gridColumn: '1 / -1' }}>{passwordError}</div>}
          <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end' }}>
            <button className="btn primary" type="submit"
              disabled={savingPassword || !current || !next}>
              <IconKey size={14} /> {savingPassword ? '修改中…' : '修改密码'}
            </button>
          </div>
        </form>
      </Panel>
    </div>
  );
}
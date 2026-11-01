import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconPlus, IconSearch, IconShield } from '../components/Icons';
import { Empty, Panel } from '../components/ui';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { can } from '../lib/access';
import type { AuthStatus, PermissionGroup, RoleInfo } from '../lib/types';

// 按使用频率排列权限分组，未知分组排在最后。
const GROUP_ORDER = ['监控', '看板模块', 'GPU', 'GPU 申请', '系统', '权限'];
const groupRank = (name: string) => {
  const index = GROUP_ORDER.indexOf(name);
  return index === -1 ? GROUP_ORDER.length : index;
};

export default function RolesPage({ auth }: { auth: AuthStatus }) {
  const toast = useToast();
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [groups, setGroups] = useState<PermissionGroup[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [creating, setCreating] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [removing, setRemoving] = useState<RoleInfo | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [permissionQuery, setPermissionQuery] = useState('');

  const editable = can(auth, 'role.manage');

  const load = useCallback(async () => {
    try {
      const [roleData, permissionData] = await Promise.all([api.roles(), api.permissions()]);
      setRoles(roleData.roles);
      setGroups(permissionData.groups);
      setSelectedId((prev) => prev ?? roleData.roles[0]?.id ?? null);
    } catch (err) {
      toast({ tone: 'err', title: '加载角色失败', message: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const selected = useMemo(
    () => roles.find((role) => role.id === selectedId) ?? null, [roles, selectedId]);

  useEffect(() => {
    if (!selected) return;
    setDraft(new Set(selected.permissions));
    setName(selected.name);
    setDescription(selected.description);
  }, [selected]);

  const canEditPermissions = editable && selected?.code !== 'admin';

  const sortedGroups = useMemo(
    () => [...groups].sort((a, b) => groupRank(a.group) - groupRank(b.group)),
    [groups],
  );

  const permissionTotal = useMemo(
    () => groups.reduce((sum, group) => sum + group.items.length, 0), [groups]);

  const selectedCount = selected?.code === 'admin' ? permissionTotal : draft.size;

  const visibleGroups = useMemo(() => {
    const query = permissionQuery.trim().toLowerCase();
    return sortedGroups
      .map((group) => ({
        ...group,
        items: query
          ? group.items.filter((permission) => [permission.name, permission.code, permission.description]
            .some((value) => value.toLowerCase().includes(query)))
          : group.items,
      }))
      .filter((group) => group.items.length > 0);
  }, [sortedGroups, permissionQuery]);

  const permissionColumns = useMemo(
    () => [0, 1].map((column) => visibleGroups.filter((_, index) => index % 2 === column)),
    [visibleGroups],
  );

  const toggle = (code: string) => {
    if (!canEditPermissions) return;
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const toggleGroup = (group: PermissionGroup) => {
    if (!canEditPermissions) return;
    const allSelected = group.items.every((permission) => draft.has(permission.code));
    setDraft((prev) => {
      const next = new Set(prev);
      group.items.forEach((permission) => {
        if (allSelected) next.delete(permission.code);
        else next.add(permission.code);
      });
      return next;
    });
  };

  const openCreate = () => {
    setCreating(true);
    setNewCode('');
    setNewName('');
    setNewDesc('');
    setDraft(new Set());
    setFormError(null);
  };

  const closeCreate = () => {
    if (busy) return;
    setCreating(false);
    setDraft(new Set(selected?.permissions ?? []));
    setFormError(null);
  };

  const save = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await api.updateRole(selected.id, {
        name: name.trim(),
        description: description.trim(),
        permissions: selected.code === 'admin' ? undefined : Array.from(draft),
      });
      toast({ tone: 'ok', title: `角色「${name}」已保存` });
      await load();
    } catch (err) {
      toast({ tone: 'err', title: '保存失败', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    setFormError(null);
    if (!/^[a-z][a-z0-9_-]{1,39}$/.test(newCode)) {
      setFormError('角色标识需以小写字母开头，仅含小写字母、数字、下划线或短横线');
      return;
    }
    if (!newName.trim()) {
      setFormError('请填写角色名称');
      return;
    }
    setBusy(true);
    try {
      const role = await api.createRole({
        code: newCode,
        name: newName.trim(),
        description: newDesc.trim(),
        permissions: Array.from(draft),
      });
      toast({ tone: 'ok', title: `角色「${role.name}」已创建` });
      setCreating(false);
      setNewCode('');
      setNewName('');
      setNewDesc('');
      setDraft(new Set());
      setSelectedId(role.id);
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
      await api.deleteRole(removing.id);
      toast({ tone: 'ok', title: `角色「${removing.name}」已删除` });
      setRemoving(null);
      setSelectedId(null);
      await load();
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
          <h1>角色与权限</h1>
          <p>基于 RBAC 模型：用户属于角色，角色拥有权限。系统内置角色不可删除。</p>
        </div>
        <div className="flex1" />
        {editable && (
          <button className="btn" onClick={openCreate}>
            <IconPlus /> 新建角色
          </button>
        )}
      </div>

      <div className="role-layout">
        <Panel title="角色" subtitle={loading ? '加载中…' : `${roles.length} 个角色`} flush>
          <div className="role-list">
            {roles.map((role) => (
              <button
                key={role.id}
                className={`role-item ${role.id === selectedId ? 'active' : ''}`}
                onClick={() => setSelectedId(role.id)}
              >
                <span className="role-icon"><IconShield size={16} /></span>
                <span className="role-meta">
                  <b>{role.name}</b>
                  <small>{role.code} · {role.userCount} 个用户</small>
                </span>
                {role.isSystem && <span className="tag">内置</span>}
              </button>
            ))}
          </div>
        </Panel>

        {selected ? (
          <Panel
            title={`权限配置 · ${selected.name}`}
            subtitle={`${selected.permissions.length} 项权限${selected.isSystem ? ' · 系统内置角色' : ''}`}
            right={
              <div className="row" style={{ gap: 8 }}>
                {!selected.isSystem && editable && (
                  <button className="btn sm danger" onClick={() => { setRemoving(selected); setDialogError(null); }}>
                    删除角色
                  </button>
                )}
                <button className="btn sm primary" onClick={save} disabled={busy || !editable}>
                  {busy ? '保存中…' : '保存'}
                </button>
              </div>
            }
          >
            <div className="form-grid" style={{ marginBottom: 14 }}>
              <label className="field">
                <span>角色名称</span>
                <input className="text" value={name} disabled={!editable}
                  onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="field">
                <span>角色标识</span>
                <input className="text mono" value={selected.code} disabled />
              </label>
            </div>
            <label className="field" style={{ marginBottom: 14 }}>
              <span>描述</span>
              <input className="text" value={description} disabled={!editable}
                onChange={(e) => setDescription(e.target.value)} />
            </label>

            {selected.code === 'admin' && (
              <div className="alert info">管理员角色固定拥有全部权限，不可修改。</div>
            )}

            <div className="perm-toolbar">
              <div className="search-box">
                <IconSearch />
                <input className="text" placeholder="搜索权限名称 / 描述 / 标识"
                  value={permissionQuery}
                  onChange={(e) => setPermissionQuery(e.target.value)} />
              </div>
              <span className="perm-summary">已选 <b>{selectedCount}</b> / {permissionTotal} 项</span>
            </div>

            {visibleGroups.length === 0 ? (
              <Empty>没有匹配的权限</Empty>
            ) : (
              <div className="perm-grid">
                {permissionColumns.map((column, columnIndex) => (
                  column.length > 0 && (
                    <div key={columnIndex} className="perm-col">
                      {column.map((group) => {
                        const full = groups.find((item) => item.group === group.group) ?? group;
                        const picked = selected.code === 'admin'
                          ? full.items.length
                          : full.items.filter((p) => draft.has(p.code)).length;
                        return (
                          <div key={group.group} className="perm-group">
                            <div className="perm-group-head">
                              <b>{group.group}</b>
                              <span className="perm-group-count">{picked}/{full.items.length}</span>
                              {canEditPermissions && (
                                <button type="button" className="perm-group-toggle"
                                  onClick={() => toggleGroup(full)}>
                                  {picked === full.items.length ? '清空' : '全选'}
                                </button>
                              )}
                            </div>
                            {group.items.map((permission) => {
                              const checked = selected.code === 'admin' || draft.has(permission.code);
                              return (
                                <label key={permission.code}
                                  className={`perm-item ${checked ? 'checked' : ''}`}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!canEditPermissions}
                                    onChange={() => toggle(permission.code)}
                                  />
                                  <span className="perm-item-main">
                                    <span className="perm-item-title">
                                      <b>{permission.name}</b>
                                      <code title={permission.code}>{permission.code}</code>
                                    </span>
                                    <small>{permission.description}</small>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  )
                ))}
              </div>
            )}
          </Panel>
        ) : (
          <Panel title="权限配置"><Empty>请选择左侧角色</Empty></Panel>
        )}
      </div>

      {creating && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeCreate()}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="新建角色">
            <div className="modal-head">
              <div className="modal-icon"><IconShield size={18} /></div>
              <div>
                <h2>新建角色</h2>
                <p>创建后可在左侧勾选该角色拥有的权限</p>
              </div>
            </div>
            <div className="modal-body">
              <div className="form-grid">
                <label className="field">
                  <span>角色标识</span>
                  <input className="text mono" value={newCode} placeholder="例如 auditor"
                    onChange={(e) => setNewCode(e.target.value.toLowerCase())} />
                </label>
                <label className="field">
                  <span>角色名称</span>
                  <input className="text" value={newName} placeholder="例如 审计员"
                    onChange={(e) => setNewName(e.target.value)} />
                </label>
              </div>
              <label className="field">
                <span>描述</span>
                <input className="text" value={newDesc} placeholder="角色职责说明"
                  onChange={(e) => setNewDesc(e.target.value)} />
              </label>
              <div className="panel-sub">已选权限 {draft.size} 项，创建后可在权限矩阵中继续调整。</div>
              {formError && <div className="alert crit">{formError}</div>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={closeCreate} disabled={busy}>取消</button>
              <button className="btn primary" onClick={create} disabled={busy}>
                {busy ? '创建中…' : '创建角色'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!removing}
        title="删除角色"
        description="仅可删除没有用户的自定义角色。"
        fields={removing ? [
          { label: '角色', value: removing.name },
          { label: '标识', value: removing.code },
          { label: '关联用户', value: String(removing.userCount) },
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
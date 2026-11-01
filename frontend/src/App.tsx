import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ComponentType } from 'react';
import { ToastProvider } from './components/Toast';
import {
  IconCalendar, IconChevronLeft, IconChevronRight, IconDashboard, IconGantt, IconGpu,
  IconLogout, IconProcess, IconRocket, IconSettings, IconShield, IconSliders, IconTerminal,
  IconUser, IconUsers,
} from './components/Icons';
import { api } from './lib/api';
import { can, canAny } from './lib/access';
import { formatDuration } from './lib/format';
import type { AuthStatus } from './lib/types';
import { useMetrics } from './hooks/useMetrics';
import DashboardPage from './pages/DashboardPage';
import GpuPage from './pages/GpuPage';
import ProcessesPage from './pages/ProcessesPage';
import TerminalPage from './pages/TerminalPage';
import LoginPage from './pages/LoginPage';
import ApplicationsPage from './pages/ApplicationsPage';
import UsersPage from './pages/UsersPage';
import RolesPage from './pages/RolesPage';
import ConfigPage from './pages/ConfigPage';
import ProfilePage from './pages/ProfilePage';
import MyGpuPage from './pages/MyGpuPage';
import SchedulePage from './pages/SchedulePage';
import GpuAdminPage from './pages/GpuAdminPage';

export type Route =
  | 'dashboard' | 'gpu' | 'processes' | 'terminal'
  | 'applications' | 'my-gpu' | 'schedule' | 'gpu-admin'
  | 'users' | 'roles' | 'config' | 'profile';

interface NavItem {
  id: Route;
  label: string;
  icon: ComponentType<{ size?: number }>;
  section: string;
  perms?: string[];
}

// 受「未使用 GPU 时禁止查看」配置影响的页面。
const SERVER_VIEW_ROUTES: Route[] = ['dashboard', 'gpu', 'processes', 'terminal', 'gpu-admin'];

const NAV: NavItem[] = [
  { id: 'dashboard', label: '服务器看板', icon: IconDashboard, section: '监控', perms: ['dashboard.view'] },
  { id: 'gpu', label: 'GPU 看板', icon: IconGpu, section: '监控', perms: ['gpu.view'] },
  { id: 'processes', label: '进程管理', icon: IconProcess, section: '监控', perms: ['process.view'] },
  { id: 'terminal', label: '终端', icon: IconTerminal, section: '监控', perms: ['terminal.use'] },
  {
    id: 'applications', label: 'GPU 申请', icon: IconCalendar, section: 'GPU',
    perms: ['application.create', 'application.review', 'application.view.all'],
  },
  { id: 'my-gpu', label: '我的 GPU', icon: IconRocket, section: 'GPU', perms: ['application.create'] },
  {
    id: 'schedule', label: 'GPU 排期', icon: IconGantt, section: 'GPU',
    perms: ['application.create', 'application.review', 'application.view.all'],
  },
  { id: 'gpu-admin', label: 'GPU 管理', icon: IconSliders, section: 'GPU', perms: ['gpu.manage'] },
  { id: 'users', label: '用户管理', icon: IconUsers, section: '系统', perms: ['user.manage'] },
  { id: 'roles', label: '角色权限', icon: IconShield, section: '系统', perms: ['role.manage'] },
  { id: 'config', label: '配置管理', icon: IconSettings, section: '系统', perms: ['config.manage'] },
  { id: 'profile', label: '个人中心', icon: IconUser, section: '账户' },
];

function readRoute(): Route {
  const hash = window.location.hash.replace(/^#\/?/, '');
  return (NAV.find((n) => n.id === hash)?.id ?? 'dashboard') as Route;
}

function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const navigate = useCallback((next: Route) => {
    window.location.hash = `#/${next}`;
    setRoute(next);
  }, []);
  return [route, navigate];
}

function Shell() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [route, navigate] = useRoute();
  const [collapsed, setCollapsed] = useState(
    () => window.localStorage.getItem('ssm.sidebar') === 'collapsed',
  );
  const toggleSidebar = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      window.localStorage.setItem('ssm.sidebar', next ? 'collapsed' : 'expanded');
      return next;
    });
  }, []);
  const authenticated = !!auth?.authenticated;
  const serverViewAllowed = !auth?.serverView?.restricted || (auth?.serverView?.allowed ?? true);
  const metrics = useMetrics(
    authenticated && serverViewAllowed && (can(auth, 'dashboard.view') || can(auth, 'gpu.view')),
  );

  const reloadAuth = useCallback(() => {
    api.authStatus()
      .then((next) => {
        setAuth(next);
        setAuthError(null);
      })
      .catch((e) => setAuthError((e as Error).message));
  }, []);

  useEffect(reloadAuth, [reloadAuth]);

  // While viewing is gated, re-check periodically so access unlocks/locks when
  // the user's GPU reservation starts or ends.
  useEffect(() => {
    if (!authenticated || !auth?.serverView?.restricted) return;
    const timer = window.setInterval(reloadAuth, 30000);
    return () => window.clearInterval(timer);
  }, [authenticated, auth?.serverView?.restricted, reloadAuth]);

  const allowed = useMemo(
    () => NAV.filter((item) => (!item.perms || canAny(auth, item.perms))
      && (serverViewAllowed || !SERVER_VIEW_ROUTES.includes(item.id))),
    [auth, serverViewAllowed],
  );

  useEffect(() => {
    if (!authenticated || allowed.length === 0) return;
    if (!allowed.some((item) => item.id === route)) {
      navigate(allowed[0].id);
    }
  }, [authenticated, allowed, route, navigate]);

  const snapshot = metrics.snapshot;
  const logout = async () => {
    await api.logout().catch(() => undefined);
    setAuth(await api.authStatus().catch(() => null));
  };

  if (!auth) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h1>正在连接…</h1>
          <p>{authError ?? '正在读取服务状态'}</p>
        </div>
      </div>
    );
  }

  if (!auth.authenticated) {
    return <LoginPage error={authError} onLoggedIn={reloadAuth} />;
  }

  const gpuCount = snapshot?.gpu.gpus.length ?? 0;
  const sections = Array.from(new Set(allowed.map((item) => item.section)));
  const user = auth.user;

  return (
    <div className={`app ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">SS</div>
          <div>
            Server System
            <small>服务器状态监控与管理</small>
          </div>
        </div>

        {snapshot && (
          <div className="hostchip">
            <b>{snapshot.system.hostname}</b>
            <span>{snapshot.system.os}</span>
            <span className="mono">运行 {formatDuration(snapshot.system.uptimeSeconds)}</span>
          </div>
        )}

        <div className="topbar-spacer" />

        {snapshot && !snapshot.environment.hostRoot && (
          <span className="chip" title="容器未挂载 /host，磁盘与温度读数来自容器自身">
            容器视图
          </span>
        )}
        {serverViewAllowed && route === 'gpu' && (gpuCount > 0 ? (
          <span className="chip ok">GPU × {gpuCount}</span>
        ) : (
          <span className="chip" title={snapshot?.gpu.reason ?? 'nvidia-smi 不可用'}>无 GPU</span>
        ))}
        {serverViewAllowed && can(auth, 'dashboard.view') && (
          <span className={`chip ${metrics.connected ? 'ok' : 'crit'}`}>
            <span className={`dot ${metrics.connected ? 'ok' : 'crit'}`} />
            {metrics.connected ? `实时 ${snapshot?.environment.refreshInterval ?? auth.refreshInterval}s` : '连接中断'}
          </span>
        )}

        <button className="user-chip" onClick={() => navigate('profile')} title="个人中心">
          <span className="avatar">{(user?.name || user?.account || '?').slice(0, 1)}</span>
          <span className="user-meta">
            <b>{user?.name || user?.account}</b>
            <small>{user?.role.name}</small>
          </span>
        </button>

        <button className="btn ghost icon" title="退出登录" onClick={logout}>
          <IconLogout />
        </button>
      </header>

      <nav className="sidebar">
        <button
          className="sidebar-toggle"
          onClick={toggleSidebar}
          title={collapsed ? '展开导航' : '收起导航'}
          aria-label={collapsed ? '展开导航' : '收起导航'}
        >
          {collapsed ? <IconChevronRight /> : <IconChevronLeft />}
          <span className="label">收起导航</span>
        </button>
        {sections.map((section) => (
          <div key={section} className="sidebar-group">
            <div className="sidebar-section" title={section}>{section}</div>
            {allowed.filter((item) => item.section === section).map((item) => (
              <NavButton
                key={item.id}
                item={item}
                route={route}
                navigate={navigate}
                badge={item.id === 'gpu' && gpuCount ? String(gpuCount) : undefined}
              />
            ))}
          </div>
        ))}

        <div style={{ flex: 1 }} />
        {snapshot && (
          <div className="sidebar-section sidebar-footer" style={{ margin: '10px 12px' }}>
            <div className="mono" style={{ fontSize: 11, color: 'var(--text-mute)', lineHeight: 1.7 }}>
              采样 {snapshot.interval?.toFixed(1)}s<br />
              {snapshot.system.cpuCoresLogical} 逻辑核心<br />
              {snapshot.system.pidCount} 进程
            </div>
          </div>
        )}
      </nav>

      <main className={`content ${route === 'terminal' ? 'term-page' : ''}`}>
        {!serverViewAllowed && (
          <div className="alert warn" style={{ marginBottom: 14 }}>
            当前未在使用 GPU，服务器看板、GPU 看板、进程与终端暂不可见。申请并开始使用 GPU 后会自动开放。
          </div>
        )}
        {allowed.some((item) => item.id === route) && (
          <>
            {route === 'dashboard' && <DashboardPage metrics={metrics} auth={auth} />}
            {route === 'gpu' && <GpuPage metrics={metrics} auth={auth} />}
            {route === 'processes' && <ProcessesPage snapshot={snapshot} auth={auth} />}
            {route === 'terminal' && <TerminalPage auth={auth} />}
            {route === 'applications' && <ApplicationsPage auth={auth} />}
            {route === 'my-gpu' && <MyGpuPage auth={auth} snapshot={snapshot} />}
            {route === 'schedule' && <SchedulePage auth={auth} />}
            {route === 'gpu-admin' && <GpuAdminPage />}
            {route === 'users' && <UsersPage auth={auth} />}
            {route === 'roles' && <RolesPage auth={auth} />}
            {route === 'config' && <ConfigPage onSaved={reloadAuth} />}
            {route === 'profile' && <ProfilePage auth={auth} onSaved={reloadAuth} />}
          </>
        )}
      </main>
    </div>
  );
}

function NavButton({
  item,
  route,
  navigate,
  badge,
}: {
  item: NavItem;
  route: Route;
  navigate: (r: Route) => void;
  badge?: string;
}) {
  const Icon = item.icon;
  return (
    <button
      className={`nav-item ${route === item.id ? 'active' : ''}`}
      onClick={() => navigate(item.id)}
      title={item.label}
    >
      <Icon />
      <span className="label">{item.label}</span>
      {badge && <span className="nav-badge">{badge}</span>}
    </button>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}
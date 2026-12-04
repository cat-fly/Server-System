import type {
  ApplicationTimeline, AuthStatus, ConfigEntry, Eligibility, FreeSlotResponse, GpuApplication, GpuProcessResponse,
  GpuAdminResponse, GpuState, HistoryPoint, KillResult, ManagedUser, MyGpuOverview, PermissionGroup, PermissionInfo,
  ProcessResponse, RoleInfo, ServerInfo, ServerOption, ServerTestResult, Snapshot,
} from './types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
  } catch (err) {
    throw new ApiError(0, `网络错误：${(err as Error).message}`);
  }

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) {
    const detail = (body as { detail?: unknown; message?: unknown } | null)?.detail
      ?? (body as { message?: unknown } | null)?.message
      ?? `请求失败 (${response.status})`;
    throw new ApiError(response.status, typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return body as T;
}

const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const put = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body) });
const del = <T,>(path: string) => request<T>(path, { method: 'DELETE' });

/** Appends `serverId` to a query string, skipping it when no server is selected. */
function withServer(path: string, serverId?: number | null): string {
  if (!serverId) return path;
  return `${path}${path.includes('?') ? '&' : '?'}serverId=${serverId}`;
}

export interface KillOptions {
  force?: boolean;
  tree?: boolean;
}

export interface ApplicationInput {
  serverId: number;
  gpuIndex: number;
  startAt: string;
  endAt: string;
  purpose: string;
}

export interface ApplicationPage {
  applications: GpuApplication[];
  total: number;
  page: number;
  pages: number;
  pageSize: number;
}

export interface ServerInput {
  name: string;
  hostname?: string;
  ip?: string;
  port?: number;
  username?: string;
  password?: string;
  /** ssh = 远程 SSH；local = 直接纳管运行本服务的机器（无需 IP/账号/密码） */
  transport?: 'ssh' | 'local';
  enabled?: boolean;
  test?: boolean;
}

export const api = {
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  login: (account: string, password: string) =>
    post<AuthStatus & { ok: boolean; token: string }>('/api/auth/login', { account, password }),
  logout: () => post<{ ok: boolean }>('/api/auth/logout'),
  updateProfile: (payload: { name: string; account: string; email: string | null }) =>
    put<AuthStatus & { ok: boolean }>('/api/auth/profile', payload),
  changePassword: (payload: { current: string; new: string }) =>
    post<AuthStatus & { ok: boolean }>('/api/auth/password', payload),
  /** 合并保存当前用户的界面偏好；值为 null 表示删除该偏好项。 */
  updatePrefs: (patch: Record<string, unknown>) =>
    put<{ ok: boolean; prefs: Record<string, unknown> }>('/api/auth/prefs', patch),

  snapshot: (serverId?: number | null) => request<Snapshot>(withServer('/api/snapshot', serverId)),
  history: (serverId?: number | null) =>
    request<{ interval: number; points: HistoryPoint[] }>(withServer('/api/history', serverId)),

  processes: (sort: 'cpu' | 'memory' = 'cpu', limit = 100, serverId?: number | null) =>
    request<ProcessResponse>(withServer(`/api/processes?sort=${sort}&limit=${limit}`, serverId)),
  killProcess: (pid: number, options: KillOptions = {}, serverId?: number | null) =>
    post<KillResult>(withServer(`/api/processes/${pid}/kill`, serverId), options),

  gpu: (serverId?: number | null) =>
    request<GpuState & { processControlEnabled: boolean }>(withServer('/api/gpu', serverId)),
  gpuProcesses: (serverId?: number | null) =>
    request<GpuProcessResponse>(withServer('/api/gpu/processes', serverId)),
  gpuAdmin: (serverId?: number | null) =>
    request<GpuAdminResponse>(withServer('/api/gpu/admin', serverId)),
  updateGpuSetting: (index: number, payload: {
    visible?: boolean; applicationEnabled?: boolean;
  }, serverId?: number | null) => put<{ gpuIndex: number; visible: boolean; applicationEnabled: boolean;
    updatedAt: string | null; updatedBy: string | null }>(
    withServer(`/api/gpu/admin/${index}`, serverId), payload),
  killGpuProcess: (pid: number, options: KillOptions = {}, serverId?: number | null) =>
    post<KillResult>(withServer(`/api/gpu/processes/${pid}/kill`, serverId), options),

  terminalSessions: () =>
    request<{ enabled: boolean; shell: string; sessions: unknown[] }>('/api/terminal/sessions'),

  // ---- managed servers ----
  servers: () => request<{ servers: ServerInfo[]; localSupported?: boolean }>('/api/servers'),
  serverOptions: () => request<{ servers: ServerOption[] }>('/api/servers/options'),
  createServer: (payload: ServerInput) =>
    post<{ server: ServerInfo; test: ServerTestResult | null }>('/api/servers', payload),
  updateServer: (id: number, payload: Partial<ServerInput>) =>
    put<{ server: ServerInfo }>(`/api/servers/${id}`, payload),
  deleteServer: (id: number) => del<{ ok: boolean }>(`/api/servers/${id}`),
  testServer: (id: number) => post<ServerTestResult>(`/api/servers/${id}/test`),

  // ---- RBAC ----
  users: () => request<{ users: ManagedUser[] }>('/api/users'),
  createUser: (payload: {
    account: string; name: string; password: string; email: string | null; roleId: number;
  }) => post<ManagedUser>('/api/users', payload),
  updateUser: (id: number, payload: {
    account?: string; name?: string; email?: string | null; roleId?: number; active?: boolean;
  }) => put<ManagedUser>(`/api/users/${id}`, payload),
  resetUserPassword: (id: number, password: string) =>
    post<{ ok: boolean }>(`/api/users/${id}/password`, { password }),
  deleteUser: (id: number) => del<{ ok: boolean }>(`/api/users/${id}`),

  roles: () => request<{ roles: RoleInfo[] }>('/api/roles'),
  createRole: (payload: {
    code: string; name: string; description: string; permissions: string[];
  }) => post<RoleInfo>('/api/roles', payload),
  updateRole: (id: number, payload: {
    name?: string; description?: string; permissions?: string[];
  }) => put<RoleInfo>(`/api/roles/${id}`, payload),
  deleteRole: (id: number) => del<{ ok: boolean }>(`/api/roles/${id}`),
  permissions: () => request<{ permissions: PermissionInfo[]; groups: PermissionGroup[] }>(
    '/api/permissions'),

  // ---- GPU applications ----
  eligibility: (serverId: number) =>
    request<Eligibility>(withServer('/api/applications/eligibility', serverId)),
  freeSlots: (gpuIndex: number, days = 14, serverId?: number | null) =>
    request<FreeSlotResponse>(
      withServer(`/api/applications/free-slots?gpuIndex=${gpuIndex}&days=${days}`, serverId)),
  myOverview: () => request<MyGpuOverview>('/api/applications/overview'),
  applications: (scope: 'mine' | 'all' | 'pending' = 'mine', page = 1, pageSize = 10,
    serverId?: number | null) =>
    request<ApplicationPage>(withServer(
      `/api/applications?scope=${scope}&page=${page}&pageSize=${pageSize}`, serverId)),
  createApplication: (payload: ApplicationInput) => post<GpuApplication>('/api/applications', payload),
  cancelApplication: (id: number) => post<GpuApplication>(`/api/applications/${id}/cancel`),
  withdrawApplication: (id: number) => post<GpuApplication>(`/api/applications/${id}/withdraw`),
  releaseApplication: (id: number) => post<GpuApplication>(`/api/applications/${id}/release`),
  reviewApplication: (id: number, decision: 'approve' | 'reject', comment: string) =>
    post<GpuApplication>(`/api/applications/${id}/review`, { decision, comment }),
  deleteApplication: (id: number) => del<{ ok: boolean; id: number }>(`/api/applications/${id}`),
  timeline: (days = 14, serverId?: number | null) =>
    request<ApplicationTimeline>(withServer(`/api/applications/timeline?days=${days}`, serverId)),

  // ---- config ----
  config: () => request<{ entries: ConfigEntry[]; groups: { group: string; items: ConfigEntry[] }[] }>(
    '/api/config'),
  configSystem: () => request<{
    note: string; items: { key: string; label: string; value: string }[];
  }>('/api/config/system'),
  updateConfig: (key: string, value: string | number | boolean) =>
    put<{ key: string; value: string; updatedBy: string; updatedAt: string }>(
      `/api/config/${encodeURIComponent(key)}`, { value }),
};

export function streamUrl(serverId?: number | null): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const query = serverId ? `?serverId=${serverId}` : '';
  return `${proto}://${window.location.host}/ws/stream${query}`;
}

export function terminalUrl(
  cols: number,
  rows: number,
  serverId?: number | null,
  sessionId?: string | null,
): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const params = new URLSearchParams({ cols: String(cols), rows: String(rows) });
  if (serverId) params.set('serverId', String(serverId));
  // Re-attaching to a live shell restores its screen and keeps commands running.
  if (sessionId) params.set('sessionId', sessionId);
  return `${proto}://${window.location.host}/ws/terminal?${params.toString()}`;
}
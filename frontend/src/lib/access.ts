import type { AuthStatus } from './types';

/** True when the signed-in user holds the permission code. */
export function can(auth: AuthStatus | null, code: string): boolean {
  return !!auth?.permissions?.includes(code);
}

/** True when the user holds at least one of the permission codes. */
export function canAny(auth: AuthStatus | null, codes: string[]): boolean {
  return codes.some((code) => can(auth, code));
}

/** Human-readable names for permission codes (kept in sync with backend/app/permissions.py). */
export const PERMISSION_LABELS: Record<string, string> = {
  'dashboard.view': '查看服务器看板',
  'dashboard.cpu': '看板：CPU 模块',
  'dashboard.memory': '看板：内存模块',
  'dashboard.disk': '看板：磁盘模块',
  'dashboard.network': '看板：网络模块',
  'dashboard.system': '看板：系统信息',
  'dashboard.processes': '看板：Top 进程',
  'process.view': '查看进程列表',
  'gpu.view': '查看 GPU 状态',
  'gpu.detail': 'GPU：设备详情',
  'gpu.history': 'GPU：趋势图表',
  'gpu.tasks': 'GPU：任务列表',
  'gpu.manage': '管理 GPU 可见性与可用性',
  'gpu.task.stop': '停止 GPU 任务',
  'process.stop': '终止系统进程',
  'terminal.use': '使用 Web 终端',
  'application.create': '申请使用 GPU',
  'application.review': '审核 GPU 申请',
  'application.delete': '删除 GPU 申请记录',
  'application.view.all': '查看全部 GPU 申请',
  'user.manage': '用户管理',
  'role.manage': '角色与权限管理',
  'config.manage': '配置管理',
};

export function permissionLabel(code: string): string {
  return PERMISSION_LABELS[code] ?? code;
}
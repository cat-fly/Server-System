import { api } from './api';
import type { AuthStatus } from './types';

/**
 * 用户界面偏好：按用户隔离存储在服务端（users.prefs），
 * 刷新页面或重新登录后依然生效。
 */

/** 读取偏好值；类型不符或缺失时返回默认值。 */
export function pref<T extends string | number | boolean>(
  auth: AuthStatus | null, key: string, fallback: T,
): T {
  const value = auth?.prefs?.[key];
  if (value === undefined || value === null) return fallback;
  return typeof value === typeof fallback ? (value as T) : fallback;
}

/** 异步合并保存偏好（失败静默，不打断页面操作）。 */
export function savePrefs(patch: Record<string, unknown>): void {
  api.updatePrefs(patch).catch(() => undefined);
}

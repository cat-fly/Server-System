# API 参考

所有接口以 `/api` 为前缀，返回 JSON。除标注「公开」外均需登录（HttpOnly Cookie 或 `Authorization: Bearer`）。

监控类接口均支持 `?serverId=` 指定目标服务器；省略时使用第一台启用的服务器。

## 认证与个人中心

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/health` | 公开 | 健康检查 |
| GET | `/api/auth/status` | 公开 | 会话状态（未登录时 `authenticated=false`） |
| POST | `/api/auth/login` | 公开 | `{account, password}` → JWT + 设置 Cookie |
| POST | `/api/auth/logout` | 公开 | 退出登录 |
| GET | `/api/auth/me` | 登录 | 当前用户与权限 |
| PUT | `/api/auth/profile` | 登录 | 修改用户名/账号/邮箱 |
| POST | `/api/auth/password` | 登录 | 修改密码并续签会话 |
| PUT | `/api/auth/prefs` | 登录 | 合并保存当前用户的界面偏好（按用户隔离，值为 null 表示删除；随会话接口返回 `prefs`） |

## 服务器管理

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/servers/options` | 登录 | 顶栏服务器选择器数据（id/name/hostname/ip/transport/isLocal/enabled/status/gpuCount） |
| GET | `/api/servers` | `server.manage` | 服务器完整列表（不含密码明文，仅 `hasPassword`），附带 `localSupported` |
| POST | `/api/servers` | `server.manage` | 新增服务器；`transport` 为 `ssh` 或 `local`；`test=true` 时同步测试连接并返回结果 |
| PUT | `/api/servers/{id}` | `server.manage` | 修改服务器；`password` 留空表示不修改；本机服务器忽略连接字段 |
| DELETE | `/api/servers/{id}` | `server.manage` | 删除服务器及其 GPU 申请记录 |
| POST | `/api/servers/{id}/test` | `server.manage` | 测试连接（本机为环境检测）、准备采集脚本并返回 GPU 数量 |

## 监控与任务

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| GET | `/api/snapshot` / `/api/history` / `/api/system` / `/api/temperatures` | `dashboard.view` |
| GET | `/api/processes` | `process.view` |
| POST | `/api/processes/{pid}/kill` | `process.stop` |
| GET | `/api/gpu`、`/api/gpu/processes` | `gpu.view` |
| GET | `/api/gpu/admin`、`PUT /api/gpu/admin/{index}` | `gpu.manage` |
| POST | `/api/gpu/processes/{pid}/kill` | `gpu.task.stop` |
| GET | `/api/terminal/sessions` | `terminal.use` |
| WS | `/ws/stream?serverId=`、`/ws/terminal?serverId=` | JWT（Cookie 或 `?token=`） |

## GPU 申请

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/applications/eligibility?serverId=` | `application.create` | 是否可申请、下次可申请时间、可选 GPU |
| GET | `/api/applications/overview` | `application.create` | 我的 GPU 总览（当前/待审核/统计，跨服务器） |
| GET | `/api/applications?scope=mine\|pending\|all&page=1&pageSize=10&serverId=` | 对应权限 | 分页申请列表，返回 `total/page/pages/pageSize` |
| POST | `/api/applications` | `application.create` | 提交申请（`serverId` 与 `gpuIndex` 必填，必须为具体服务器上的具体 GPU） |
| POST | `/api/applications/{id}/withdraw` | 本人 | 撤销待审核申请，记录撤销时间 |
| POST | `/api/applications/{id}/release` | 本人 / `application.review` | 释放已通过申请的剩余时段，记录释放时间 |
| POST | `/api/applications/{id}/cancel` | 本人 / `application.review` | 兼容别名：待审核→撤销，已通过→释放 |
| POST | `/api/applications/{id}/review` | `application.review` | `{decision: approve\|reject, comment}` |
| DELETE | `/api/applications/{id}` | `application.delete` | 删除申请记录（默认仅管理员），占用的时段立即释放 |
| GET | `/api/applications/timeline?serverId=&days=14` | 申请相关权限 | 时间轴数据 |
| GET | `/api/applications/free-slots?serverId=&gpuIndex=&days=14` | 申请相关权限 | 指定 GPU 的空闲时段 |

## 用户、角色与配置

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| GET | `/api/users` | `user.manage` |
| POST | `/api/users`、`PUT /api/users/{id}`、`DELETE /api/users/{id}` | `user.manage` |
| POST | `/api/users/{id}/password` | `user.manage` |
| GET | `/api/roles`、`/api/permissions` | `user.manage` 或 `role.manage` |
| POST/PUT/DELETE | `/api/roles`、`/api/roles/{id}`、`/api/roles/{id}/permissions` | `role.manage` |
| GET | `/api/config` | `config.manage` |
| GET | `/api/config/system` | `config.manage` |
| PUT | `/api/config/{key}` | `config.manage` |

## WebSocket 协议

```jsonc
// /ws/stream  服务端 → 客户端
{ "type": "history",  "data": [ /* HistoryPoint[] */ ] }
{ "type": "snapshot", "data": { /* Snapshot */ } }

// /ws/terminal  客户端 → 服务端
{ "type": "input",  "data": "ls -al\r" }
{ "type": "resize", "cols": 120, "rows": 40 }
{ "type": "ping" }

// /ws/terminal  服务端 → 客户端
{ "type": "session", "data": { "id": "...", "command": "/bin/bash -l", "cwd": "/", "cols": 120, "rows": 40, "serverId": 1 } }
{ "type": "exit",    "code": 0 }
{ "type": "error",   "message": "..." }
// 其余为二进制帧，直接写入 xterm.js
```

令牌只接受 HttpOnly Cookie 或 `Authorization: Bearer`（WebSocket 额外支持 `?token=`），不接受普通 REST 接口的 URL 查询参数，避免日志与 Referer 泄漏。

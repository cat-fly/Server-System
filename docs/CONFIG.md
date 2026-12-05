# 配置与权限

配置分两层：**环境变量**只影响首次初始化与基础设施；**运行时配置**存入数据库，可在「配置管理」页面修改，保存后即时生效、无需重启。

## 运行时配置项

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| `monitor.refresh_interval` | 2 秒 | 指标采样与实时推送间隔 |
| `monitor.process_interval` | 5 秒 | 进程全表扫描间隔 |
| `monitor.history_size` | 900 | 服务端历史采样点数（修改后立即裁剪历史缓冲，前端曲线容量同步跟随） |
| `monitor.top_processes` | 30 | 快照携带的进程数量 |
| `feature.terminal_enabled` | true | 是否允许打开 Web 终端 |
| `feature.terminal_max_sessions` | 16 | 终端会话上限 |
| `feature.allow_process_control` | true | 是否允许终止进程 / GPU 任务 |
| `feature.allow_view_without_gpu` | true | 是否允许未使用 GPU 时查看服务器状态；关闭后仅当前持有已通过 GPU 申请的用户可查看看板/GPU/进程/终端，内置管理员始终不受限 |
| `auth.session_ttl_minutes` | 720 | JWT 有效期（分钟） |
| `auth.password_min_length` | 8 | 密码最小长度 |
| `gpu.application_enabled` | true | 是否接受新的 GPU 申请 |
| `gpu.application_max_days` | 7 | 单次申请最长天数 |
| `gpu.application_auto_approve` | false | 开启后新提交的 GPU 申请自动审核通过，关闭则需管理员审核 |
| `gpu.allow_multi_server` | true | 是否允许同一用户在不同服务器上同时持有申请；关闭后任意时刻只能有一台服务器上的申请 |
| `gpu.allow_multi_gpu_same_server` | false | 是否允许同一用户在同一台服务器上同时申请多张 GPU（同一张卡仍不可时间重叠） |
| `ui.application_page_size` | 10 | 申请记录默认每页条数（5-100） |
| `ui.gpu_application_notice` | 见下方 | 点击申请时展示的 GPU 使用须知，留空则跳过 |

默认使用须知：

```
1、已被占用的时间段不可申请
2、释放资源前请关闭任务进程
3、申请时间段结束前请关闭任务进程（避免误杀导致数据丢失）
```

「配置管理」页面底部还会展示部署级参数（监听地址、数据目录、数据库连接串、宿主机挂载、Shell、`nvidia-smi` 路径等），这些只能通过环境变量修改、重启容器后生效。

## 环境变量

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SSM_HOST` | `0.0.0.0` | 监听地址 |
| `SSM_PORT` | `8000` | 监听端口 |
| `SSM_DATA_DIR` | `/data`（容器）/ `backend/data`（本地） | 数据目录 |
| `SSM_DATABASE_URL` | `sqlite:///<data>/server_system.db` | 数据库连接串（可换成 PostgreSQL 等） |
| `SSM_ADMIN_ACCOUNT` | `admin` | 初始管理员账号 |
| `SSM_ADMIN_PASSWORD` | `admin123` | 初始管理员密码 |
| `SSM_ADMIN_NAME` / `SSM_ADMIN_EMAIL` | 系统管理员 / admin@example.com | 初始管理员资料 |
| `SSM_SECRET_KEY` | 自动生成并持久化 | JWT 签名密钥 |
| `SSM_SESSION_TTL` | `43200` | 初始登录有效期（秒） |
| `SSM_REFRESH_INTERVAL` | `2` | 初始采样间隔（秒，最小 0.5） |
| `SSM_PROCESS_INTERVAL` | `5` | 初始进程扫描间隔（秒） |
| `SSM_HISTORY_SIZE` | `900` | 初始历史采样点数 |
| `SSM_TOP_PROCESSES` | `30` | 初始 Top 进程数 |
| `SSM_HOST_ROOT` | 自动探测 `/host` | 宿主机根目录挂载点 |
| `SSM_SHELL` | `/bin/bash` | 终端 Shell |
| `SSM_TERMINAL_ENABLED` | `true` | 初始是否启用终端 |
| `SSM_TERMINAL_MAX_SESSIONS` | `16` | 终端会话上限 |
| `SSM_ALLOW_PROCESS_CONTROL` | `true` | 初始是否允许终止进程 |
| `SSM_NVIDIA_SMI` | 自动查找 | `nvidia-smi` 路径 |
| `SSM_CORS_ORIGINS` | 空 | 逗号分隔的跨域白名单 |
| `SSM_STATIC_DIR` | `backend/static` | 前端静态资源目录 |

## 权限清单

权限模型为「用户 → 角色 → 权限」，角色权限可在界面自由勾选。分配角色或创建/编辑角色时，只能授予自己已拥有的权限，避免低权限管理员提权。

内置角色默认权限：

| 角色 | 默认权限 |
| --- | --- |
| 只读用户 `readonly` | `dashboard.view` + 全部看板模块 |
| 普通用户 `user` | 全部看板模块、`gpu.view` + 全部 GPU 模块、`application.create` |
| 管理员 `admin` | 全部权限（固定，不可裁剪） |

全部权限项：

| 分组 | 权限 |
| --- | --- |
| 页面 | `dashboard.view`、`gpu.view`、`process.view`、`terminal.use`、`application.create`、`application.review`、`application.delete`、`application.view.all`、`user.manage`、`role.manage`、`config.manage`、`server.manage` |
| 看板模块 | `dashboard.cpu`、`dashboard.memory`、`dashboard.disk`、`dashboard.network`、`dashboard.system`、`dashboard.processes` |
| GPU 模块 | `gpu.detail`、`gpu.history`、`gpu.tasks`、`gpu.task.stop`、`gpu.manage` |
| 系统操作 | `process.stop` |

> 关闭 `feature.allow_view_without_gpu` 后，未处于 GPU 使用时段（申请已通过且当前时间在起止时间内）的普通用户看不到服务器看板、GPU 看板、进程与终端入口，仅保留 GPU 申请 / 我的 GPU / GPU 排期；对应单页接口同样返回 403，无法绕过。

## 用户偏好（prefs）

- 界面偏好按用户隔离存储（`users.prefs` 字段，JSON 对象），通过 `PUT /api/auth/prefs` 合并保存（值为 `null` 表示删除该项），并随 `/api/auth/status`、`/api/auth/login` 等会话接口返回
- 已接入的偏好：GPU 排期窗口与「仅看我的」、GPU 申请页签 / 时间轴天数 / 每页条数、进程管理排序 / Top 数量 / 自动刷新、GPU 看板任务筛选
- 偏好只影响当前用户，换设备或重新登录后依然生效

## 安全策略

- 密码使用 bcrypt 哈希；修改/重置密码会提升 `password_version`，旧令牌立即失效
- 强密码策略：长度不低于 `auth.password_min_length`，且必须同时包含数字、英文字母与特殊符号（如 `!@#$%^&*`）；创建用户、重置密码、个人中心修改密码均按同一规则校验
- 登录失败次数限制（5 分钟内 8 次）与登录日志
- SSH 密码使用服务端密钥派生的 **Fernet** 密钥加密存储，接口只返回 `hasPassword`，任何接口都不会回显明文
- 安全响应头：CSP、X-Frame-Options、X-Content-Type-Options、Referrer-Policy、Permissions-Policy；HTTPS 下自动附加 HSTS；API 响应 `Cache-Control: no-store`

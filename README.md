# Server System · 多服务器监控与 GPU 管理平台

通过 Docker 部署的运维平台：接入多台服务器后统一查看**实时状态看板**、管理每台机器上的**多张 GPU**、处理 **GPU 使用申请与审批**，并提供 **RBAC 权限体系**、**可视化配置管理**与 **Web 终端**。

- 后端：Python 3.11 + FastAPI + SQLAlchemy(SQLite) + Paramiko
- 前端：React 18 + TypeScript + Vite + xterm.js（自绘 SVG 图表，无重型图表依赖）
- 采集：SSH 上传仅依赖 Python3 标准库的采集脚本，或直接纳管本机；被管服务器无需安装 Agent
- 认证：账号密码登录 + JWT（HttpOnly Cookie / Bearer 双支持）

---

## 分支说明：master 与 master-v2

仓库有两个分支，**`master-v2` 是当前主线，新部署请使用它**。GitHub 默认分支已设为 `master-v2`（Gitee 默认分支仍是 `master`，克隆后请手动切换）。

| | `master` | `master-v2` |
| --- | --- | --- |
| 版本 | v2.0.0 | v3.0.0 |
| 定位 | 单机版：只监控容器所在的那台宿主机 | 多服务器版：统一纳管任意数量机器 |
| 采集方式 | 容器内 `psutil` + `nvidia-smi`，需挂载宿主机 `/proc`、`--gpus all` | SSH 上传采集脚本到目标机器执行；或「本机接入」以子进程执行同一份脚本 |
| 容器权限 | `privileged: true`、`pid: "host"`、`userns_mode: "host"` | 无需特权配置 |
| Web 终端 | 容器内 PTY + 「宿主机终端」（`nsenter`，等同 root 登录） | SSH 终端 / 本机 PTY，会话持久化（刷新后 30 分钟内自动附加并回放）；已移除宿主机终端 |
| GPU 申请 | 全局单一 GPU 池，不区分机器 | 按服务器隔离，并发规则可配置（跨服务器 / 同服务器多卡） |
| 数据卷 | `server-data`（名称随项目目录变化） | `server-system-data`（固定，重建不丢数据） |
| 状态 | 已归档，不再更新 | 开发主线，持续迭代 |

`master-v2` 在 `master` 之上多 5 个提交，主要变化：新增 SSH 传输层与采集脚本（`ssh.py`、`agent_script.py`）、按服务器的采样服务（`remote_metrics.py`）、服务器管理接口与页面（`routers/servers.py`、`ServersPage.tsx`）；移除单机版的 `collectors.py`、`metrics.py`。

> 从 `master` 升级到 `master-v2` 时，数据卷名从 `server-data` 变为固定的 `server-system-data`，**必须先迁移卷**，否则新容器挂载空卷、看起来像数据丢失。步骤见 [docs/DEPLOY.md](docs/DEPLOY.md#旧部署升级前必须迁移卷名)。

---

## 功能

| 模块 | 能力 |
| --- | --- |
| 服务器管理 | SSH 接入或本机接入；一键测试连接（返回主机名、UID、python3 版本、`nvidia-smi` 可用性、GPU 数量）；启用/停用；顶栏服务器选择器记住上次选择；SSH 密码 Fernet 加密存储，接口只返回 `hasPassword` |
| 服务器看板 | CPU（总/每核热力条、用户内核空闲分解、频率、1/5/15 分钟负载、上下文切换与中断）、内存与 Swap、磁盘（分区容量 + 设备吞吐与 IOPS）、网络（每网卡速率、连接状态分布、监听端口、IP/MAC）、系统信息、Top N 进程 |
| 历史趋势 | 所有趋势图带历史回放，服务端保留最近 N 个采样点（默认 900），悬停查看任意时刻精确值 |
| GPU 状态 | 逐卡展示名称/UUID/PCI/驱动/CUDA/序列号、算力与显存带宽、编解码器、显存用量、功耗与上限、频率、温度风扇、PCIe 链路、ECC、计算模式 |
| GPU 任务 | 任务列表含 PID、所属 GPU、用户、显存、CPU/RSS、完整命令行；点击任务行弹窗查看详情（含完整命令行，可直接跳转停止确认）；Python 任务自动识别并可单独筛选；终止需二次确认，可选 SIGTERM/SIGKILL 与是否终止子进程 |
| GPU 申请 | 必须指定服务器上的具体 GPU；日期时间选择器 + 快捷时长；申请资格卡片；使用须知确认（内容可配）；管理员审核或自动审核；待审核可撤销、已通过可提前释放；管理员可删除申请记录；状态含待审核/已通过/已驳回/已撤销/已释放/已到期 |
| 我的 GPU | 当前使用中的卡与实时指标、剩余时间倒计时、使用进度、一键释放；累计获批时长与近 30 天统计；最近 3 条申请记录 |
| GPU 排期 | 按显卡展示占用时间轴，7/14/30/60 天窗口，支持单卡筛选与仅看我的；已通过为实线、待审核为虚线；底部排期一览按时间顺序列出使用中 / 即将开始 / 待审核的申请 |
| GPU 管理 | 管理员逐卡控制「是否在看板显示」与「是否允许申请」，两个开关独立生效 |
| 权限体系 | 用户 → 角色 → 权限；看板与 GPU 按模块细分鉴权；只能授予自己已有的权限（防提权）；内置 `readonly` / `user` / `admin` |
| 用户管理 | 创建/停用/删除用户、分配角色、重置密码（可一键随机生成 16 位强密码并自动复制）；保护性约束（不能删自己、至少保留一个启用的管理员） |
| 配置管理 | 采样间隔、进程扫描间隔、历史点数、功能开关、申请规则、分页条数、使用须知等全部可在界面修改，保存即时生效 |
| Web 终端 | 多标签会话，窗口尺寸自动同步，断线重连；Ctrl+C 复制选区 / Ctrl+V 粘贴 / Ctrl+Z 撤销输入；刷新后未激活标签的会话保留在服务端（显示为待恢复），点击即恢复并回放输出；需 `terminal.use` 权限且 `feature.terminal_enabled` 开启 |
| 个人中心 | 修改用户名/账号/邮箱/密码（成功后自动续签当前会话，其它设备失效），查看角色、权限清单与最后登录时间 |
| 用户偏好 | 排期窗口、筛选项、每页条数等界面偏好按用户隔离存储在服务端，刷新或重新登录后依然生效 |

完整权限项、配置项与环境变量见 [docs/CONFIG.md](docs/CONFIG.md)。

---

## 界面预览

截图中的服务器名称、内网 IP、主机名等已做打码处理。

### 服务器看板

CPU / 内存 / 磁盘 / 网络实时指标，趋势图带历史回放。

![服务器看板](docs/images/dashboard.png)

### GPU 看板

单卡算力、显存、频率、功耗与健康信息，多卡可切换。

![GPU 看板](docs/images/gpu.png)

### GPU 排期

按显卡展示占用时间轴，已通过为实线、待审核为虚线。

![GPU 排期](docs/images/schedule.png)

### 我的 GPU

使用中心：剩余时间倒计时、累计获批时长与最近申请记录。

![我的 GPU](docs/images/my-gpu.png)

### Web 终端

多标签会话，支持 SSH 与本机两种连接，断线重连并回放输出。

![Web 终端](docs/images/terminal.png)

---

## 快速开始（Docker）

前置要求：

1. 宿主机已安装 Docker Engine 与 Docker Compose v2
2. 被监控的服务器可通过 SSH 登录（用「本机接入」则不需要）
3. 如需 GPU 指标，被监控服务器需已安装 NVIDIA 驱动（提供 `nvidia-smi`）

```bash
git clone -b master-v2 https://github.com/cat-fly/Server-System.git
cd Server-System
cp .env.example .env
# 编辑 .env，至少修改 SSM_ADMIN_PASSWORD
docker compose up -d --build
```

打开 <http://服务器IP:8000>，用 `.env` 中的管理员账号登录（默认 `admin`，密码为 `SSM_ADMIN_PASSWORD`；未配置时为 `admin123`）。

> **首次登录后请立即在「个人中心」修改密码。** 管理员账号只在数据库为空时创建，之后修改 `SSM_ADMIN_PASSWORD` 不会覆盖已有账号。

常用运维命令：

```bash
docker compose logs -f server-system    # 查看日志
docker compose restart server-system    # 重启
docker compose down                     # 停止并删除容器（数据卷保留）
docker compose up -d --build            # 代码更新后重新构建
```

数据持久化、备份恢复、升级与迁移到新服务器见 [docs/DEPLOY.md](docs/DEPLOY.md)。

---

## 接入服务器

1. 用管理员账号登录（内置 `admin` 自动拥有 `server.manage`）
2. 进入「系统 → 服务器管理」→「添加服务器」，选择**连接方式**：
   - **SSH 接入**：填写 IP / 端口（默认 22）/ 用户名 / 密码。建议 `root`，或具备免密 `sudo -n` 的账号，否则无法读取和终止其它用户的进程。密码加密存储，编辑时留空表示不修改
   - **本机接入**：直接纳管运行本服务的这台机器，不需要 IP、账号、密码，也不需要 sshd。依赖 `/proc`，仅支持 Linux 部署环境（Docker 部署即满足），同一时刻只能添加一台
3. 勾选「创建后立即测试连接」，保存后即可看到连接结果与识别到的 GPU 数量
4. 顶栏切换到该服务器，即可查看看板、GPU、进程与终端
5. 每台服务器的 GPU 开关（看板显示 / 允许申请）相互独立，申请与排期也按服务器隔离

> 想给普通用户开放「服务器管理」入口，在「角色权限」中为其勾选 `server.manage`。

---

## 常见问题

**忘记管理员密码**
不要直接删数据库（会清空全部数据）。停止服务后用 SQLite 客户端把 `users.password_hash` 替换为新的 bcrypt 哈希，或临时把 `SSM_DATA_DIR` 指向空目录完成初始化后再迁移。

**看板显示「无 GPU」**
先确认顶栏选中的服务器正确，再到「服务器管理」点「测试连接」；返回 `nvidiaSmi: null` 说明该机器未装驱动或 `nvidia-smi` 不在 PATH。

**添加服务器后一直连接失败**
检查系统容器到目标机器的 SSH 是否可达、密码认证是否正确，错误信息显示在服务器列表「状态」列。目标机器必须装有 `python3`（采集脚本运行时依赖）。

**GPU 任务停不掉 / 提示权限不足**
需要同时满足：当前角色有 `gpu.task.stop`、配置 `feature.allow_process_control` 开启、该机器的 SSH 账号是 root 或具备免密 `sudo`。非 root 且无免密 sudo 时只能终止该账号自己的进程。

**无法提交 GPU 申请**
依次检查 `gpu.application_enabled` 是否开启、是否已有待审核申请、上次申请是否尚未到期、所选时段是否与已通过申请冲突。页面顶部会显示具体原因与「可再次申请时间」。

**改了配置没生效**
采样间隔、进程间隔、功能开关、申请规则均即时生效，`history_size` 会立即裁剪历史缓冲；浏览器仍显示旧值时刷新页面即可。

---

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 采集架构（SSH / 本机）、目录结构、模块职责、本地开发与生产构建 |
| [docs/CONFIG.md](docs/CONFIG.md) | 运行时配置项、环境变量、权限清单与内置角色、安全策略 |
| [docs/DEPLOY.md](docs/DEPLOY.md) | 数据持久化、卷名迁移、备份恢复、升级流程、迁移到新服务器 |
| [docs/API.md](docs/API.md) | REST 接口与权限要求、WebSocket 协议 |

# Server System · 服务器状态监控与管理

一套通过 Docker 打包部署的**多服务器**运维平台：在系统中配置多台服务器的 hostname / IP / SSH 账号密码后，即可统一查看各机器的**实时状态看板**、管理每台机器上的**多张 GPU**、处理 **GPU 使用申请与审批**，并具备 **RBAC 用户权限体系**、**可视化配置管理**与基于 SSH 的 **Web 终端**。

- 后端：Python 3.11 + FastAPI + SQLAlchemy(SQLite) + Paramiko（SSH 采集）
- 前端：React 18 + TypeScript + Vite + xterm.js（自绘 SVG 图表，无重型图表依赖）
- 采集：SSH 直连各服务器，上传仅依赖 Python3 标准库的采集脚本；无需在被管服务器上安装 Agent
- 认证：账号密码登录 + JWT（HttpOnly Cookie / Bearer 双支持）
- 部署：多阶段 Dockerfile（Node 构建前端 → Python 运行时），`docker compose` 一键启动

---

## 功能

### 0. 多服务器管理
系统本身可以独立部署在任意一台机器上（不要求安装 GPU 或 nvidia-smi），通过「服务器管理」页面接入其它服务器：

- 每台服务器保存 **名称、hostname、IP、SSH 端口、SSH 用户名、SSH 密码**，可随时启用/停用
- 支持**本机接入**：选择「本机接入」即可把运行本服务的机器纳入管理，无需 SSH 账号与 sshd，指标/进程/GPU/终端均在本机直接执行（仅 Linux，最多一台）
- 支持接入**任意数量**的服务器；每台服务器可拥有**任意数量**的 GPU，GPU 编号在该服务器内唯一
- 采集方式：SSH 服务器通过 SSH 登录目标机器，自动上传自包含采集脚本 `/tmp/ssm-agent.py`（仅用 Python3 标准库），按刷新间隔读取 `/proc` 与 `nvidia-smi`；本机服务器直接以子进程执行同一份脚本
- 添加/编辑后可一键**测试连接**：返回主机名、登录 UID、python3 路径与版本、nvidia-smi 是否可用、检测到的 GPU 数量
- 顶栏提供**服务器选择器**（记住上次选择），服务器看板、GPU 看板、进程管理、终端、GPU 申请、GPU 排期、GPU 管理都作用于当前选中的服务器
- 各页面标题处显示当前服务器名称与在线状态徽标；服务器掉线时页面会给出明确错误与重试入口，而不是空白或反复弹提示
- **GPU 申请记录 / 我的 GPU 跨服务器汇总**（表格带「服务器」列）；提交申请与查看排期始终作用于当前选中的服务器，其中的 GPU 编号也只在该服务器内有效
- GPU 看板提供**多卡选择卡片**：一屏显示当前服务器每张卡的算力、显存与温度，点击即可切换详情；GPU 管理页可直接切换服务器
- SSH 密码使用服务端密钥派生的 **Fernet** 密钥加密存储，接口只返回 `hasPassword`，任何接口都不会回显明文
- 每台服务器有独立的连接复用（持久 SSH 连接 + 自动重连）、采样循环、历史趋势与订阅者，单台机器掉线不影响其它机器
- 目标机器要求：Linux + `python3`；GPU 监控需要 `nvidia-smi`（缺失时 GPU 功能自动降级，服务器看板仍可用）；建议使用 root 或具备免密 `sudo -n` 的账号，否则无法读取/终止其它用户的进程

### 1. 服务器看板
| 分类 | 指标 |
| --- | --- |
| 系统 | 主机名、FQDN、发行版、内核、架构、启动时间、运行时长、登录用户、进程总数 |
| CPU | 总使用率、每核心使用率热力条、用户/内核/空闲/iowait/中断/steal 分解、实时频率、1/5/15 分钟负载、上下文切换、中断、软中断、系统调用 |
| 内存 | 总量/已用/可用/百分比、buffers/cached/slab/shared、Swap 使用率与换入换出速率 |
| 磁盘 | 每个挂载点的容量与使用率、每块设备的读写吞吐与 IOPS |
| 网络 | 每网卡收发速率、包速率、错误/丢包累计、MTU、速率、UP/DOWN、IP/MAC；全局连接数与状态分布、监听端口数 |
| 进程 | Top N 进程（CPU、内存、RSS、线程、用户、状态、命令行） |

所有趋势图带**历史回放**：服务端保留最近 N 个采样点（默认 900），页面打开即显示曲线；鼠标悬停可查看任意时刻的精确数值与时间戳。

> 配置管理中的 `feature.allow_view_without_gpu` 关闭后，未处于 GPU 使用时段（申请已通过且当前时间在起止时间内）的普通用户将看不到服务器看板、GPU 看板、进程与终端等状态入口，仅保留 GPU 申请 / 我的 GPU / GPU 排期；单页接口同样会返回 403，无法绕过。内置管理员不受此限制。

服务器看板只展示服务器自身状态，**不包含 GPU 概览与 GPU 趋势**，GPU 状态统一在「GPU 看板」中查看；温度模块已从服务器看板移除。

看板按模块做 **RBAC 权限控制**：CPU、内存、磁盘、网络、系统信息、Top 进程分别对应 `dashboard.cpu` / `dashboard.memory` / `dashboard.disk` / `dashboard.network` / `dashboard.system` / `dashboard.processes`，角色没有的模块不会渲染。

### 2. GPU 状态管理
- 逐卡展示：名称、UUID、PCI 总线、驱动/CUDA/VBIOS、序列号、P-State
- 利用率：算力、显存带宽、编码器、解码器；显存总量/已用/空闲、显存温度
- 功耗：实时功耗、默认/最小/最大/强制上限；频率：Graphics / SM / 显存
- 温度、风扇、PCIe 链路、ECC、计算模式、持久模式、编码器会话等健康信息
- **GPU 任务列表**：PID、所属 GPU、进程名、用户、显存、主机 CPU/RSS、线程、状态、启动时间、完整命令行
- **Python 任务单独展示**：按 `python` / `python3.x` / `pypy` 自动识别并打标，列表上方可一键筛选「全部 / Python / 其他」
- **停止任务**：二次确认弹窗（展示完整进程信息）→ 选择「优雅终止 SIGTERM」或「强制终止 SIGKILL」→ 可选终止子进程 → 再次点击确认才执行
- GPU 看板同样按模块鉴权：设备详情 `gpu.detail`、趋势图表 `gpu.history`、任务列表 `gpu.tasks`；停止任务另需 `gpu.task.stop`

### 3. GPU 使用申请
GPU 分组下提供四个页面：**GPU 申请**（提交/记录/审核）、**我的 GPU**（使用中心）、**GPU 排期**（占用时间轴）、**GPU 管理**（管理员按卡控制显示与申请开关）。

- 普通用户可提交申请：**必须选择具体一张 GPU**（不再支持「任意 GPU」）、通过**日期选择器 + 时间选择器**设置起止时间、填写用途说明
- 申请页顶部展示**申请资格卡片**（是否可申请、单次上限、待审核数、可选显卡），表单带**三步引导**（使用须知 → 填写申请 → 等待审核）与**快捷时长**（1/4/12 小时、1 天、N 天，N 为当前最大申请天数）
- 每条申请记录展示完整时间节点：**申请时间**、**审核时间**、计划使用时段；审核弹窗同样展示申请/审核节点
- **我的 GPU**：展示当前使用中的 GPU、实时算力/显存/温度/功耗、剩余时间倒计时、使用进度、审核信息；支持一键释放资源、查看 GPU 任务、撤销待审核申请；并统计累计获批时长、近 30 天使用时长、申请次数与下次可申请时间
- **GPU 排期**：按显卡展示占用时间轴，支持 7/14/30/60 天窗口、单卡筛选、仅看我的；显示每张卡的空闲比例，点击色块查看申请详情
- **GPU 管理**（需 `gpu.manage`）：逐卡控制**是否在 GPU 看板显示**与**是否允许用户申请**，两个开关独立生效；关闭显示后该卡从看板、实时图表与 GPU 任务列表隐藏，关闭申请后该卡从申请表单、空闲时段与排期可选显卡中移除，已有申请不受影响
- **单次申请最长 N 天**（默认 7 天，可由管理员在配置管理中修改）
- **并发申请规则（可在配置管理中调整）**：
  - `gpu.allow_multi_server`（默认开启）：同一用户可在**不同服务器**上同时申请并使用 GPU；关闭后任意时刻只能在一台服务器上持有申请（待审核或使用中）
  - `gpu.allow_multi_gpu_same_server`（默认关闭）：关闭时同一台服务器同一时间只保留一条申请；开启后同一用户可在同一台服务器上同时申请多张**不同**的 GPU。无论开关如何，**同一张 GPU 上同一用户只能有一条未结束的申请**（待审核或使用中），结束或释放后才能再次申请
- 指定 GPU 的申请会与其它用户**已通过**的占用做冲突校验
- 管理员审核：通过 / 驳回（可填写审核意见）；通过时再次校验冲突
- **自动审核**：配置管理中的 `gpu.application_auto_approve` 开启后，新提交的申请立即自动通过（审核人显示「系统自动审核」），无需管理员处理；关闭后恢复为人工审核。申请页会同步提示当前审核方式
- **待审核申请可撤销**：申请人可自行撤销，撤销后立即释放名额，可重新提交
- **已通过申请可主动释放资源**：用户可提前释放剩余时段，释放后立即允许提交下一次申请，状态记为「已释放」
- **可视化时间轴**：已通过（实线）与待审核（虚线），我的申请高亮显示
- **申请记录分页**：默认每页条数可在配置管理中修改，页面也可临时切换 10/20/50/100 条
- **使用须知确认**：点击「申请使用 GPU」先弹出使用须知，必须勾选确认后才能填写申请表；须知内容可在配置管理中修改
- 状态：待审核 / 已通过 / 已驳回 / 已撤销 / 已释放 / 已到期（到期自动计算）

### 4. 认证与授权（RBAC）
- 登录页使用**账号 + 密码**，成功后签发 **JWT**（HS256，HttpOnly Cookie，也支持 `Authorization: Bearer`）
- 密码使用 bcrypt 哈希；修改/重置密码会提升 `password_version`，旧令牌立即失效
- **强密码策略**：密码长度不低于配置项 `auth.password_min_length`（默认 8），且必须同时包含数字、英文字母与特殊符号（如 `!@#$%^&*`）；创建用户、重置密码、个人中心修改密码均按同一规则校验
- 登录失败次数限制（5 分钟内 8 次）与登录日志
- 权限模型：用户 → 角色 → 权限；角色权限可在界面自由勾选
- **防越权**：分配角色、创建/编辑角色时，只能授予自己已拥有的权限，避免低权限管理员提权
- **令牌安全**：仅接受 HttpOnly Cookie 或 `Authorization: Bearer`，不接受 URL 查询参数中的令牌（避免日志/Referer 泄漏）
- **安全响应头**：CSP、X-Frame-Options、X-Content-Type-Options、Referrer-Policy、Permissions-Policy；HTTPS 下自动附加 HSTS；API 响应 `Cache-Control: no-store`
- 内置角色默认权限：

| 角色 | 默认权限 |
| --- | --- |
| 只读用户 `readonly` | `dashboard.view` + 全部看板模块 |
| 普通用户 `user` | 全部看板模块、`gpu.view` + 全部 GPU 模块、`application.create` |
| 管理员 `admin` | 全部权限（固定，不可裁剪） |

页面权限：`dashboard.view`、`gpu.view`、`process.view`、`terminal.use`、`application.create`、`application.review`、`application.view.all`、`user.manage`、`role.manage`、`config.manage`

看板模块权限：`dashboard.cpu`、`dashboard.memory`、`dashboard.disk`、`dashboard.network`、`dashboard.system`、`dashboard.processes`

GPU 模块权限：`gpu.detail`、`gpu.history`、`gpu.tasks`、`gpu.task.stop`、`gpu.manage`；系统操作权限：`process.stop`

### 5. 用户管理
- 管理员创建用户、分配角色、启用/停用、删除、重置密码
- 新建用户与重置密码均可一键「随机生成」（默认 16 位，自动满足强密码要求），生成后自动复制并展示，便于转交用户
- 系统保护：不能删除/停用自己，不能移除自己角色的「角色管理」权限，至少保留一个启用的管理员
- 角色管理：新建自定义角色、编辑名称/描述、勾选权限矩阵、删除未被使用的自定义角色

### 6. 配置管理
所有可调参数存入数据库并可在界面修改，保存后即时生效（无需重启）：

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| `monitor.refresh_interval` | 2 秒 | 指标采样与实时推送间隔 |
| `monitor.process_interval` | 5 秒 | 进程全表扫描间隔 |
| `monitor.history_size` | 900 | 服务端历史采样点数 |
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

页面底部还会展示部署级参数（监听地址、数据目录、数据库连接串、宿主机挂载、Shell、`nvidia-smi` 路径等），这些通过环境变量配置、重启容器后生效，便于运维核对。

### 7. 个人中心
- 修改用户名、登录账号、邮箱
- 修改密码（校验当前密码；成功后自动续签当前会话，其它设备登录失效）
- 查看角色、账号状态、权限清单、最后登录时间

### 8. Web 终端
- 基于 SSH 直接登录「服务器管理」中当前选中的服务器，使用的是该服务器配置的账号
- 多标签会话，窗口尺寸自动同步（`resize_pty`），断线重连
- 会话在页面切换或刷新后保留 30 分钟，重新进入会自动附加并回放输出（滚动缓冲 512KB）；关闭标签页才会真正结束 shell
- 需 `terminal.use` 权限，且 `feature.terminal_enabled` 开启

> 早期版本提供的「宿主机终端（nsenter 进入容器所在宿主机）」已在多服务器架构中移除：容器不再需要 `privileged` / `pid: host` / `userns_mode` 等特权配置，所有机器的管理统一通过 SSH 完成。

---

## 多服务器接入步骤

1. 用管理员账号登录系统（内置 `admin` 角色自动拥有 `server.manage` 权限）
2. 进入「系统 → 服务器管理」，点击「添加服务器」，先选择**连接方式**：
   - **SSH 接入**：远程服务器，填写 IP / 端口 / 账号 / 密码（见下表）
   - **本机接入**：直接纳管运行本服务的这台机器，不需要 IP、账号或密码，也不需要部署 sshd

   | 字段 | 说明 |
   | --- | --- |
   | 服务器名称 | 界面展示用的唯一名称，例如 `gpu-node-1` |
   | 连接方式 | SSH 接入 / 本机接入 |
   | 主机名 | 选填，留空时使用测试连接获取到的 hostname |
   | IP / 域名 | 系统连接该服务器使用的地址（本机接入不需要） |
   | SSH 端口 | 默认 22（本机接入不需要） |
   | SSH 用户名 | 建议 `root`，或具备免密 `sudo -n` 的账号（本机接入不需要） |
   | SSH 密码 | 加密存储，编辑时留空表示不修改（本机接入不需要） |
   | 启用状态 | 停用后不再采集该服务器，但配置与申请记录保留 |
3. 勾选「创建后立即测试连接」（本机接入为「检测本机环境」），保存后即可看到连接结果与识别到的 GPU 数量
4. 顶栏选择该服务器，即可查看看板、GPU、进程与终端；GPU 管理页可逐卡控制「看板显示 / 允许申请」
5. 每台服务器的 GPU 设置（可见性、是否开放申请）相互独立，申请与排期也按服务器隔离

> **本机接入**：采集脚本以子进程方式在本机执行，指标 / 进程 / GPU 与终端全部本地完成，无需 SSH 账号；同一时刻只能添加一台本机服务器。该模式依赖 `/proc`，仅支持 Linux 部署环境（Docker 部署即满足）。
>
> 系统自身就部署在需要监控的机器上时，优先用「本机接入」；若坚持用 SSH 方式，需要填本机 IP 并确保 sshd 可登录。
>
> 想给普通用户开放「服务器管理」入口，可在「角色权限」中为其勾选 `server.manage`（添加/编辑/删除服务器并测试 SSH 连接）。

---

## 快速开始（Docker）

前置要求：
1. 宿主机已安装 Docker Engine 与 Docker Compose v2
2. 被监控的服务器可直接通过 SSH 登录（系统本身不要求 GPU 或 nvidia-smi）
3. 如需在 GPU 看板中查看指标，被监控服务器需已安装 **NVIDIA 驱动**（提供 `nvidia-smi`）

启动：
```bash
cd ServerSystem
cp .env.example .env
# 编辑 .env，至少修改 SSM_ADMIN_PASSWORD
docker compose up -d --build
```

打开 <http://服务器IP:8000>，使用 `.env` 中配置的管理员账号登录（账号默认 `admin`，密码为 `SSM_ADMIN_PASSWORD`；未配置时默认 `admin123`）。

> **首次登录后请立即在「个人中心」修改密码。**
> 管理员账号只在数据库为空时创建；之后修改 `SSM_ADMIN_PASSWORD` 不会覆盖已有账号。

常用运维命令：
```bash
docker compose logs -f server-system    # 查看日志
docker compose restart server-system    # 重启
docker compose down                     # 停止并删除容器（数据卷保留）
docker compose up -d --build            # 代码更新后重新构建
```

### 数据持久化与迁移

Compose 项目名与数据卷名已固定，重新构建、`docker compose down`、甚至把项目目录改名都不会导致“数据消失”：

| 项目 | 固定值 |
| --- | --- |
| Compose 项目名 | `server-system`（`docker-compose.yml` 顶部 `name`） |
| 数据卷 | `server-system-data`（容器内 `/data`） |

卷内存放 SQLite 数据库（含 `-wal`/`-shm`）、JWT 签名密钥，所有用户、角色、配置、申请与 GPU 开关都在其中。

> 仍禁止执行 `docker compose down -v`、`docker volume rm server-system-data`、`docker system prune --volumes`，这些会直接删除数据。

> **已有部署首次升级到本版本时必须先迁移卷名**：旧卷名由目录/项目名决定（常见为 `serversystem_server-data`），新版本固定为 `server-system-data`。否则新容器会挂载一个空卷，看起来像“数据丢失”。
> ```bash
> docker volume ls                                  # 确认旧卷名
> bash scripts/migrate-volume.sh serversystem_server-data
> ```
> 脚本会停止服务 → 复制旧卷 → 校验数据库存在 → 启动服务；确认数据正常后再删除旧卷。

**备份**（在服务器项目目录执行）：
```bash
bash scripts/backup.sh
# 产物：backups/server-system-data-<时间>.tar.gz
#       backups/server-system-data-<时间>.tar.gz.sha256
#       backups/env-<时间>.env
```
脚本会先停止服务以保证 SQLite WAL 一致，打包完成后自动启动；默认保留最近 14 份，可用 `SSM_BACKUP_KEEP` 调整。

**恢复**：
```bash
bash scripts/restore.sh backups/server-system-data-20260101-120000.tar.gz
# 自动先备份当前数据 → 清空数据卷 → 解包 → 启动服务
# 新服务器上卷不存在时会自动创建；非交互场景可追加 --yes
```

**升级流程（不丢数据）**：
1. `bash scripts/backup.sh`
2. 修改 `docker-compose.yml` 中的镜像标签并重新构建
3. `docker compose up -d`（**不要加 `-v`**）
4. 验证 `curl -fsS http://127.0.0.1:8000/api/health`、登录与申请记录
5. 若异常：把镜像标签改回旧版本，再 `docker compose up -d` 回滚

**迁移到新服务器**：
1. 旧机执行 `bash scripts/backup.sh`
2. 把整个 `backups/` 与 `.env` 复制到新机同一项目目录
3. 新机执行 `docker compose up -d` 创建空卷（或 `docker volume create server-system-data`）
4. 执行 `bash scripts/restore.sh backups/<备份文件>.tar.gz --yes`
5. 核对 `.env`（管理员密码、`SSM_SECRET_KEY` 等）后重新登录验证

> 脚本默认使用卷名 `server-system-data`，如自定义可通过 `SSM_DATA_VOLUME` 覆盖；脚本需在 Linux / WSL / Git Bash 环境执行。

### 不使用 compose
```bash
docker build -t server-system:2.0.0 .

docker run -d --name server-system \
  --restart unless-stopped \
  -p 8000:8000 \
  -e SSM_ADMIN_PASSWORD='change-me-please' \
  -e SSM_HOST_ROOT=/host \
  -e NVIDIA_VISIBLE_DEVICES=all \
  -e NVIDIA_DRIVER_CAPABILITIES=compute,utility \
  -v server-system-data:/data \
  -v /:/host:ro,rslave \
  --gpus all \
  server-system:2.0.0
```

---

## 环境变量

环境变量用于**首次初始化**与基础设施配置；运行时参数初始化后以「配置管理」页面为准。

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

---

## 容器内如何读到宿主机数据

> 多服务器模式下，指标由**各被管服务器**上的采集脚本读取本机 `/proc` 与 `nvidia-smi`，系统容器本身不再采集宿主数据。下表是容器直连宿主机（旧版单机模式）的说明，仅在使用本地回退时相关；`docker-compose.yml` 中的挂载与权限可保留，但已不是必需项。

| 数据 | 依赖 | 说明 |
| --- | --- | --- |
| CPU / 内存 / 负载 | 无需特殊配置 | `/proc/stat`、`/proc/meminfo`、`/proc/loadavg` 本身就是全机维度 |
| 进程列表、终止进程 | `pid: "host"`（仅旧版单机模式） | 共享宿主机 PID 命名空间后 PID 才与宿主机一致；多服务器模式下进程来自各服务器的 SSH 采集，无需该配置 |
| 磁盘分区容量 | `-v /:/host:ro,rslave` | 解析 `/host/proc/mounts`，`rslave` 保证子挂载可见 |
| 磁盘 IO | 无需特殊配置 | `/proc/diskstats` 不受命名空间隔离 |
| 网卡流量 / 连接数 | `-v /:/host:ro` 或 `network_mode: host` | 优先解析 `/host/proc/net/*` |
| GPU | `--gpus all` + nvidia-container-toolkit | 运行时注入 `nvidia-smi` 与驱动库 |

> 桥接网络 + 挂载 `/host` 时网卡 IP 无法获取（界面显示 MAC/MTU/速率）；需要完整网卡信息请改用 `network_mode: host`。

---

## 本地开发

```bash
# 后端（Python 3.10+）
cd backend
python -m venv .venv && . .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python run.py                                    # http://127.0.0.1:8000

# 前端（Node 18+）
cd frontend
npm install
npm run dev                                      # http://127.0.0.1:5173，/api 与 /ws 代理到 8000
```

本地数据库默认位于 `backend/data/server_system.db`，首次启动会自动建表并创建 `admin / admin123`。

生产构建（输出到 `backend/static`，由 FastAPI 直接托管）：
```bash
cd frontend && npm run build && rm -rf ../backend/static && cp -r dist ../backend/static
cd ../backend && python run.py
```

> Windows 本机开发时 Web 终端退化为管道模式（非 PTY）；Linux/Docker 内为完整 PTY。

---

## API

### 认证与个人中心
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/health` | 公开 | 健康检查 |
| GET | `/api/auth/status` | 公开 | 会话状态（未登录时 `authenticated=false`） |
| POST | `/api/auth/login` | 公开 | `{account, password}` → JWT + 设置 Cookie |
| POST | `/api/auth/logout` | 公开 | 退出登录 |
| GET | `/api/auth/me` | 登录 | 当前用户与权限 |
| PUT | `/api/auth/profile` | 登录 | 修改用户名/账号/邮箱 |
| POST | `/api/auth/password` | 登录 | 修改密码并续签会话 |

### 服务器管理
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/servers/options` | 登录 | 顶栏服务器选择器数据（id/name/hostname/ip/enabled/status/gpuCount） |
| GET | `/api/servers` | `server.manage` | 服务器完整列表（不含密码明文，仅 `hasPassword`） |
| POST | `/api/servers` | `server.manage` | 新增服务器；`test=true` 时同步测试 SSH 并返回结果 |
| PUT | `/api/servers/{id}` | `server.manage` | 修改服务器；`password` 留空表示不修改 |
| DELETE | `/api/servers/{id}` | `server.manage` | 删除服务器及其 GPU 申请记录 |
| POST | `/api/servers/{id}/test` | `server.manage` | 测试连接、上传采集脚本并返回 GPU 数量 |

### 监控与任务
> 以下接口均支持 `?serverId=` 指定服务器；省略时使用第一台启用的服务器。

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

### GPU 申请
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
| GET | `/api/applications/timeline?serverId=&days=14` | 申请相关权限 | 时间轴数据 |
| GET | `/api/applications/free-slots?serverId=&gpuIndex=&days=14` | 申请相关权限 | 指定 GPU 的空闲时段 |

### 用户、角色与配置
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

WebSocket 协议：

```jsonc
// /ws/stream  服务端 → 客户端
{ "type": "history",  "data": [ /* HistoryPoint[] */ ] }
{ "type": "snapshot", "data": { /* Snapshot */ } }

// /ws/terminal  客户端 → 服务端
{ "type": "input",  "data": "ls -al\r" }
{ "type": "resize", "cols": 120, "rows": 40 }
{ "type": "ping" }

// /ws/terminal  服务端 → 客户端
{ "type": "session", "data": { "id": "...", "command": "/bin/bash -l", "cwd": "/", "cols": 120, "rows": 40 } }
{ "type": "exit",    "code": 0 }
{ "type": "error",   "message": "..." }
// 其余为二进制帧，直接写入 xterm.js
```

---

## 目录结构

```
ServerSystem/
├── Dockerfile              多阶段构建（Node 构建前端 → Python 运行时）
├── docker-compose.yml      GPU + host 指标采集 + 数据卷
├── .env.example            全部可调参数
├── scripts/
│   ├── backup.sh          停止服务 → 打包数据卷 → 恢复服务
│   ├── restore.sh         校验 → 预备份 → 清空卷解包 → 启动
│   └── migrate-volume.sh  旧卷名 → 固定卷名的一次性迁移
├── backend/
│   ├── requirements.txt
│   ├── run.py              本地开发入口
│   └── app/
│       ├── main.py         FastAPI 应用、监控 REST、WebSocket、SPA 托管
│       ├── config.py       环境变量与基础设施配置
│       ├── db.py           SQLAlchemy 引擎 / Session / 初始化
│       ├── models.py       User / Role / Permission / Server / GpuApplication / Setting
│       ├── permissions.py  权限目录与内置角色
│       ├── seed.py         权限、角色、配置、初始管理员种子数据
│       ├── security.py     bcrypt、JWT、RBAC 依赖
│       ├── runtime_config.py 可编辑配置目录 + 缓存
│       ├── routers/        auth / users / applications / config / servers
│       ├── ssh.py          SSH 连接池、密码加解密、采集脚本上传与执行
│       ├── agent_script.py 上传到被管服务器的自包含采集脚本（仅标准库）
│       ├── remote_metrics.py 每台服务器的采样服务、历史与订阅（MetricsHub）
│       ├── gpu_settings.py 按服务器的 GPU 可见性与申请开关
│       ├── gpu.py          本地 nvidia-smi 探测（可用性展示）
│       └── terminal.py     PTY / SSH 终端会话管理
└── frontend/
    ├── package.json
    ├── vite.config.ts      开发代理 /api、/ws
    └── src/
        ├── App.tsx         布局、哈希路由、权限导航、服务器选择器、登录门禁
        ├── lib/            api 客户端、类型、格式化、权限判断
        ├── hooks/          useMetrics（WebSocket 指标流 + 断线重连）
        ├── components/     Chart / Gauge / Summary / ConfirmDialog / Toast / Icons / ui
        └── pages/          Dashboard / Gpu / Processes / Terminal / Login / Servers /
                            Applications / MyGpu / Schedule / Users / Roles / Config / Profile
```

---

## 常见问题

**忘记管理员密码**
删除数据卷中的数据库会重置全部数据（不推荐）。更安全的做法是停止服务后使用 SQLite 客户端将 `users.password_hash` 替换为新 bcrypt 哈希，或临时把 `SSM_DATA_DIR` 指向空目录完成初始化后再迁移。

**看板显示「无 GPU」**
先确认顶栏选中的服务器正确，再到「服务器管理」点击「测试连接」；返回 `nvidiaSmi: null` 说明该服务器未安装驱动或 `nvidia-smi` 不在 PATH 中。

**添加服务器后看板一直显示连接失败**
检查 IP/端口是否可达（系统容器到目标机器的 SSH），以及是否使用了 `look_for_keys` 之外的密码认证；错误信息会显示在服务器列表的「状态」列。目标机器必须安装 `python3`（采集脚本运行时依赖）。

**GPU 任务无法停止**
如果 SSH 账号不是 root 且没有免密 sudo，系统只能终止该账号自己的进程。请改用 root 账号，或为账号配置 `NOPASSWD` 的 sudo 权限。

**磁盘分区看不到数据盘**
必须使用 `bind.propagation: rslave`。

**终止 GPU 任务提示权限不足**
由该服务器的 SSH 账号权限决定：需要当前角色拥有 `gpu.task.stop`、配置中 `feature.allow_process_control` 为开启，且 SSH 账号为 root 或具备免密 sudo。

**无法提交 GPU 申请**
依次检查：管理员是否开启 `gpu.application_enabled`、是否已有待审核申请、上次申请是否尚未到期、所选时段是否与已通过申请冲突。页面顶部会显示具体原因与「可再次申请时间」。

**修改了配置但没有生效**
采样间隔、进程间隔、功能开关、申请规则均即时生效；`history_size` 会立即裁剪历史缓冲。浏览器若仍显示旧值，刷新页面即可。
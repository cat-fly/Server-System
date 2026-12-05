# 架构与目录结构

## 采集架构

系统本身可部署在任意一台机器上（不要求安装 GPU 或 `nvidia-smi`），通过「服务器管理」接入被管机器。同一份自包含采集脚本 `backend/app/agent_script.py`（仅依赖 Python3 标准库）支撑两种连接方式：

| 连接方式 | 执行位置 | 凭据 | 说明 |
| --- | --- | --- | --- |
| SSH 接入 | 目标服务器 | SSH 账号密码（Fernet 加密存储） | 首次连接时上传脚本到 `/tmp/ssm-agent.py`，之后按刷新间隔执行；持久连接 + 自动重连 |
| 本机接入 | 运行本服务的机器 | 无 | 直接以子进程执行同一份脚本，终端使用本地 PTY；仅 Linux（依赖 `/proc`），最多一台 |

每台服务器拥有独立的采样循环、历史趋势缓冲与订阅者，单台掉线不影响其它机器。采集内容：`/proc` 下的 CPU、内存、磁盘、网络、进程，以及 `nvidia-smi` 的 GPU 指标（缺失时 GPU 功能自动降级，服务器看板仍可用）。

GPU 编号在**该服务器内**唯一；GPU 可见性、是否开放申请、申请与排期都按服务器隔离。

## 目录结构

```
ServerSystem/
├── Dockerfile              多阶段构建（Node 构建前端 → Python 运行时）
├── docker-compose.yml      固定项目名与数据卷，无需特权配置
├── .env.example            全部可调参数
├── docs/                   本文档目录（API / 配置 / 部署 / 架构）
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
│       ├── db.py           SQLAlchemy 引擎 / Session / 初始化与轻量迁移
│       ├── models.py       User / Role / Permission / Server / GpuApplication / Setting
│       ├── permissions.py  权限目录与内置角色
│       ├── seed.py         权限、角色、配置、初始管理员种子数据
│       ├── security.py     bcrypt、JWT、RBAC 依赖
│       ├── runtime_config.py 可编辑配置目录 + 缓存
│       ├── routers/        auth / users / applications / config / servers / gpu_admin
│       ├── ssh.py          SSH 连接池、密码加解密、采集脚本上传与执行、本机执行分支
│       ├── agent_script.py 采集脚本（仅标准库，SSH 上传或本机直接执行）
│       ├── remote_metrics.py 每台服务器的采样服务、历史与订阅（MetricsHub）
│       ├── gpu_settings.py 按服务器的 GPU 可见性与申请开关
│       ├── gpu.py          本地 nvidia-smi 探测（可用性展示）
│       └── terminal.py     PTY / SSH 终端会话管理（含断线重连与输出回放）
└── frontend/
    ├── package.json
    ├── vite.config.ts      开发代理 /api、/ws
    └── src/
        ├── App.tsx         布局、哈希路由、权限导航、服务器选择器、登录门禁
        ├── lib/            api 客户端、类型、格式化、权限判断、用户偏好（prefs）
        ├── hooks/          useMetrics（WebSocket 指标流 + 断线重连）
        ├── components/     Chart / Gauge / Summary / Select / ConfirmDialog / Toast / Icons / ui
        └── pages/          Dashboard / Gpu / Processes / Terminal / Login / Servers /
                            Applications / MyGpu / Schedule / GpuAdmin / Users / Roles /
                            Config / Profile
```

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

> Windows 本机开发时 Web 终端退化为管道模式（非 PTY），且「本机接入」不可用（采集依赖 `/proc`）；Linux/Docker 内为完整 PTY。

> 终端前端采用懒挂载：隐藏标签页不创建 xterm 实例（避免隐藏容器度量为 0 导致绘制错乱）；刷新后未激活标签的会话保留在服务端，点击时恢复并回放输出；支持 Ctrl+C 复制选区、Ctrl+V 粘贴、Ctrl+Z 撤销输入。

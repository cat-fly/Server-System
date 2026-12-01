# 部署与运维

Docker 部署的完整流程、数据持久化、备份恢复、升级与迁移。基础启动步骤见 [README](../README.md#快速开始docker)。

## 数据持久化

Compose 项目名与数据卷名已固定，重新构建、`docker compose down`、甚至把项目目录改名都不会导致“数据消失”：

| 项目 | 固定值 |
| --- | --- |
| Compose 项目名 | `server-system`（`docker-compose.yml` 顶部 `name`） |
| 数据卷 | `server-system-data`（容器内 `/data`） |

卷内存放 SQLite 数据库（含 `-wal`/`-shm`）、JWT 签名密钥，所有用户、角色、配置、服务器、申请与 GPU 开关都在其中。

> 禁止执行 `docker compose down -v`、`docker volume rm server-system-data`、`docker system prune --volumes`，这些会直接删除数据。

### 旧部署升级前必须迁移卷名

旧卷名由目录/项目名决定（常见为 `serversystem_server-data`），新版本固定为 `server-system-data`。否则新容器会挂载一个空卷，看起来像“数据丢失”。

```bash
docker volume ls                                  # 确认旧卷名
bash scripts/migrate-volume.sh serversystem_server-data
```

脚本会停止服务 → 复制旧卷 → 校验数据库存在 → 启动服务；确认数据正常后再删除旧卷。

## 备份

在服务器项目目录执行：

```bash
bash scripts/backup.sh
# 产物：backups/server-system-data-<时间>.tar.gz
#       backups/server-system-data-<时间>.tar.gz.sha256
#       backups/env-<时间>.env
```

脚本会先停止服务以保证 SQLite WAL 一致，打包完成后自动启动；默认保留最近 14 份，可用 `SSM_BACKUP_KEEP` 调整。

## 恢复

```bash
bash scripts/restore.sh backups/server-system-data-20260101-120000.tar.gz
# 自动先备份当前数据 → 清空数据卷 → 解包 → 启动服务
# 新服务器上卷不存在时会自动创建；非交互场景可追加 --yes
```

> 脚本默认使用卷名 `server-system-data`，如自定义可通过 `SSM_DATA_VOLUME` 覆盖；脚本需在 Linux / WSL / Git Bash 环境执行。

## 升级流程（不丢数据）

1. `bash scripts/backup.sh`
2. 修改 `docker-compose.yml` 中的镜像标签并重新构建
3. `docker compose up -d`（**不要加 `-v`**）
4. 验证 `curl -fsS http://127.0.0.1:8000/api/health`、登录与申请记录
5. 若异常：把镜像标签改回旧版本，再 `docker compose up -d` 回滚

## 迁移到新服务器

1. 旧机执行 `bash scripts/backup.sh`
2. 把整个 `backups/` 与 `.env` 复制到新机同一项目目录
3. 新机执行 `docker compose up -d` 创建空卷（或 `docker volume create server-system-data`）
4. 执行 `bash scripts/restore.sh backups/<备份文件>.tar.gz --yes`
5. 核对 `.env`（管理员密码、`SSM_SECRET_KEY` 等）后重新登录验证

## 不使用 compose

```bash
docker build -t server-system:3.0.0 .

docker run -d --name server-system \
  --restart unless-stopped \
  -p 8000:8000 \
  -e SSM_ADMIN_PASSWORD='change-me-please' \
  -v server-system-data:/data \
  server-system:3.0.0
```

多服务器模式下容器不需要 GPU、也不需要 `privileged` / `pid: host`：指标由被管服务器上的采集脚本读取，系统容器只负责调度与展示。若要用「本机接入」纳管这台 Docker 宿主机、并希望进程列表是宿主机视角，可在 `docker-compose.yml` 中取消 `# pid: "host"` 的注释（CPU/内存/磁盘/网络本身已是宿主机维度）。

## 容器内如何读到宿主机数据（旧版单机模式）

> 多服务器模式下，指标由**各被管服务器**上的采集脚本读取本机 `/proc` 与 `nvidia-smi`，系统容器本身不再采集宿主数据。下表仅在使用 `master` 分支的单机模式或本地回退时相关。

| 数据 | 依赖 | 说明 |
| --- | --- | --- |
| CPU / 内存 / 负载 | 无需特殊配置 | `/proc/stat`、`/proc/meminfo`、`/proc/loadavg` 本身就是全机维度 |
| 进程列表、终止进程 | `pid: "host"`（仅单机模式） | 共享宿主机 PID 命名空间后 PID 才与宿主机一致；多服务器模式下进程来自各服务器的采集，无需该配置 |
| 磁盘分区容量 | `-v /:/host:ro,rslave` | 解析 `/host/proc/mounts`，`rslave` 保证子挂载可见 |
| 磁盘 IO | 无需特殊配置 | `/proc/diskstats` 不受命名空间隔离 |
| 网卡流量 / 连接数 | `-v /:/host:ro` 或 `network_mode: host` | 优先解析 `/host/proc/net/*` |
| GPU | `--gpus all` + nvidia-container-toolkit | 运行时注入 `nvidia-smi` 与驱动库 |

> 桥接网络 + 挂载 `/host` 时网卡 IP 无法获取（界面显示 MAC/MTU/速率）；需要完整网卡信息请改用 `network_mode: host`。

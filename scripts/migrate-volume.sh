#!/usr/bin/env bash
#
# 一次性迁移：把旧数据卷复制到固定卷名（server-system-data）
#
# 背景：旧版本的数据卷名取决于 Compose 项目名（通常是 serversystem_server-data）。
# 新版本固定为 server-system-data，首次升级时需要把旧卷内容迁移过来。
#
# 用法：
#   docker volume ls                                  # 找到旧卷名
#   bash scripts/migrate-volume.sh <旧卷名> [--yes]
#
# 可选环境变量：
#   SSM_DATA_VOLUME   目标卷名（默认 server-system-data）
#   SSM_SERVICE       compose 服务名（默认 server-system）
#   SSM_BACKUP_IMAGE  临时镜像（默认 alpine:3.20）
#   SSM_RESTORE_YES   设为 1 时跳过交互确认
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

OLD="${1:-}"
CONFIRM="${2:-}"
NEW="${SSM_DATA_VOLUME:-server-system-data}"
IMAGE="${SSM_BACKUP_IMAGE:-alpine:3.20}"
SERVICE="${SSM_SERVICE:-server-system}"

if [ -z "$OLD" ]; then
  echo "用法: bash scripts/migrate-volume.sh <旧卷名> [--yes]" >&2
  echo "可先执行 docker volume ls 查看现有卷名" >&2
  exit 1
fi

if [ "$OLD" = "$NEW" ]; then
  echo "旧卷名与目标卷名相同（$NEW），无需迁移。"
  exit 0
fi

command -v docker >/dev/null 2>&1 || { echo "未找到 docker 命令" >&2; exit 1; }
docker volume inspect "$OLD" >/dev/null 2>&1 || {
  echo "找不到旧数据卷 $OLD" >&2
  exit 1
}

COMPOSE=()
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
fi

service_running() {
  [ ${#COMPOSE[@]} -gt 0 ] && [ -n "$(${COMPOSE[@]} ps -q "$SERVICE" 2>/dev/null || true)" ]
}

start_service() {
  if [ ${#COMPOSE[@]} -gt 0 ]; then
    ${COMPOSE[@]} start "$SERVICE" >/dev/null 2>&1 || true
  fi
}

if [ "$CONFIRM" != "--yes" ] && [ "${SSM_RESTORE_YES:-0}" != "1" ]; then
  echo "将把 $OLD 的全部内容复制到 $NEW（目标卷已有内容会被覆盖）。"
  read -r -p "确认迁移请输入 yes: " answer
  [ "$answer" = "yes" ] || { echo "已取消"; exit 1; }
fi

docker volume create "$NEW" >/dev/null 2>&1 || true

STOPPED=0
DONE=0
cleanup() {
  if [ "$STOPPED" -eq 1 ] && [ "$DONE" -eq 1 ]; then
    echo "==> 启动服务 $SERVICE"
    start_service
  elif [ "$STOPPED" -eq 1 ]; then
    echo "迁移未完成，服务保持停止状态；旧卷 $OLD 未被修改，可重新执行。" >&2
  fi
}
trap cleanup EXIT

if service_running; then
  echo "==> 停止 $SERVICE"
  ${COMPOSE[@]} stop "$SERVICE" >/dev/null
  STOPPED=1
fi

echo "==> 复制 $OLD → $NEW"
docker run --rm \
  -v "$OLD":/from:ro \
  -v "$NEW":/to \
  "$IMAGE" sh -c 'find /to -mindepth 1 -maxdepth 1 -exec rm -rf {} +; cd /from && tar cf - . | tar xf - -C /to'

echo "==> 校验目标卷"
docker run --rm -v "$NEW":/to "$IMAGE" sh -c 'test -f /to/server_system.db' || {
  echo "迁移校验失败：目标卷中未找到 server_system.db" >&2
  exit 1
}

DONE=1

if [ "$STOPPED" -eq 1 ]; then
  echo "==> 启动服务 $SERVICE"
  start_service
  STOPPED=0
fi

echo
echo "迁移完成：$OLD → $NEW"
echo "确认新数据正常后，可删除旧卷释放空间：docker volume rm $OLD"
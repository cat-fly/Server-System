#!/usr/bin/env bash
#
# Server System 数据恢复
#
# 用法：
#   bash scripts/restore.sh backups/server-system-data-20260101-120000.tar.gz [--yes]
#
# 可选环境变量：
#   SSM_DATA_VOLUME   数据卷名（默认 server-system-data）
#   SSM_SERVICE       compose 服务名（默认 server-system）
#   SSM_BACKUP_DIR    恢复前自动备份目录（默认 <项目根>/backups）
#   SSM_BACKUP_IMAGE  临时解包镜像（默认 alpine:3.20）
#   SSM_RESTORE_YES   设为 1 时跳过交互确认
#
# 说明：
#   - 会先自动备份当前数据，再清空数据卷并解包，最后启动服务。
#   - 新服务器上数据卷不存在时会自动创建。
#   - 如果备份包同目录的 .sha256 存在，会先校验完整性。
#   - .env 不会自动覆盖；同批次的 env-*.env 需要手动确认后复制。
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

VOLUME="${SSM_DATA_VOLUME:-server-system-data}"
SERVICE="${SSM_SERVICE:-server-system}"
BACKUP_DIR="${SSM_BACKUP_DIR:-$ROOT_DIR/backups}"
IMAGE="${SSM_BACKUP_IMAGE:-alpine:3.20}"

ARCHIVE="${1:-}"
CONFIRM="${2:-}"

if [ -z "$ARCHIVE" ] || [ ! -f "$ARCHIVE" ]; then
  echo "用法: bash scripts/restore.sh <备份文件.tar.gz> [--yes]" >&2
  exit 1
fi

ARCHIVE_DIR="$(cd "$(dirname "$ARCHIVE")" && pwd)"
ARCHIVE_NAME="$(basename "$ARCHIVE")"

command -v docker >/dev/null 2>&1 || { echo "未找到 docker 命令" >&2; exit 1; }

# 校验完整性（若存在同名 .sha256）
if [ -f "$ARCHIVE_DIR/$ARCHIVE_NAME.sha256" ]; then
  echo "==> 校验备份完整性"
  (cd "$ARCHIVE_DIR" && sha256sum -c "$ARCHIVE_NAME.sha256")
fi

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
  echo "警告：该操作会覆盖数据卷 $VOLUME 的全部数据。"
  read -r -p "确认恢复请输入 yes: " answer
  [ "$answer" = "yes" ] || { echo "已取消"; exit 1; }
fi

# 数据卷不存在时自动创建（新服务器首次恢复）
if ! docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  echo "==> 数据卷 $VOLUME 不存在，自动创建"
  docker volume create "$VOLUME" >/dev/null
fi

mkdir -p "$BACKUP_DIR"
PRE="pre-restore-$(date +%Y%m%d-%H%M%S).tar.gz"
echo "==> 恢复前先备份当前数据 → $BACKUP_DIR/$PRE"
docker run --rm \
  -v "$VOLUME":/data:ro \
  -v "$BACKUP_DIR":/backup \
  "$IMAGE" sh -c 'tar czf "/backup/$1" -C /data .' sh "$PRE" \
  || echo "警告：当前数据备份失败，继续执行恢复"

STOPPED=0
RESTORED=0
cleanup() {
  if [ "$STOPPED" -eq 1 ] && [ "$RESTORED" -eq 1 ]; then
    echo "==> 启动服务 $SERVICE"
    start_service
  elif [ "$STOPPED" -eq 1 ]; then
    echo "恢复未完成，服务保持停止状态，请检查数据卷后再手动启动。" >&2
  fi
}
trap cleanup EXIT

if service_running; then
  echo "==> 停止 $SERVICE"
  ${COMPOSE[@]} stop "$SERVICE" >/dev/null
  STOPPED=1
fi

echo "==> 解包 $ARCHIVE_NAME 到数据卷 $VOLUME"
docker run --rm \
  -v "$VOLUME":/data \
  -v "$ARCHIVE_DIR":/backup:ro \
  "$IMAGE" sh -c 'find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar xzf "/backup/$1" -C /data' sh "$ARCHIVE_NAME"

RESTORED=1

if [ "$STOPPED" -eq 1 ]; then
  echo "==> 启动服务 $SERVICE"
  start_service
  STOPPED=0
fi

echo
echo "恢复完成: $ARCHIVE_NAME"
echo "建议检查: curl -fsS http://127.0.0.1:8000/api/health"
echo "如需恢复环境变量，请手动确认同批次备份目录中的 env-*.env 后再复制为 .env。"
#!/usr/bin/env bash
#
# Server System 数据备份
#
# 用法：
#   bash scripts/backup.sh
#
# 可选环境变量：
#   SSM_DATA_VOLUME   数据卷名（默认 server-system-data）
#   SSM_SERVICE       compose 服务名（默认 server-system）
#   SSM_BACKUP_DIR    备份目录（默认 <项目根>/backups）
#   SSM_BACKUP_KEEP   保留最近多少份（默认 14）
#   SSM_BACKUP_IMAGE  临时打包镜像（默认 alpine:3.20）
#
# 说明：
#   - SQLite 使用 WAL 模式，服务运行中直接拷贝可能不一致，因此脚本会先停止
#     服务、打包完成后再自动启动；无论成功失败都会尝试恢复服务。
#   - 备份包包含 /data 下的全部内容（数据库、-wal/-shm、jwt_secret.key）。
#   - 同时会把 .env 复制到备份目录，方便整机迁移；该文件含密码，注意权限。
#
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

VOLUME="${SSM_DATA_VOLUME:-server-system-data}"
SERVICE="${SSM_SERVICE:-server-system}"
BACKUP_DIR="${SSM_BACKUP_DIR:-$ROOT_DIR/backups}"
KEEP="${SSM_BACKUP_KEEP:-14}"
IMAGE="${SSM_BACKUP_IMAGE:-alpine:3.20}"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="server-system-data-$STAMP.tar.gz"

command -v docker >/dev/null 2>&1 || { echo "未找到 docker 命令" >&2; exit 1; }
docker volume inspect "$VOLUME" >/dev/null 2>&1 || {
  echo "找不到数据卷 $VOLUME；请先启动一次服务，或通过 SSM_DATA_VOLUME 指定" >&2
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

mkdir -p "$BACKUP_DIR"

STOPPED=0
cleanup() {
  if [ "$STOPPED" -eq 1 ]; then
    echo "==> 恢复服务 $SERVICE"
    start_service
  fi
}
trap cleanup EXIT

if service_running; then
  echo "==> 停止 $SERVICE，确保 SQLite WAL 数据一致"
  ${COMPOSE[@]} stop "$SERVICE" >/dev/null
  STOPPED=1
fi

echo "==> 打包数据卷 $VOLUME"
docker run --rm \
  -v "$VOLUME":/data:ro \
  -v "$BACKUP_DIR":/backup \
  "$IMAGE" sh -c 'tar czf "/backup/$1" -C /data .' sh "$ARCHIVE"

if [ ! -s "$BACKUP_DIR/$ARCHIVE" ]; then
  echo "备份文件为空，备份失败" >&2
  exit 1
fi

if [ -f .env ]; then
  cp .env "$BACKUP_DIR/env-$STAMP.env"
  chmod 600 "$BACKUP_DIR/env-$STAMP.env" 2>/dev/null || true
  echo "==> 已复制 .env → $BACKUP_DIR/env-$STAMP.env"
fi

(cd "$BACKUP_DIR" && sha256sum "$ARCHIVE" > "$ARCHIVE.sha256")

if [ "$STOPPED" -eq 1 ]; then
  echo "==> 启动服务 $SERVICE"
  start_service
  STOPPED=0
fi

# 仅保留最近 KEEP 份完整备份
mapfile -t OLD < <(ls -1t "$BACKUP_DIR"/server-system-data-*.tar.gz 2>/dev/null | tail -n "+$((KEEP + 1))" || true)
for file in "${OLD[@]:-}"; do
  [ -n "$file" ] || continue
  rm -f "$file" "$file.sha256"
  echo "==> 删除旧备份 $(basename "$file")"
done

echo
echo "备份完成: $BACKUP_DIR/$ARCHIVE"
echo "大小: $(du -h "$BACKUP_DIR/$ARCHIVE" | cut -f1)"
echo "恢复: bash scripts/restore.sh $BACKUP_DIR/$ARCHIVE"
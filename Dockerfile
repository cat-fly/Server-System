# syntax=docker/dockerfile:1
#
# Multi-stage build: React/Vite bundle -> static assets served by FastAPI.
# GPU support needs no extra layer: nvidia-smi is injected at runtime by the
# NVIDIA Container Toolkit (--gpus all / device reservations in compose).

ARG NODE_IMAGE=node:20-alpine
ARG PYTHON_IMAGE=python:3.11-slim

# ---------------------------------------------------------------- frontend --
FROM ${NODE_IMAGE} AS frontend-build
WORKDIR /build
ENV npm_config_cache=/tmp/npm-cache

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
RUN npm run build

# ----------------------------------------------------------------- runtime --
FROM ${PYTHON_IMAGE} AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    SSM_STATIC_DIR=/app/static \
    SSM_DATA_DIR=/data \
    SSM_HOST=0.0.0.0 \
    SSM_PORT=8000

# Command line tools that make the built-in web terminal actually useful.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        curl \
        htop \
        iproute2 \
        iputils-ping \
        less \
        lsof \
        net-tools \
        pciutils \
        procps \
        tini \
        util-linux \
        vim-tiny \
    && rm -rf /var/lib/apt/lists/* \
    && ln -sf /usr/bin/vim.tiny /usr/local/bin/vi

WORKDIR /app

# SQLite database, JWT secret and bootstrap state live on a mounted volume.
RUN mkdir -p /data

COPY backend/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app
COPY backend/run.py ./
COPY --from=frontend-build /build/dist ./static

# /host is where the compose file bind-mounts the host filesystem so that disk
# partitions and hwmon sensors describe the machine instead of the container.

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:${SSM_PORT:-8000}/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
# --ws-ping-* ensures a browser that disappears without a TCP FIN does not pin
# its PTY session open forever; the dead peer is detected and the shell reaped.
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", \
     "--ws-ping-interval", "20", "--ws-ping-timeout", "20"]

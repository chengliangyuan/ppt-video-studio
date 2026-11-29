# ==============================================================================
# PPT Video Studio 预构建运行时镜像（兼容懒猫微服 LPK 与独立 Docker 部署）
# ==============================================================================
# 作用：
#   基于 node:22-bookworm 预装 libreoffice-nogui、poppler-utils、四组中英文度量兼容字体
#   以及 ffmpeg 系统依赖，彻底消除容器冷启动阶段漫长的现场 apt-get 安装耗时，
#   使重启恢复至秒级就绪。
#
# 目录约定（与懒猫微服 run.sh 保持完全兼容）：
#   - 应用目录 WORKDIR : /lzcapp/var/app
#   - 持久化根目录 HOME: /lzcapp/var（含 projects/、Downloads/、tts-cache/、fonts/）
#   - 私有配置目录     : /lzcapp/var/config（PPT_VIDEO_STUDIO_CONFIG_DIR）
#
# 构建方式（在源码目录 src/ 下执行）：
#   docker build -t ppt-video-studio:prebuilt .
#
# 独立 Docker 运行方式：
#   docker run -d --name ppt-video-studio \
#     -p 5173:5173 \
#     -v pptvideo-var:/lzcapp/var \
#     -e PORT=5173 \
#     -e HOME=/lzcapp/var \
#     -e PPT_VIDEO_STUDIO_CONFIG_DIR=/lzcapp/var/config \
#     ppt-video-studio:prebuilt
#
# 与懒猫微服 LPK 的关系：
#   - 部署侧可选择推送此预构建镜像并在 manifest.yml 中引用；此时 run.sh 检测到
#     soffice 与 pdftoppm 均已存在，会自动跳过 apt-get 安装直接秒启。
#   - 若部署侧暂不采用自定义镜像，仍可继续使用官方 node:22-bookworm，现有
#     run.sh 中的 apt-get 兜底安装逻辑保持兼容不受影响。
# ==============================================================================

FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/lzcapp/var \
    PORT=5173 \
    PPT_VIDEO_STUDIO_CONFIG_DIR=/lzcapp/var/config \
    PPT_VIDEO_STUDIO_TTS_CACHE_MAX_MB=2048 \
    PPT_VIDEO_STUDIO_CACHE_MAX_AGE_DAYS=7

# 预装 LibreOffice 无头转换、Poppler (pdftoppm)、FFmpeg 及中英文度量兼容字体
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      fontconfig \
      ffmpeg \
      libreoffice-nogui \
      poppler-utils \
      fonts-noto-cjk \
      fonts-liberation \
      fonts-crosextra-carlito \
      fonts-crosextra-caladea \
      fonts-wqy-zenhei && \
    fc-cache -f && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

# 创建与懒猫微服 run.sh 一致的持久化与运行目录
RUN mkdir -p /lzcapp/var/app /lzcapp/var/config /lzcapp/var/log /lzcapp/var/Downloads /lzcapp/var/projects /lzcapp/var/tts-cache /lzcapp/var/fonts && \
    chmod 700 /lzcapp/var/config

WORKDIR /lzcapp/var/app

# 先安装 Node 依赖以最大化 Docker 构建层缓存
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 复制应用源码
COPY index.html styles.css .env.local.example ./
COPY src ./src
COPY server ./server
COPY scripts ./scripts

EXPOSE 5173

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5173) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/devServer.mjs"]

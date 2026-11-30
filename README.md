# PPT 转视频工作台

本机运行的 PPTX 转视频工具。使用原始页面画面，配合可编辑口播稿、语音和逐句字幕生成 1080p 视频。

## 功能

- PPTX 单入口导入：PPTX 提取标题、正文和备注，并由服务端直出 1080p 原页高清画面。
- 逐页润色及整套审校，支持人工编辑、保存与锁定口播稿。
- 微软 Edge 免费神经语音（开箱即用，无需 Key）与 Azure Speech 微软官方语音（填入 Key 和区域后自动切换）、可选自定义 OpenAI 兼容 TTS、当前页试听与字幕预览。
- FFmpeg 分段合成 MP4；支持快速模式和兼容模式。
- 本地草稿与已完成列表；API 密钥在软件设置中填写。

## 快速启动

需要 Node.js 22.13 或更新版本、npm，以及新版 Chrome 或 Edge。Windows 7 不属于软件运行环境支持范围。各平台的完整部署步骤见下方「部署教程」。

```bash
git clone https://github.com/chengliangyuan/ppt-video-studio.git
cd ppt-video-studio
npm ci
npm start
```

浏览器打开 <http://127.0.0.1:5173>。按 `Ctrl+C` 停止服务。安装时需要联网下载依赖和 FFmpeg 可执行文件。

1. 点击右上角 **设置**，填写自己的 DeepSeek 和阿里云百炼（千问）密钥并保存。
2. 选择或拖入 `.pptx` 课件文件，导入后由服务端自动生成 1080p 原页画面。
3. 导入后检查内容，按需润色，人工审核口播稿并锁定已确认页面。
4. 选择声音、试听和字幕样式，点击生成视频。
5. 成品保存到当前系统用户的 `Downloads` 目录，页面显示实际路径。

详见 [中文使用说明](docs/usage-zh-CN.md)、[开发说明](CONTRIBUTING.md) 和 [隐私与安全](SECURITY.md)。

## 部署教程

按你手上的设备选一篇，步骤都是从零到能打开页面：

- [懒猫微服（LPK 安装包）](docs/deploy-lazycat.md)：下载 `.lpk` 装上即用，首次启动约 4–6 分钟。
- [macOS](docs/deploy-macos.md)：Node 22 + LibreOffice + poppler，源码运行。
- [Windows](docs/deploy-windows.md)：Node 22 + LibreOffice + poppler-windows，源码运行。
- [Linux](docs/deploy-linux.md)：Debian/Ubuntu/Fedora 源码运行，含 systemd 自启与 Docker 方式。
- [Android 手机（Termux）](docs/deploy-termux.md)：一键脚本，proot Debian 整套运行。

成品安装包（懒猫 LPK、Termux 部署包）统一发布在
[ppt-video-studio-releases](https://github.com/chengliangyuan/ppt-video-studio-releases/releases)。

## 配置说明

API Key 由使用者填写，仓库不提供可用密钥。模型 ID 可在设置面板修改；实际可用模型与计费以服务商账户为准。DeepSeek 用于口播稿润色，阿里云百炼（千问）用于图文页看图写稿（Qwen-VL）及备用文字润色；语音默认使用 Edge 免费接口，填入 Azure Speech Key 和区域后自动切换为微软官方接口。

配置默认保存在系统用户主目录下的 `.config/ppt-video-studio/settings.json`，不在项目目录中。该文件为明文配置，macOS/Linux 文件权限设为 `600`。读取设置的 HTTP 接口只返回“是否已配置”，不会返回密钥。

如果需要指定配置位置，可在启动进程时设置 `PPT_VIDEO_STUDIO_CONFIG_DIR`；请使用仓库之外的私人目录。旧式 `.env.local` API 密钥不再作为应用密钥来源。`.env.local.example` 仅列出可选渲染器配置。

## 常用命令

```bash
npm test
npm run check:privacy
npm run release:prepare
```

发布整理脚本只复制白名单中的源码、测试和文档到 `.release/ppt-video-studio`。它不复制 Git 历史、课件、视频、缓存、密钥、字体包或第三方软件运行时；目标目录已存在时会停止。

## 预构建 Docker 镜像与懒猫微服 LPK 的关系

仓库根目录提供 `Dockerfile` 与 `docker-compose.example.yml`：

- **预装依赖**：基于 `node:22-bookworm` 预先安装 `libreoffice-nogui`、`poppler-utils`（`pdftoppm`）、`ffmpeg` 与四组中英文度量兼容字体（`fonts-noto-cjk`、`fonts-liberation`、`fonts-crosextra-carlito`、`fonts-crosextra-caladea`、`fonts-wqy-zenhei`），目录结构与懒猫微服 `run.sh`（`/lzcapp/var/app`、`/lzcapp/var/config`、`HOME=/lzcapp/var`）保持一致。
- **与懒猫微服 LPK 兼容**：部署侧可按需将预构建镜像推送至镜像仓库并在 `manifest.yml` 中采用，届时 `run.sh` 检测到 `soffice` 与 `pdftoppm` 均已就绪会自动跳过冷启动 `apt-get`，实现秒级启动；若部署侧仍沿用官方 `node:22-bookworm`，现有 `run.sh` 中的 `apt-get` 兜底安装逻辑保持不变，互不冲突。
- **可选本地自建 TTS**：在「API 设置 -> 语音引擎 -> 自定义（OpenAI 兼容）」中可填入本地 `Kokoro-FastAPI` 等兼容 `/v1/audio/speech` 服务的地址（如 `http://kokoro-tts:8880`，API Key 可留空）。

## 项目结构

```text
src/         页面、导入、预览、口播稿与导出流程
server/      本机 API、模型调用、设置存储与 FFmpeg 合成
scripts/     渲染器接入、字体接入和发布隐私检查
tests/       使用虚构样例的自动化测试
docs/        中文使用说明
```

草稿和页面快照存于浏览器存储；服务器生成的语音和预览文件留在本机运行目录。调用 AI 时，相关文本或口播稿会发送给选定服务商。请仅处理有权使用和提交给服务商的内容。

本项目以 [MIT 许可证](LICENSE) 开源。依赖组件的许可证分别适用，不随本仓库重新授权。

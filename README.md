# PPT 转视频工作台

本机运行的 PPTX/PDF 转视频工具。使用原始页面画面，配合可编辑口播稿、语音和逐句字幕生成 1080p 视频。

## 功能

- 双文件导入：PPTX 提取标题、正文和备注，PDF 提供稳定的原页画面。
- 逐页润色及整套审校，支持人工编辑、保存与锁定口播稿。
- 千问语音、声音选择、当前页试听、字幕预览。
- FFmpeg 分段合成 MP4；支持快速模式和兼容模式。
- 本地草稿与已完成列表；API 密钥在软件设置中填写。

## 快速启动

需要 Node.js 22.13 或更新版本、npm，以及新版 Chrome 或 Edge。开发与本机验证以 macOS 为主；其他系统需自行验证渲染环境。Windows 7 不属于软件运行环境支持范围。

```bash
git clone https://github.com/liuan365/ppt-video-studio.git
cd ppt-video-studio
npm ci
npm start
```

浏览器打开 <http://127.0.0.1:5173>。按 `Ctrl+C` 停止服务。安装时需要联网下载依赖和 FFmpeg 可执行文件。

1. 点击右上角 **API 设置**，填写自己的 DeepSeek 和阿里云百炼（千问）密钥并保存。
2. 选择 PPTX；建议同时选择由同一课件导出的 PDF，确认页码顺序一致。
3. 导入后检查内容，按需润色，人工审核口播稿并锁定已确认页面。
4. 选择声音、试听和字幕样式，点击生成视频。
5. 成品保存到当前系统用户的 `Downloads` 目录，页面显示实际路径。

详见 [中文使用说明](docs/usage-zh-CN.md)、[开发说明](CONTRIBUTING.md) 和 [隐私与安全](SECURITY.md)。

## 配置说明

API Key 由使用者填写，仓库不提供可用密钥。模型 ID 可在设置面板修改；实际可用模型与计费以服务商账户为准。DeepSeek 用于文字，千问用于语音及备用文字服务，当前接口使用中国内地百炼服务。

配置默认保存在系统用户主目录下的 `.config/ppt-video-studio/settings.json`，不在项目目录中。该文件为明文配置，macOS/Linux 文件权限设为 `600`。读取设置的 HTTP 接口只返回“是否已配置”，不会返回密钥。

如果需要指定配置位置，可在启动进程时设置 `PPT_VIDEO_STUDIO_CONFIG_DIR`；请使用仓库之外的私人目录。旧式 `.env.local` API 密钥不再作为应用密钥来源。`.env.local.example` 仅列出可选渲染器配置。

## 常用命令

```bash
npm test
npm run check:privacy
npm run release:prepare
```

发布整理脚本只复制白名单中的源码、测试和文档到 `.release/ppt-video-studio`。它不复制 Git 历史、课件、视频、缓存、密钥、字体包或第三方软件运行时；目标目录已存在时会停止。

## 项目结构

```text
src/         页面、导入、预览、口播稿与导出流程
server/      本机 API、模型调用、设置存储与 FFmpeg 合成
scripts/     渲染器接入、字体接入和发布隐私检查
tests/       使用虚构样例的自动化测试
docs/        中文使用说明
```

草稿和页面快照存于浏览器存储；服务器生成的语音和预览文件留在本机运行目录。调用 AI 时，相关文本或口播稿会发送给选定服务商。请仅处理有权使用和提交给服务商的内容。

本项目暂未授予开源许可证（`UNLICENSED`）。依赖组件的许可证分别适用，不随本仓库重新授权。

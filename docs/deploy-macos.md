# 部署教程 · macOS

在 Mac 上从源码运行本应用。应用会自动识别 `/Applications/LibreOffice.app`
与 Homebrew 的 pdftoppm，无需额外配置路径。

## 1. 安装运行环境

需要三样东西：Node.js ≥ 22.13、LibreOffice、poppler（含 pdftoppm）。

**方式 A：官网安装包（最省事）**

1. Node.js：到 <https://nodejs.org> 下载 **22 LTS** 的 macOS 安装包并安装。
2. LibreOffice：到 <https://www.libreoffice.org> 下载安装（拖入「应用程序」即可）。

**方式 B：Homebrew**

```bash
brew install node@22 poppler
brew install --cask libreoffice
```

注意 `node@22` 是 keg-only，装完按终端提示执行 `brew link --overwrite node@22`，
或改用 nvm 管理 Node。用方式 A 装的 Node 不需要这一步。
pdftoppm 只在方式 B 里随 poppler 一起装；用方式 A 时请补一条 `brew install poppler`。

验证：

```bash
node -v        # ≥ v22.13
ls /Applications/LibreOffice.app/Contents/MacOS/soffice
pdftoppm -v
```

## 2. 下载并启动应用

```bash
git clone https://github.com/chengliangyuan/ppt-video-studio.git
cd ppt-video-studio
npm ci
npm start
```

浏览器打开 <http://127.0.0.1:5173>，`Ctrl+C` 停止。
`npm ci` 时会联网下载依赖与 FFmpeg 二进制（ffmpeg-static 自带 macOS 版），请保持网络畅通。

## 3. 首次设置

进入右上角 **设置** 页填写自己的密钥（不填也能用 Edge 免费语音跑通全流程）：
DeepSeek（润色）、阿里云百炼（看图写稿）、Azure Speech Key+区域（填后自动切换官方语音）。
配置保存在 `~/.config/ppt-video-studio/settings.json`，成品默认导出到 `~/Downloads`。

## 说明与常见问题

- 没装 LibreOffice 时，macOS 会退回系统 QuickLook 出图，能用但版式还原度不如 LibreOffice，正式使用请装 LibreOffice。
- 课件字体缺失：在设置页上传字体文件，或把字体装入系统字体册；服务端渲染优先使用上传字体。
- 换端口：`PORT=8080 npm start`。局域网其他设备访问需再加
  `PPT_VIDEO_STUDIO_ALLOWED_HOSTS=192.168.1.10:8080`（改成 Mac 的局域网 IP 与端口）。

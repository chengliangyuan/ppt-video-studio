# 部署教程 · Windows

在 Windows 10/11 上从源码运行本应用（不支持 Windows 7）。应用会自动识别
默认路径安装的 LibreOffice（`C:\Program Files\LibreOffice\program\soffice.exe`），
pdftoppm 需要 poppler 并加入 PATH（或用环境变量指定）。

## 1. 安装运行环境

1. **Node.js ≥ 22.13**：到 <https://nodejs.org> 下载 **22 LTS** 的 Windows 安装包（.msi），一路默认安装。
2. **Git**：到 <https://git-scm.com> 下载 Git for Windows 并安装（用于克隆仓库，也可用 GitHub 的 ZIP 包代替）。
3. **LibreOffice**：到 <https://www.libreoffice.org> 下载安装，保持默认安装路径。
4. **poppler（pdftoppm）**：到 <https://github.com/oschwartz10612/poppler-windows/releases>
   下载最新的 `Release-xx.xx.x-0.zip`，解压到 `C:\poppler`，
   然后把 `C:\poppler\Library\bin` 加入系统环境变量 PATH
   （设置 → 系统 → 关于 → 高级系统设置 → 环境变量 → Path → 新建）。
   不想改 PATH 也可以：启动前在 PowerShell 里执行
   `$env:PDFTOPPM_PATH = "C:\poppler\Library\bin\pdftoppm.exe"`。

打开新的 PowerShell 验证：

```powershell
node -v        # ≥ v22.13
pdftoppm -v    # 能打印版本即可（用了环境变量方式则跳过此项）
```

## 2. 下载并启动应用

```powershell
git clone https://github.com/chengliangyuan/ppt-video-studio.git
cd ppt-video-studio
npm ci
npm start
```

浏览器打开 <http://127.0.0.1:5173>，`Ctrl+C` 停止。
`npm ci` 会联网下载依赖与 Windows 版 FFmpeg 二进制（ffmpeg-static 自带），请保持网络畅通。
首次启动若弹出 Windows 防火墙提示，勾选「专用网络」允许即可（仅局域网访问时需要，本机使用可拒绝）。

## 3. 首次设置

进入右上角 **设置** 页填写自己的密钥（不填也能用 Edge 免费语音跑通全流程）：
DeepSeek（润色）、阿里云百炼（看图写稿）、Azure Speech Key+区域（填后自动切换官方语音）。
配置保存在 `%USERPROFILE%\.config\ppt-video-studio\settings.json`，成品默认导出到「下载」目录。

## 常见问题

- **提示找不到渲染引擎（soffice）**：确认 LibreOffice 装在默认路径；
  装到其他盘时，启动前执行 `$env:LIBREOFFICE_PATH = "D:\LibreOffice\program\soffice.exe"`（按实际路径改）。
- **页面图出不来（pdftoppm）**：多半是 PATH 没生效——关掉 PowerShell 重开再试，或改用 `PDFTOPPM_PATH` 环境变量方式。
- **换端口 / 局域网访问**：`$env:PORT = "8080"`；局域网访问再加
  `$env:PPT_VIDEO_STUDIO_ALLOWED_HOSTS = "192.168.1.10:8080"`（改成这台电脑的局域网 IP 与端口）。

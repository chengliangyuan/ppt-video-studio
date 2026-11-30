# 部署教程 · Linux

在 Linux（桌面或服务器）上从源码运行本应用。服务端渲染用 LibreOffice 无头模式，
无桌面环境也能跑。仓库另带 Dockerfile，需要容器部署时见文末。

## 1. 安装运行环境（Debian / Ubuntu）

```bash
# Node.js 22（NodeSource 官方源）
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs

# 渲染依赖：LibreOffice + pdftoppm + 中文字体
sudo apt-get install -y libreoffice-nogui poppler-utils fonts-noto-cjk fonts-liberation git

node -v        # ≥ v22.13
soffice --version
pdftoppm -v
```

Fedora 系对应命令：`sudo dnf install -y libreoffice-core libreoffice-impress poppler-utils`
（Node 请用 NodeSource 的 RPM 源或 nvm 安装 22 版），其余步骤相同。

## 2. 下载并启动应用

```bash
git clone https://github.com/chengliangyuan/ppt-video-studio.git
cd ppt-video-studio
npm ci
npm start
```

浏览器打开 <http://127.0.0.1:5173>，`Ctrl+C` 停止。
配置保存在 `~/.config/ppt-video-studio/settings.json`，成品默认导出到 `~/Downloads`，
可用环境变量 `PPT_VIDEO_STUDIO_EXPORTS_DIR` 改导出目录。

无头服务器上给局域网/远程访问时，必须设置允许的 Host：

```bash
PORT=5173 PPT_VIDEO_STUDIO_ALLOWED_HOSTS=192.168.1.20:5173 npm start
```

（改成服务器的实际 IP 与端口；多个用英文逗号分隔。直接暴露公网请自行加反向代理与访问控制。）

## 3. 首次设置

进入右上角 **设置** 页填写自己的密钥（不填也能用 Edge 免费语音跑通全流程）：
DeepSeek（润色）、阿里云百炼（看图写稿）、Azure Speech Key+区域（填后自动切换官方语音）。

## 4. 可选：systemd 开机自启

```ini
# /etc/systemd/system/ppt-video-studio.service
[Unit]
Description=PPT Video Studio
After=network.target

[Service]
User=YOUR_USER
WorkingDirectory=/home/YOUR_USER/ppt-video-studio
Environment=PORT=5173
Environment=PPT_VIDEO_STUDIO_ALLOWED_HOSTS=192.168.1.20:5173
ExecStart=/usr/bin/node server/devServer.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ppt-video-studio
```

## 5. 可选：Docker

仓库根目录带 `Dockerfile` 与 `docker-compose.example.yml`（镜像已预装
libreoffice-nogui、poppler-utils 与常用字体，启动更快）：

```bash
cp docker-compose.example.yml docker-compose.yml
docker compose up -d
```

## 常见问题

- **页面图中文变方框**：缺中文字体，装 `fonts-noto-cjk` 后重启应用；课件专用字体可在设置页上传。
- **找不到 soffice**：确认装的是 libreoffice 本体而非仅 Writer 组件；自定义路径用环境变量 `LIBREOFFICE_PATH` 指定 soffice 全路径。

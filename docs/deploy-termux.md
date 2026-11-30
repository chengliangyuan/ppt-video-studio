# 部署教程 · Android 手机（Termux）

在安卓手机上用 Termux 运行本应用。原理：Termux 原生环境跑不了 LibreOffice 和 glibc 版 FFmpeg，
所以一键脚本会在 Termux 里套一层 proot Debian，把 Node 22、LibreOffice、pdftoppm
整套装进 Debian 里运行，与服务器上的环境一致。手机浏览器打开本机地址即可使用。

## 前提

- Termux 必须装 **F-Droid 或 GitHub 的官方版本**，不要用 Play 商店的旧版。
- 手机剩余空间 ≥ 3 GB；全程流量约 1 GB。
- 网络需要能访问 GitHub、nodejs.org 与 npm 仓库（下载依赖与 FFmpeg 二进制）。

## 一键安装

打开 Termux，依次执行：

```bash
termux-setup-storage        # 弹窗点「允许」，脚本要读下载目录
curl -fsSL https://github.com/chengliangyuan/ppt-video-studio-releases/releases/download/v2.0.0/install-pptvideo-termux.sh -o install.sh
bash install.sh
```

脚本自动完成：安装 proot-distro → 拉起 Debian → 装 Node v22.14.0（arm64 官方包）、
libreoffice-nogui、poppler-utils、中文字体 → 下载应用源码包并 `npm ci` → 生成启动脚本。
全程约 10–20 分钟，中途不要切后台杀掉 Termux。

> 也可以先把发布页的 `install-pptvideo-termux.sh` 和 `ppt-video-studio-app.tar.gz`
> 两个文件存到手机「下载」目录，再运行脚本——脚本会优先用本地的源码包。

## 日常使用

```bash
./pptvideo.sh               # 启动（脚本已内置 termux-wake-lock 防休眠杀后台）
```

然后手机浏览器打开 <http://127.0.0.1:5173>。停止：回到 Termux 窗口按 `Ctrl+C`。

建议把 Termux 加入系统电池白名单（手机设置 → 电池 → Termux → 不限制），
否则渲染长视频时可能被系统杀掉。

## 数据与备份

项目与设置保存在 Debian 内的 `/opt/ppt-data`，成品视频请在应用「成品库」里下载到手机存储。
**卸载 Termux 或清除其数据会连同 Debian 一起删除**，卸载前务必先导出成品。

## 预期与故障

- 性能：渲染全靠手机 CPU，一份 4 页课件在中端手机上约需 3–5 分钟，发热正常；这是应急/便携方案，重活建议放服务器或电脑。
- `pkg` 下载很慢：运行 `termux-change-repo` 换成国内镜像（如清华源）后重试。
- 脚本中途报错：把 Termux 里的报错截图留好，对照报错行号多为网络中断，重新运行脚本即可（已完成步骤会自动跳过）。

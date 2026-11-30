# 部署教程 · 懒猫微服（LPK 安装包）

懒猫微服是本应用的首选部署方式：一个 `.lpk` 安装包，装好即用，不需要自己配 Node 和 LibreOffice。

## 安装

1. 下载安装包（v2.0.1）：
   [pptvideo-2.0.1.lpk](https://github.com/chengliangyuan/ppt-video-studio-releases/releases/download/v2.0.0/pptvideo-2.0.1.lpk)
   （发布页：<https://github.com/chengliangyuan/ppt-video-studio-releases/releases>）
2. 任选一种安装方式：
   - **微服界面**：在懒猫微服的应用管理里找到「本地安装 / 导入 LPK」入口（不同系统版本名称略有差异，认准 LPK 字样），上传 `pptvideo-2.0.1.lpk`。
   - **命令行**：SSH 登录微服后执行 `/lzcsys/bin/lpk-manager install pptvideo-2.0.1.lpk`。
3. 首次启动约需 4–6 分钟（容器内自动安装 LibreOffice、pdftoppm 与字体），之后在微服桌面打开「PPT 视频工作台」即可使用。

## 首次设置

打开应用后进入右上角 **设置** 页，按需填写自己的密钥（不填也能用 Edge 免费语音完成全流程）：

- **DeepSeek API Key**：口播稿润色。
- **阿里云百炼 API Key**：看图写稿（Qwen-VL）与备用文字润色。
- **Azure Speech Key + 区域**：填写后语音自动从 Edge 免费接口切换为微软官方接口（免费额度每月 50 万字符）。

密钥只保存在微服本机的应用配置里，不会上传到任何仓库。

## 升级

下载新版 `.lpk` 直接再次安装即可覆盖升级。项目、成品与设置保存在应用数据目录
`/lzcsys/data/appvar/io.github.chengliangyuan.pptvideo/`，升级不会丢失。

## 常见问题

- **打开应用一直转圈**：首次启动在装依赖，等满 6 分钟再刷新；仍不行多半是微服网络无法访问 Debian 软件源，检查微服联网状态后重启应用。
- **页面图渲染走样**：服务端用 LibreOffice 渲染，与 PowerPoint/WPS 不是同一引擎，SmartArt、特殊效果和冷门字体可能有偏差；把课件用到的字体在设置页上传后可明显改善。
- **成品在哪里**：成品库页可直接下载；文件本体在应用数据目录的 `Downloads/` 下。

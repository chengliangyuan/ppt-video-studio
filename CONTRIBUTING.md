# 开发说明

使用 Node.js 22.13 或更新版本，运行 `npm ci` 安装锁定版本依赖，然后执行 `npm test` 和 `npm run check:privacy`。`npm start` 启动本机服务，无需额外构建前端。

自动化测试使用临时目录及虚构文本。设置相关测试不调用外部模型，也不消耗 API 额度。新增功能应覆盖真实的失败边界，避免在测试里使用私人课件、真实 API Key 或个人机器路径。

服务端模块位于 `server/`；浏览器 ES 模块位于 `src/`。模型配置由 `aiSettings.mjs` 读取用户目录中的设置，并交给 `modelApis.mjs`。UI 设置模块不把密钥写到 localStorage 或项目对象。

提交前检查 `git diff --cached`，确认没有媒体文件、缓存、环境文件或本地数据。发布新仓库使用 `npm run release:prepare -- /path/to/new-directory`；该命令拒绝覆盖已有目录。依赖和可选 LibreOffice/字体运行时由用户自行安装，不随源码发布。

当前项目未授予开源许可证。向其他人分发或授权代码前，应由仓库所有者决定合适的许可证。

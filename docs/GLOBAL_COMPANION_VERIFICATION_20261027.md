# 全局创作搭档验证记录 · 2026-10-27

- 实现提交：`6474f98`；中文输入法确认键保护及打包冒烟入口修正：`8fd8bd9`。
- 隔离工作树执行 `npm test`，退出码 0，完整日志：`.ai_state/global-companion-20261027/full-test-final.log`。
- 最后补充的输入法回归先观察到失败，再加入 `isComposing` / 229 保护；`node tests/workshop-ui.js` 与工作树 `npm run lint` 通过。日志：`ime-ui.log`、`lint-final.log`。
- 主目录构建：`npm run pack -- --config.directories.output=release/global-companion-20261027`，退出码 0；记录 `pack.log`。
- 指定新版可执行文件执行 `npm run packaged-smoke`，退出码 0；使用临时数据和配置，不操作用户项目。记录 `packaged-smoke.log`。
- `app.asar` 中 23 个关键文件与主目录源码逐字节一致，覆盖搭档四个界面模块、共享设置保存保护、后端协议、持久化 schema、控制器、片段、样式和接入点。文件及 SHA-256 记录：`asar-verification.log`。
- 界面截图：`companion-decisions.png`。独立审查覆盖作品切换、迟到开始响应、决策保存失败重试、超过 100 条的已忽略提醒及最后任务删除。
- 所有模型相关验收使用本地模拟服务，不调用真实服务商，不代表模型回答质量。
- 主目录保留既有 17 个无关未跟踪文件，未纳入提交；原有旧发布目录保留。工作树负责干净源码的 lint，主目录既有备份目录不属于本次修改。
- 临时搭档测试服务 TCP 10482 的进程经命令行核对后停止；未关闭用户应用。未推送远端。

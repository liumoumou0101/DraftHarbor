# 单一写作书桌 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** 把已认可的书桌设计做成唯一且完整可用的写作界面。
**Architecture:** 复用唯一正文、保存服务、项目结构与模型服务；重建布局和展示控制器，生成过程使用候选事务。删除经典布局开关与恢复分支。
**Tech Stack:** Electron, vanilla JavaScript, CSS, Node/Playwright。
**Spec:** ../specs/2026-10-23-writer-desk-rebuild-design.md

## Global Constraints

- 正文默认 24px，调整 18–32px，保留显式偏好；主要结果操作至少 44px、文字至少 15px。
- 新书桌是唯一写作界面；真实项目→章节→场景、唯一正文、保存保护及阅读器保留。
- 模拟 SSE 与隔离作品测试，不触碰正式作品或外部模型。
- 失败保留旧候选；采纳/撤销不能覆盖新手写或其他场景。
- 低频功能移动入口但不删除能力；旧布局控制可以删除并相应更新契约测试。

## Review Focus

1. 输入法组合输入和移动焦点后选区仍对应原文；由界面回归验证。
2. 新要求请求失败时旧候选仍可用；由生成事务测试验证。
3. 采纳后手写与切换场景不能被撤销覆盖；由生成事务测试验证。
4. 旧 disabled/night 偏好、专注及工具切换不隐藏主界面；由书桌状态测试验证。
5. 保存冲突和阅读器来源入口在新布局仍可见；由能力及完整桌面回归验证。

## Task 1 — 单一书桌布局

Files: desktop/fragments/writer.html; src/styles/desktop/writer-literary-desk.css。
Interface: 保留 data-native-* 行为标识；generation-output 位于右侧结果宿主，generate/rewrite 面板直接放入 desk-dock，删除原位置恢复机制。新增 data-native-desk-undo-acceptance、data-native-desk-show-candidate；advanced details 默认折叠。

- [x] 按原型字体、留白和层级重排现有真实控件，结果与正文并排。
- [x] 合并顶部工具、降低目录按钮重量、保留工具选择。
- [x] 小屏使用收栏/抽屉、专注下候选仍可确认，减少动效有效。
- [x] 视觉与真实页面几何验证后提交。

## Task 2 — 候选事务

Files: src/desktop/shell/writer-generation.js; writer-generation-view.js; relevant generation tests。
Interface: 默认 startNativeRewrite/startNativeRegenerateSelection 在匹配待确认候选时重新读取要求并锁定原目标；retry:true 仍复用快照。暴露 getNativeGenerationAcceptanceUndo() => {available,reason} 和 undoNativeGenerationAcceptance()，书桌控制器调用。

- [x] 为新要求生效、失败保留、采纳后撤销/后续手写保护写失败测试。
- [x] 将续写也作为候选保留到采纳，保留既有插入位置和场景安全校验。
- [x] 新请求、同条件再试、停止、截断、错误和保存语义分别验证。
- [x] 更新旧行为契约测试，相关生成/保存测试通过后提交。

## Task 3 — 书桌控制器与字体

Files: src/desktop/shell/writer-desk.js; typography integration files; assets/fonts; font CSS/NOTICE。
Interface: 仅投影现有生成与编辑器状态；候选活动时右侧优先显示结果，工具可返回候选；撤销调用 Task 2 API。

- [x] 删除 enabled 开关、移动节点恢复和经典模式分支，迁移已有偏好。
- [x] 固定输入区、按当前任务派生模式、统一外观与专注状态。
- [x] 接入撤销采纳与实际候选状态，明确采纳/放弃/同条件再试文案。
- [x] 打包原型授权字体并保持现有字体偏好；验证状态回归。

## Task 4 — 完整界面验收与交付

Files: tests/writer-desk.js; tests/writer-desk-generation.js; tests/writer-capability-preservation.js; audit docs; launcher。

- [x] 更新过时双布局/折叠 composer 测试，验证旧偏好也进入唯一书桌、候选侧边且要求常驻。
- [x] 跑实际请求链，证明新要求进入请求；几何测试不只检查正文剩余 120px。
- [x] CUA 检查 1280×720 与 2K，保存新截图，独立审查差异并修复。
- [x] npm test、pack、实际打包 smoke 通过，整合回主工作区，更新启动脚本；不自动推送 GitHub。

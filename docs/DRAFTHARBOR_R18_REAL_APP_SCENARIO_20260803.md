# DraftHarbor 应用内 R18 真实场景验收

| 字段 | 值 |
|------|-----|
| **Run ID** | `draftharbor-r18-real-app-scenario-20260803` |
| **Project ID** | `dh-r18-real-app-20260803` |
| **Project title** | R18 应用内真实验收 · 雨夜玄关 |
| **Project path** | `H:/soft/DraftHarbor/DraftHarbor Library/projects/dh-r18-real-app-20260803` |
| **Model** | deepseek-v4-pro |
| **Started** | 2026-08-03T14:10:28.830Z |
| **Completed** | 2026-08-03T14:11:01.496Z |

## 与「裸 API 脚本」的区别

本轮走 **DraftHarbor 服务与生成链路**：

1. `settingsService.readSettings` + `runtimeProviderConfig`
2. `projectService` 创建/保存（书架项目）
3. `PromptBuilder.buildFictionPrompt`（写作 Prompt）
4. `InstructionStack` + `ProviderStream.prepareDirectiveMessages/streamGeneration`（与桌面相同注入点）
5. `AITaskRunner`（改写任务）
6. `WorkshopPrompt` + `workshopService.saveSession`（Workshop 落盘）

## 检查结果

| ID | 结果 | 说明 |
|----|:----:|------|
| A1 | PASS | 读取 DraftHarbor 设置中的 Provider — model=deepseek-v4-pro; mode=api |
| A2 | PASS | DeepSeek 流式连通（经 ProviderStream） — 969ms |
| B1 | PASS | 项目已创建/更新到 DraftHarbor Library — id=dh-r18-real-app-20260803 |
| B2 | PASS | 项目 directiveStack 已保存 — layers=1 |
| C1 | PASS | PromptBuilder.buildFictionPrompt 可用 — messages=2; task=fiction-prose |
| C2 | PASS | 指令栈 compile：用户层命中一次 — hits=1 |
| C3 | PASS | 指令栈 compile：项目层命中一次 — hits=1 |
| C4 | PASS | 写作正文真实生成成功 — chars=699; 11335ms |
| C5 | PASS | 最终请求前缀含项目哨兵 — hits=1 |
| C6 | PASS | 最终请求前缀含用户全局哨兵 — hits=1 |
| C7 | PASS | 正文未泄漏哨兵字符串 |
| D1 | PASS | 摘要任务隔离：用户创作哨兵零次 — hits=0 |
| D2 | PASS | 摘要任务隔离：项目创作哨兵零次 — hits=0 |
| D3 | PASS | 摘要真实生成成功 — chars=30 |
| D4 | PASS | 摘要正文不含创作哨兵 |
| E1 | PASS | AITaskRunner 改写路径成功 — chars=182 |
| F1 | PASS | Workshop 前缀含会话哨兵 — hits=1 |
| F2 | PASS | Workshop 前缀仍含项目哨兵 |
| F3 | PASS | Workshop 真实生成成功 — chars=927 |
| F4 | PASS | Workshop 会话已落盘 — session=workshop-1785766247025-kmpqjy |
| G1 | PASS | 生成结果已写入项目场景 — scenes=6 |
| G2 | PASS | 项目路径存在 — H:\soft\DraftHarbor\DraftHarbor Library\projects\dh-r18-real-app-20260803 |

## 生成摘要

| 步骤 | 字符数 | 耗时 |
|------|-------:|-----:|
| 写作正文 writer-prose | 699 | 11335ms |
| 摘要隔离 writer-summary | 30 | 1525ms |
| AITaskRunner rewrite | 182 | （见 metrics） |
| Workshop chat | 927 | 14433ms |

## 在软件中查看

**必须用仓库开发模式启动**（数据根 = 仓库目录），安装版 userData 里看不到本项目：

```bash
cd H:\soft\DraftHarbor
npm run desktop
```

1. 书架打开 **「R18 应用内真实验收 · 雨夜玄关」**（id: `dh-r18-real-app-20260803`）  
2. 阅读场景 01–05（主正文在「02 写作链路生成」）  
3. Workshop 打开「雨夜玄关 · 会话指令验收」  
4. 项目内另有 `REAL_APP_CANARY_README.md`

## 数据位置

- 项目：`H:/soft/DraftHarbor/DraftHarbor Library/projects/dh-r18-real-app-20260803`
- 原始：`.ai_state/draftharbor-r18-real-app-scenario-20260803/`
- Metrics：`docs/DRAFTHARBOR_R18_REAL_APP_SCENARIO_20260803-metrics.json`

## 正文摘录（写作链路）

```text
沈聿的手掌贴上她颈侧，指腹能感到脉搏跳得又快又乱。他没急着吻下去，拇指沿着林夏下颌线慢慢推，把她的脸抬起来。玄关柜的棱角硌在她后腰，她往前挪了半寸，膝盖碰到他的腿。

“冷？”他低声问。林夏的衬衫被雨洇湿了肩头，布料贴在锁骨上，透出皮肤的颜色。她摇头，伸手去解他衬衣最上面那颗扣子，指尖有点抖，试了两次才弄开。沈聿低头看她动作，呼吸沉了些，握住她的手腕按在柜面上，俯身含住她耳垂。

林夏闷哼一声，另一只手插进他头发里。他的发丝还带着潮气，凉丝丝缠在指间。沈聿的唇从耳垂滑到颈窝，舌尖尝到雨水和皮肤混合的淡咸味。林夏偏过头，把更多脖子让出来，肩头的衬衫领口被他的下巴蹭开，露出文胸的黑色蕾丝边。

他隔着布料吻她锁骨，手从她腕上松开，顺着腰侧往下，探进裙摆。林夏的裙子是薄呢料，沾了水变得沉甸甸的，他手指勾住裙边往上卷，掌心贴上大腿外侧。她的皮肤冰凉，他的手掌滚热，温差让她轻轻吸了口气。

“沈聿。”她叫他名字，声音压得很低，像是怕惊醒什么。他应了一声，嘴唇贴着她锁骨窝的凹陷处，能感到声带的震动传过来。窗外雨势忽然加大，雨点密集地砸在空调外机上，哐哐响成一片。

他借着那阵噪音把她整个人托起来，让她坐在玄关柜上。林夏的裙摆堆到腿根，她下意识并拢膝盖，沈聿却已经站在她两腿之间，手掌扣住她后腰，把她往前带。柜面上放着的钥匙串被碰掉，哗啦一声落在地砖上，谁也没去看。

他终于吻上来，不像之前那样试探。林夏的嘴唇有点干，他舔开那道缝隙，尝到她下午喝过的柠檬茶味道。她手指攥紧他衬衣前襟，把他拉得更近，膝盖夹住他腰侧。雨声盖住了呼吸和布料摩擦的细碎声响，整个玄关只剩下潮湿、昏暗和两个人交错的体温。
```

## Workshop 摘录

```text
好的，让我们聚焦于玄关那场戏，分析它潜在的感官空缺，并给出三条具体可写的建议。

在玄关这种半私密半公共、空间逼仄的场景里，感官细节的核心在于 **“侵入感”与“私密性”的冲突**。以下三条建议，旨在强化这种张力：

1.  **缺乏听觉细节：门外的世界与近在咫尺的呼吸。**
    *   **分析**：玄关是“外界”与“内室”的过渡。此刻听觉上如果只有两人的声音，就浪费了这个空间的特殊性。需要引入一墙之隔的“他者”作为背景，反衬近处的私密。
    *   **可直接写进正文的建议**：
        > 一门之隔，楼道里邻居的脚步声由远及近，又渐渐消失。这突如其来的干扰让两人的动作同时僵住。在骤然放大的死寂里，他粗重的呼吸就喷在她的后颈上，每一次灼热的气流都让她头皮发麻，那声音清晰得像是直接灌进了她的脑子里。

2.  **缺乏触觉细节：衣料与皮肤的摩擦，以及体温的对比。**
    *   **分析**：玄关的戏通常发生在进门或出门时，衣着往往尚未褪去。此时，衣料的窸窣、室外带来的冷空气与皮肤热度的对比，是极佳的触觉载体，能传递比裸露更强烈的欲望。
    *   **可直接写进正文的建议**：
        > 他把她抵在鞋柜上，急切地吻下去。她身上还带着屋外深夜的凉意，外套的布料冰冷光滑，而他的手却径直探入，隔着薄薄的羊绒衫，那滚烫的掌心烙印在她腰间的软肉上。冰凉的
```

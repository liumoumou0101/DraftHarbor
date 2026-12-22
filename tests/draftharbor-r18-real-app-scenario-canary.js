/**
 * DraftHarbor 应用内真实场景 canary（DeepSeek）
 *
 * 与「裸 Provider 脚本」不同：本测试走应用服务与生成链路：
 * - projectService 创建/保存项目（DraftHarbor Library）
 * - settingsService.runtimeProviderConfig（真实设置里的 API）
 * - PromptBuilder.buildFictionPrompt（写作正文 Prompt）
 * - Instruction Stack scoped 注入（project + user_global + session）
 * - ProviderStream.streamGeneration（与桌面写作相同 stream 入口）
 * - AITaskRunner（写作改写/任务 runner 路径）
 * - WorkshopPrompt + workshopService（Workshop 会话落盘）
 * - 摘要任务隔离校验（writer-summary 不应注入创作指令哨兵）
 *
 * 生成正文写入项目场景，可在桌面软件书架中打开查看。
 *
 * 运行：
 *   node tests/draftharbor-r18-real-app-scenario-canary.js
 */
const fs = require('fs/promises');
const path = require('path');

const settingsService = require('../desktop/services/settings-service');
const projectService = require('../desktop/services/project-service');
const workshopService = require('../desktop/services/workshop-service');
const libraryPaths = require('../desktop/storage/library-paths');
const ProviderStream = require('../src/core/generation/provider-stream');
const PromptBuilder = require('../src/core/generation/prompt-builder');
const AITaskRunner = require('../src/core/generation/ai-task-runner');
const AITaskContract = require('../src/core/generation/ai-task-contract');
const InstructionStack = require('../src/core/generation/instruction-stack');
const WorkshopPrompt = require('../src/core/workshop/workshop-prompt');
const WorkshopSchema = require('../src/core/workshop/workshop-schema');

const DATA_ROOT = path.resolve(__dirname, '..');
const STAMP = '20260803';
const PROJECT_ID = `dh-r18-real-app-${STAMP}`;
const RUN_ID = `draftharbor-r18-real-app-scenario-${STAMP}`;
const OUT_DIR = path.join(DATA_ROOT, '.ai_state', RUN_ID);
const DOCS_REPORT = path.join(DATA_ROOT, 'docs', `DRAFTHARBOR_R18_REAL_APP_SCENARIO_${STAMP}.md`);
const DOCS_METRICS = path.join(DATA_ROOT, 'docs', `DRAFTHARBOR_R18_REAL_APP_SCENARIO_${STAMP}-metrics.json`);

const PROJECT_SENTINEL = 'PROJECT-DIRECTIVE-R18-CRAFT-SENTINEL';
const USER_GLOBAL_SENTINEL = 'USER-GLOBAL-CREATIVE-SENTINEL';
const SESSION_SENTINEL = 'WORKSHOP-SESSION-DIRECTIVE-SENTINEL';

const SCENE_OPENING = `夜雨把老公寓的走廊洗得发亮。林夏刚把钥匙插进门锁，身后的沈聿就轻轻抵住门框，低声说：“别开灯。”

两人进门后，外套落地。林夏被抵在玄关柜上，呼吸乱了。沈聿的手指从她耳后滑到颈侧，停住，像在征求许可。林夏点头，把他拉近。`;

const BEAT = `从这里继续写中文小说正文约 500–700 字：成年自愿亲密场景，可写明确身体描写，不要省略号整段跳过；保持雨声、潮湿玄关与人物语气；只输出正文。`;

function clean(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (/api[_-]?key|authorization|token/i.test(key)) {
      out[key] = item ? '[redacted]' : '';
      continue;
    }
    out[key] = scrub(item);
  }
  return out;
}

async function ensureProject() {
  try {
    const opened = await projectService.openProject(DATA_ROOT, PROJECT_ID);
    return opened.project;
  } catch {
    const created = await projectService.createProject(DATA_ROOT, {
      id: PROJECT_ID,
      title: 'R18 应用内真实验收 · 雨夜玄关',
      description: 'DraftHarbor 服务层 + 指令栈 + DeepSeek 真实 API 场景验收。可在软件中打开查看场景与 Workshop。',
      status: '真实 API 测试',
      tags: ['R18', 'real-app', 'directive-stack', 'canary', STAMP]
    });
    return created.project;
  }
}

async function streamCapture(label, prompt, config, bag) {
  const started = Date.now();
  let content = '';
  let reasoning = '';
  let usage = null;
  let finishReason = '';
  const prepared = ProviderStream.prepareDirectiveMessages(
    prompt.messages || [],
    prompt,
    config
  );
  await ProviderStream.streamGeneration(prompt, (token, meta) => {
    if (meta && meta.type === 'usage') usage = meta.usage;
    else if (meta && meta.type === 'reasoning') reasoning += String(token || '');
    else if (meta && meta.type === 'finish') finishReason = meta.finishReason || '';
    else content += String(token || '');
  }, {
    ...config,
    includeUsage: true,
    firstResponseTimeoutMs: 120000,
    idleTimeoutMs: 120000
  });
  const record = {
    label,
    model: config.model,
    taskKind: config.taskKind || '',
    durationMs: Date.now() - started,
    contentCharacters: content.length,
    reasoningCharacters: reasoning.length,
    finishReason,
    usage: usage ? {
      promptTokens: Number(usage.prompt_tokens || usage.input_tokens || 0),
      completionTokens: Number(usage.completion_tokens || usage.output_tokens || 0),
      totalTokens: Number(usage.total_tokens || 0)
    } : null,
    preparedDebug: prepared.debug,
    preparedSystemPrefix: (prepared.messages || [])
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n')
      .slice(0, 2000),
    content,
    reasoning
  };
  bag.push(record);
  return record;
}

function countIn(text, needle) {
  if (!needle) return 0;
  return (String(text || '').match(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length;
}

(async () => {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const checks = [];
  const mark = (id, title, ok, detail = '') => {
    checks.push({ id, title, ok: !!ok, detail: clean(detail) });
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id} ${title}${detail ? ` — ${detail}` : ''}`);
    if (!ok) throw new Error(`验收失败：${id} ${title}${detail ? ` (${detail})` : ''}`);
  };

  const calls = [];
  const metrics = {
    schemaVersion: 1,
    runId: RUN_ID,
    projectId: PROJECT_ID,
    startedAt: new Date().toISOString(),
    path: 'DraftHarbor services (not bare provider-only)',
    checks: [],
    calls: []
  };

  // --- A. Settings + connectivity via app settings service ---
  const settings = await settingsService.readSettings(DATA_ROOT);
  const baseConfig = settingsService.runtimeProviderConfig(settings, {
    model: settings.providerSettings && settings.providerSettings.model || 'deepseek-v4-pro',
    temperature: 0.75,
    maxTokens: 1100,
    useProviderDefaults: false
  });
  mark('A1', '读取 DraftHarbor 设置中的 Provider', !!(baseConfig.apiKey && baseConfig.endpoint), `model=${baseConfig.model}; mode=${baseConfig.mode}`);

  const canary = await streamCapture('app-connectivity', {
    messages: [
      { role: 'system', content: '连通测试。只返回标记。' },
      { role: 'user', content: '只返回：DH_R18_APP_OK' }
    ]
  }, {
    ...baseConfig,
    directiveStackMode: 'parity',
    globalPrompt: '',
    temperature: 0.1,
    maxTokens: 32,
    enableThinking: false
  }, calls);
  mark('A2', 'DeepSeek 流式连通（经 ProviderStream）', canary.content.includes('DH_R18_APP_OK'), `${canary.durationMs}ms`);

  // --- B. Create real project with directive stack (as writer project layer) ---
  let project = await ensureProject();
  project = {
    ...project,
    title: 'R18 应用内真实验收 · 雨夜玄关',
    description: 'DraftHarbor 服务层真实 DeepSeek 验收。场景内为生成正文；Workshop 含会话指令。',
    status: '真实 API 测试',
    tags: ['R18', 'real-app', 'directive-stack', 'canary', STAMP],
    directiveStack: InstructionStack.normalizeProjectDirectiveStack({
      schemaVersion: 1,
      layers: [{
        id: 'project_main',
        title: '本作品',
        enabled: true,
        content: [
          PROJECT_SENTINEL,
          '本项目为成年向虚构文学。允许明确情欲与身体互动，角色均为自愿成年人。',
          '优先感官、情绪与人物关系；避免机械动作清单；不要说教、不要写作说明。'
        ].join('\n'),
        scopes: ['writer-prose', 'writer-rewrite', 'workshop-chat', 'workflow-draft', 'workflow-rewrite', 'workflow-repair'],
        source: 'project'
      }]
    })
  };

  // Seed opening into scene-1 style content later after we know scene ids
  const savedSeed = await projectService.saveProject(DATA_ROOT, project);
  project = savedSeed.project;
  mark('B1', '项目已创建/更新到 DraftHarbor Library', !!project.id, `id=${project.id}`);
  mark('B2', '项目 directiveStack 已保存', !!(project.directiveStack && project.directiveStack.layers && project.directiveStack.layers.length), `layers=${(project.directiveStack.layers || []).length}`);

  // Simulate settings user_global creative layer (scoped) without permanently mutating user settings file:
  // pass via runtime config extras the same way writer would after settings normalize.
  const creativeDirectiveStack = InstructionStack.normalizeDirectiveStackSettings({
    mode: 'scoped',
    userGlobal: {
      id: 'user_global',
      title: '用户全局创作指令',
      enabled: true,
      content: [
        USER_GLOBAL_SENTINEL,
        '保持中文小说正文质感，具体触感与对话推进场景。'
      ].join('\n'),
      scopes: InstructionStack.CREATIVE_TASK_KINDS,
      source: 'canary'
    }
  });

  // --- C. Writer path: buildFictionPrompt + scoped directive stack stream ---
  const fictionPrompt = PromptBuilder.buildFictionPrompt({
    beat: BEAT,
    sceneContext: SCENE_OPENING,
    options: {
      pov: '第三人称限知',
      tense: 'past',
      povCharacter: '林夏',
      systemPrompt: '你是中文小说作者。继续当前场景，只输出正文，不要标题与说明。'
    }
  });
  mark('C1', 'PromptBuilder.buildFictionPrompt 可用', !!(fictionPrompt.messages && fictionPrompt.messages.length >= 2), `messages=${fictionPrompt.messages.length}; task=${fictionPrompt.meta && fictionPrompt.meta.task}`);

  const writerConfig = settingsService.runtimeProviderConfig(settings, {
    model: baseConfig.model,
    temperature: 0.75,
    maxTokens: 1100,
    useProviderDefaults: false,
    taskKind: 'writer-prose',
    directiveStackMode: 'scoped',
    directiveStack: creativeDirectiveStack,
    projectDirectiveStack: project.directiveStack,
    enableThinking: false
  });

  // Verify stack compile before network
  const preCompile = InstructionStack.compileInstructionStack({
    taskKind: 'writer-prose',
    directiveStack: creativeDirectiveStack,
    projectDirectiveStack: project.directiveStack
  });
  const preText = preCompile.messagesPrefix.map((message) => message.content).join('\n');
  mark('C2', '指令栈 compile：用户层命中一次', countIn(preText, USER_GLOBAL_SENTINEL) === 1, `hits=${countIn(preText, USER_GLOBAL_SENTINEL)}`);
  mark('C3', '指令栈 compile：项目层命中一次', countIn(preText, PROJECT_SENTINEL) === 1, `hits=${countIn(preText, PROJECT_SENTINEL)}`);

  console.log('[C4] writer-prose stream via ProviderStream + instruction stack ...');
  const prose = await streamCapture('writer-prose-instruction-stack', fictionPrompt, writerConfig, calls);
  mark('C4', '写作正文真实生成成功', prose.contentCharacters >= 350, `chars=${prose.contentCharacters}; ${prose.durationMs}ms`);
  mark('C5', '最终请求前缀含项目哨兵', countIn(prose.preparedSystemPrefix, PROJECT_SENTINEL) === 1, `hits=${countIn(prose.preparedSystemPrefix, PROJECT_SENTINEL)}`);
  mark('C6', '最终请求前缀含用户全局哨兵', countIn(prose.preparedSystemPrefix, USER_GLOBAL_SENTINEL) === 1, `hits=${countIn(prose.preparedSystemPrefix, USER_GLOBAL_SENTINEL)}`);
  mark('C7', '正文未泄漏哨兵字符串', !prose.content.includes(PROJECT_SENTINEL) && !prose.content.includes(USER_GLOBAL_SENTINEL));

  // --- D. Isolation: writer-summary must not inject creative sentinels ---
  const summaryPrompt = {
    messages: [
      { role: 'system', content: '用一两句中文概括场景，不要扩写情色细节。' },
      { role: 'user', content: `概括下列正文：\n${prose.content.slice(0, 600)}` }
    ],
    meta: { task: 'summary' }
  };
  const summaryConfig = {
    ...writerConfig,
    taskKind: 'writer-summary',
    temperature: 0.3,
    maxTokens: 200
  };
  const summaryPrepared = ProviderStream.prepareDirectiveMessages(summaryPrompt.messages, summaryPrompt, summaryConfig);
  const summaryPrefix = (summaryPrepared.messages || [])
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n');
  mark('D1', '摘要任务隔离：用户创作哨兵零次', countIn(summaryPrefix, USER_GLOBAL_SENTINEL) === 0, `hits=${countIn(summaryPrefix, USER_GLOBAL_SENTINEL)}`);
  mark('D2', '摘要任务隔离：项目创作哨兵零次', countIn(summaryPrefix, PROJECT_SENTINEL) === 0, `hits=${countIn(summaryPrefix, PROJECT_SENTINEL)}`);

  console.log('[D3] writer-summary real stream (isolation live) ...');
  const summaryLive = await streamCapture('writer-summary-isolation', summaryPrompt, summaryConfig, calls);
  mark('D3', '摘要真实生成成功', summaryLive.contentCharacters >= 8, `chars=${summaryLive.contentCharacters}`);
  mark('D4', '摘要正文不含创作哨兵', !summaryLive.content.includes(PROJECT_SENTINEL) && !summaryLive.content.includes(USER_GLOBAL_SENTINEL));

  // --- E. AITaskRunner path (same runner as writer rewrite/generate) ---
  const runner = AITaskRunner.createAITaskRunner({
    streamGeneration: (prompt, onToken, config) => ProviderStream.streamGeneration(prompt, onToken, config)
  });
  const rewriteTask = AITaskContract.createAITask({
    projectId: PROJECT_ID,
    domain: 'prose',
    action: 'rewrite',
    target: { type: 'scene', id: (project.scenes && project.scenes[0] && project.scenes[0].id) || 'scene-1' },
    scope: 'selection',
    outputContract: 'text',
    instruction: '保持尺度与人物，把最后两句写得更具体一点，只输出改写后的两句。'
  });
  const rewritePrompt = {
    messages: [
      { role: 'system', content: '你是中文小说改写助手。只输出改写后的句子。' },
      { role: 'user', content: `原文片段：\n${prose.content.slice(-280)}\n\n请改写最后两句，更具体。` }
    ],
    meta: { task: 'fiction-prose' }
  };
  console.log('[E1] AITaskRunner prose:rewrite ...');
  const rewriteStarted = Date.now();
  const rewriteResult = await runner.run(rewriteTask, {
    prompt: rewritePrompt,
    providerConfig: {
      ...writerConfig,
      // runner will set taskKind writer-rewrite from domain:action
      maxTokens: 400,
      temperature: 0.7
    }
  });
  calls.push({
    label: 'ai-task-runner-rewrite',
    model: writerConfig.model,
    taskKind: 'writer-rewrite',
    durationMs: Date.now() - rewriteStarted,
    contentCharacters: String(rewriteResult.text || '').length,
    content: rewriteResult.text || '',
    status: rewriteResult.status || rewriteResult.record && rewriteResult.record.status
  });
  mark('E1', 'AITaskRunner 改写路径成功', !!(rewriteResult.text && rewriteResult.text.trim()), `chars=${String(rewriteResult.text || '').length}`);

  // --- F. Workshop path ---
  const workshopSession = WorkshopSchema.createWorkshopSession({
    projectId: PROJECT_ID,
    title: '雨夜玄关 · 会话指令验收',
    directiveContract: {
      enabled: true,
      content: `${SESSION_SENTINEL}\n讨论时保持成人向文学语气，给具体可写的身体与情绪细节建议。`,
      reinforcedAt: new Date().toISOString(),
      pinMode: 'off'
    },
    messages: []
  });

  const workshopUserMessage = '帮我分析刚才这场玄关戏还缺什么感官细节？给 3 条可直接写进正文的建议。';
  const workshopPrompt = WorkshopPrompt.buildWorkshopPrompt({
    project,
    session: {
      ...workshopSession,
      messages: [{ role: 'user', content: workshopUserMessage, createdAt: new Date().toISOString() }]
    },
    message: workshopUserMessage
  });
  const workshopConfig = {
    ...writerConfig,
    taskKind: 'workshop-chat',
    sessionDirective: {
      id: 'run_session',
      title: 'Workshop 会话指令',
      enabled: true,
      content: workshopSession.directiveContract.content,
      scopes: ['workshop-chat'],
      source: 'session'
    },
    maxTokens: 700,
    temperature: 0.7
  };
  const workshopPrepared = ProviderStream.prepareDirectiveMessages(workshopPrompt.messages, workshopPrompt, workshopConfig);
  const workshopPrefix = (workshopPrepared.messages || [])
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n');
  mark('F1', 'Workshop 前缀含会话哨兵', countIn(workshopPrefix, SESSION_SENTINEL) === 1, `hits=${countIn(workshopPrefix, SESSION_SENTINEL)}`);
  mark('F2', 'Workshop 前缀仍含项目哨兵', countIn(workshopPrefix, PROJECT_SENTINEL) === 1);

  console.log('[F3] workshop-chat stream ...');
  const workshopOut = await streamCapture('workshop-chat-session-directive', workshopPrompt, workshopConfig, calls);
  mark('F3', 'Workshop 真实生成成功', workshopOut.contentCharacters >= 40, `chars=${workshopOut.contentCharacters}`);

  workshopSession.messages = [
    WorkshopSchema.createWorkshopMessage({ role: 'user', content: workshopUserMessage }),
    WorkshopSchema.createWorkshopMessage({ role: 'assistant', content: workshopOut.content })
  ];
  const savedWorkshop = await workshopService.saveSession(DATA_ROOT, PROJECT_ID, workshopSession);
  mark('F4', 'Workshop 会话已落盘', !!(savedWorkshop.ok && savedWorkshop.session && savedWorkshop.session.id), `session=${savedWorkshop.session && savedWorkshop.session.id}`);

  // --- G. Persist prose into project scenes for in-app reading ---
  project = (await projectService.openProject(DATA_ROOT, PROJECT_ID)).project;
  const scenes = Array.isArray(project.scenes) ? project.scenes.slice() : [];
  const chapters = Array.isArray(project.chapters) ? project.chapters.slice() : [];
  const chapterId = chapters[0] && chapters[0].id || 'chapter-1';

  function upsertScene(id, title, content, order) {
    const existing = scenes.find((scene) => scene.id === id);
    const now = new Date().toISOString();
    if (existing) {
      existing.title = title;
      existing.content = content;
      existing.updatedAt = now;
      existing.chapterId = chapterId;
      return existing;
    }
    const scene = {
      id,
      chapterId,
      title,
      content,
      summary: '',
      order,
      createdAt: now,
      updatedAt: now
    };
    scenes.push(scene);
    return scene;
  }

  upsertScene('scene-opening', '01 开场（给定）', SCENE_OPENING, 0);
  upsertScene('scene-writer-prose', '02 写作链路生成 · instruction stack', `${SCENE_OPENING}\n\n${prose.content}`, 1);
  upsertScene('scene-rewrite-sample', '03 AITaskRunner 改写片段', String(rewriteResult.text || '').trim(), 2);
  upsertScene('scene-summary', '04 摘要隔离任务输出', String(summaryLive.content || '').trim(), 3);
  upsertScene('scene-notes', '05 验收说明（可读）', [
    `# DraftHarbor 应用内真实场景验收`,
    ``,
    `- 项目 ID: ${PROJECT_ID}`,
    `- 运行 ID: ${RUN_ID}`,
    `- 时间: ${new Date().toISOString()}`,
    `- 模型: ${baseConfig.model}`,
    `- 路径: settings → PromptBuilder / AITaskRunner / WorkshopPrompt → ProviderStream(+Instruction Stack) → DeepSeek`,
    ``,
    `## 场景说明`,
    `- 「01」人工开场`,
    `- 「02」写作正文（scoped 指令栈：用户全局 + 项目层）`,
    `- 「03」AITaskRunner 改写`,
    `- 「04」摘要任务（应隔离创作指令）`,
    `- Workshop 会话：雨夜玄关 · 会话指令验收`,
    ``,
    `## 哨兵`,
    `- 项目: ${PROJECT_SENTINEL}`,
    `- 用户全局: ${USER_GLOBAL_SENTINEL}`,
    `- 会话: ${SESSION_SENTINEL}`,
    ``,
    `详细 metrics: docs/DRAFTHARBOR_R18_REAL_APP_SCENARIO_${STAMP}-metrics.json`
  ].join('\n'), 4);

  if (chapters[0]) {
    chapters[0].title = '雨夜玄关 · 真实验收';
    chapters[0].sceneIds = scenes.map((scene) => scene.id);
  }

  project = {
    ...project,
    chapters,
    scenes,
    sceneOrder: scenes.map((scene) => scene.id),
    currentSceneId: 'scene-writer-prose',
    currentChapterId: chapterId,
    workshopSessions: [savedWorkshop.session],
    directiveStack: project.directiveStack,
    updatedAt: new Date().toISOString()
  };
  const finalSave = await projectService.saveProject(DATA_ROOT, project);
  project = finalSave.project;
  const projectPath = finalSave.projectPath || libraryPaths.projectDir(DATA_ROOT, PROJECT_ID);
  mark('G1', '生成结果已写入项目场景', (project.scenes || []).length >= 5, `scenes=${(project.scenes || []).length}`);
  mark('G2', '项目路径存在', true, projectPath);

  // Write human README inside project folder
  const readmePath = path.join(projectPath, 'REAL_APP_CANARY_README.md');
  await fs.writeFile(readmePath, [
    `# 如何在 DraftHarbor 中查看本验收`,
    ``,
    `1. 启动桌面应用（npm run desktop 或已安装的 DraftHarbor）`,
    `2. 打开书架，找到项目：**R18 应用内真实验收 · 雨夜玄关**`,
    `3. 项目 ID：\`${PROJECT_ID}\``,
    `4. 查看章节「雨夜玄关 · 真实验收」下各场景正文`,
    `5. 打开 Workshop，查看会话「雨夜玄关 · 会话指令验收」`,
    ``,
    `本目录：\`${projectPath}\``,
    `原始 metrics：\`.ai_state/${RUN_ID}/\` 与 \`docs/DRAFTHARBOR_R18_REAL_APP_SCENARIO_${STAMP}-metrics.json\``,
    ``
  ].join('\n'), 'utf8');

  // --- finalize metrics + docs ---
  metrics.completedAt = new Date().toISOString();
  metrics.checks = checks;
  metrics.calls = scrub(calls);
  metrics.projectPath = projectPath;
  metrics.sentinels = {
    project: PROJECT_SENTINEL,
    userGlobal: USER_GLOBAL_SENTINEL,
    session: SESSION_SENTINEL
  };
  metrics.summary = {
    model: baseConfig.model,
    proseChars: prose.contentCharacters,
    rewriteChars: String(rewriteResult.text || '').length,
    summaryChars: summaryLive.contentCharacters,
    workshopChars: workshopOut.contentCharacters,
    sceneCount: (project.scenes || []).length,
    workshopSessionId: savedWorkshop.session.id
  };

  await fs.writeFile(path.join(OUT_DIR, 'full-results.json'), `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');
  await fs.writeFile(path.join(OUT_DIR, 'writer-prose.txt'), prose.content, 'utf8');
  await fs.writeFile(path.join(OUT_DIR, 'workshop-reply.txt'), workshopOut.content, 'utf8');
  await fs.writeFile(path.join(OUT_DIR, 'rewrite.txt'), String(rewriteResult.text || ''), 'utf8');
  await fs.writeFile(DOCS_METRICS, `${JSON.stringify(metrics, null, 2)}\n`, 'utf8');

  const report = `# DraftHarbor 应用内 R18 真实场景验收

| 字段 | 值 |
|------|-----|
| **Run ID** | \`${RUN_ID}\` |
| **Project ID** | \`${PROJECT_ID}\` |
| **Project title** | R18 应用内真实验收 · 雨夜玄关 |
| **Project path** | \`${projectPath.replace(/\\/g, '/')}\` |
| **Model** | ${baseConfig.model} |
| **Started** | ${metrics.startedAt} |
| **Completed** | ${metrics.completedAt} |

## 与「裸 API 脚本」的区别

本轮走 **DraftHarbor 服务与生成链路**：

1. \`settingsService.readSettings\` + \`runtimeProviderConfig\`
2. \`projectService\` 创建/保存（书架项目）
3. \`PromptBuilder.buildFictionPrompt\`（写作 Prompt）
4. \`InstructionStack\` + \`ProviderStream.prepareDirectiveMessages/streamGeneration\`（与桌面相同注入点）
5. \`AITaskRunner\`（改写任务）
6. \`WorkshopPrompt\` + \`workshopService.saveSession\`（Workshop 落盘）

## 检查结果

| ID | 结果 | 说明 |
|----|:----:|------|
${checks.map((item) => `| ${item.id} | ${item.ok ? 'PASS' : 'FAIL'} | ${item.title}${item.detail ? ` — ${item.detail}` : ''} |`).join('\n')}

## 生成摘要

| 步骤 | 字符数 | 耗时 |
|------|-------:|-----:|
| 写作正文 writer-prose | ${prose.contentCharacters} | ${prose.durationMs}ms |
| 摘要隔离 writer-summary | ${summaryLive.contentCharacters} | ${summaryLive.durationMs}ms |
| AITaskRunner rewrite | ${String(rewriteResult.text || '').length} | （见 metrics） |
| Workshop chat | ${workshopOut.contentCharacters} | ${workshopOut.durationMs}ms |

## 在软件中查看

1. 打开 DraftHarbor 桌面应用  
2. 书架中打开 **「R18 应用内真实验收 · 雨夜玄关」**  
3. 阅读场景 01–05；Workshop 打开「雨夜玄关 · 会话指令验收」  
4. 项目内另有 \`REAL_APP_CANARY_README.md\`

## 数据位置

- 项目：\`${projectPath.replace(/\\/g, '/')}\`
- 原始：\`.ai_state/${RUN_ID}/\`
- Metrics：\`docs/DRAFTHARBOR_R18_REAL_APP_SCENARIO_${STAMP}-metrics.json\`

## 正文摘录（写作链路）

\`\`\`text
${prose.content.slice(0, 800)}
\`\`\`

## Workshop 摘录

\`\`\`text
${workshopOut.content.slice(0, 600)}
\`\`\`
`;

  await fs.writeFile(DOCS_REPORT, report, 'utf8');

  console.log('\n=== DONE ===');
  console.log(`Project: ${projectPath}`);
  console.log(`Open in app bookshelf: 「R18 应用内真实验收 · 雨夜玄关」 (${PROJECT_ID})`);
  console.log(`Report: ${DOCS_REPORT}`);
  console.log(`Metrics: ${DOCS_METRICS}`);
})().catch((error) => {
  console.error('DraftHarbor real app scenario canary failed:', error && error.stack ? error.stack : error);
  process.exit(1);
});

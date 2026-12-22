/**
 * 对照写作区「续写」和「改写」真正发出去的提示词，并各打一次真实 API。
 *
 * 运行：node tests/writer-continue-vs-rewrite-prompt-compare.js
 */
const path = require('path');

const settingsService = require('../desktop/services/settings-service');
const PromptBuilder = require('../src/core/generation/prompt-builder');
const PromptTemplateSchema = require('../src/core/prompt/prompt-template-schema');
const ProviderStream = require('../src/core/generation/provider-stream');
const InstructionStack = require('../src/core/generation/instruction-stack');

const DATA_ROOT = path.resolve(__dirname, '..');

const SCENE = [
  '雨把老公寓走廊洗得发亮。林夏刚把钥匙插进门锁，身后的沈聿轻轻抵住门框，低声说：“别开灯。”',
  '',
  '两人进门后外套落地。林夏被抵在玄关柜上，呼吸乱了。沈聿的手指从她耳后滑到颈侧，停住，像在征求许可。'
].join('\n');

const SELECTED = '林夏被抵在玄关柜上，呼吸乱了。';
const BEAT = '接着往下写：她点头把他拉近，但先把今晚的话说清楚。只输出小说正文。';

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function roleMap(messages) {
  const map = { system: [], user: [], assistant: [], other: [] };
  for (const message of messages || []) {
    const role = message && message.role ? message.role : 'other';
    (map[role] || map.other).push(clean(message && message.content));
  }
  return map;
}

function summarizePrompt(label, messages) {
  const roles = roleMap(messages);
  const all = (messages || []).map((message) => clean(message && message.content)).join('\n');
  return {
    label,
    messageCount: (messages || []).length,
    systemChars: roles.system.join('\n').length,
    userChars: roles.user.join('\n').length,
    totalChars: all.length,
    hasContinueMarkers: /CURRENT SCENE SO FAR|BEAT TO EXPAND|PROMPT TEMPLATE START|接着当前正文往下写/.test(all),
    hasRewriteMarkers: /你是小说编辑助手|需要改写的文本|改写要求：|请只输出改写后的文本/.test(all),
    systemPreview: roles.system.join('\n\n---\n\n').slice(0, 500),
    userPreview: roles.user.join('\n\n---\n\n').slice(0, 800)
  };
}

function buildContinuePrompt() {
  const template = PromptTemplateSchema.defaultPromptTemplates('prose')[0];
  return PromptBuilder.buildFictionPrompt({
    beat: BEAT,
    sceneContext: SCENE,
    options: {
      povCharacter: '林夏',
      pov: '3rd person limited',
      tense: 'past',
      systemPrompt: template.systemContent || '',
      prosePrompt: template.content || '',
      lengthHint: 'natural'
    }
  });
}

function buildRewritePrompt() {
  const preset = PromptTemplateSchema.rewritePresetByKey('balanced-polish');
  const instruction = (preset && preset.content) || '';
  const start = SCENE.indexOf(SELECTED);
  const contextChars = 1200;
  const contextStart = Math.max(0, start - contextChars);
  const contextEnd = Math.min(SCENE.length, start + SELECTED.length + contextChars);
  return {
    messages: [
      {
        role: 'system',
        content: '你是小说编辑助手。只输出改写后的正文，不要解释，不要加标题。'
      },
      {
        role: 'user',
        content: [
          `改写要求：${instruction}`,
          '',
          `当前场景上下文：\n${SCENE.slice(contextStart, contextEnd)}`,
          '',
          `需要改写的文本：\n${SELECTED}`,
          '',
          '请只输出改写后的文本：'
        ].join('\n')
      }
    ],
    asString() {
      return this.messages.map((message) => `<|im_start|>${message.role}\n${message.content}<|im_end|>`).join('\n');
    }
  };
}

function prepareSent(prompt, config) {
  return ProviderStream.prepareDirectiveMessages(prompt.messages || [], prompt, config);
}

async function streamOnce(label, prompt, config) {
  const started = Date.now();
  let content = '';
  let reasoning = '';
  let usage = null;
  let finishReason = '';
  try {
    await ProviderStream.streamGeneration(prompt, (token, meta) => {
      if (meta && meta.type === 'usage') usage = meta.usage;
      else if (meta && meta.type === 'reasoning') reasoning += String(token || '');
      else if (meta && meta.type === 'finish') finishReason = String(meta.finishReason || '');
      else content += String(token || '');
    }, {
      ...config,
      includeUsage: true,
      firstResponseTimeoutMs: 120000,
      idleTimeoutMs: 120000
    });
    return {
      label,
      ok: true,
      durationMs: Date.now() - started,
      chars: content.length,
      finishReason,
      usage: usage ? {
        promptTokens: Number(usage.prompt_tokens || usage.input_tokens || 0),
        completionTokens: Number(usage.completion_tokens || usage.output_tokens || 0)
      } : null,
      reasoningChars: reasoning.length,
      content,
      error: ''
    };
  } catch (error) {
    return {
      label,
      ok: false,
      durationMs: Date.now() - started,
      chars: content.length,
      finishReason,
      usage: usage ? {
        promptTokens: Number(usage.prompt_tokens || usage.input_tokens || 0),
        completionTokens: Number(usage.completion_tokens || usage.output_tokens || 0)
      } : null,
      reasoningChars: reasoning.length,
      content,
      error: error && error.message ? error.message : String(error)
    };
  }
}

function printBlock(title, text) {
  console.log(`\n===== ${title} =====`);
  console.log(clean(text));
}

(async () => {
  const settings = await settingsService.readSettings(DATA_ROOT);
  const provider = settings.providerSettings || {};
  if (!provider.apiKey) {
    throw new Error('没有可用的 API Key。请先在稿湾设置里保存云端写作连接。');
  }

  const continuePrompt = buildContinuePrompt();
  const rewritePrompt = buildRewritePrompt();

  const continuePreview = summarizePrompt('续写预览（未注入指令栈）', continuePrompt.messages);
  const rewritePreview = summarizePrompt('改写预览（未注入指令栈）', rewritePrompt.messages);

  const continueConfig = settingsService.runtimeProviderConfig(settings, {
    temperature: 0.7,
    maxTokens: 700,
    useProviderDefaults: false,
    enableThinking: false,
    taskKind: 'writer-prose',
    directiveStackMode: 'scoped',
    directiveStack: settings.directiveStack
  });
  const rewriteConfig = {
    ...continueConfig,
    maxTokens: 400,
    taskKind: 'writer-rewrite'
  };

  const continueSent = prepareSent(continuePrompt, continueConfig);
  const rewriteSent = prepareSent(rewritePrompt, rewriteConfig);
  const continueSentSummary = summarizePrompt('续写发送（含指令栈）', continueSent.messages);
  const rewriteSentSummary = summarizePrompt('改写发送（含指令栈）', rewriteSent.messages);

  const continueCompile = InstructionStack.compileInstructionStack({
    taskKind: 'writer-prose',
    directiveStack: settings.directiveStack
  });
  const rewriteCompile = InstructionStack.compileInstructionStack({
    taskKind: 'writer-rewrite',
    directiveStack: settings.directiveStack
  });

  console.log('=== 续写 vs 改写提示词对照 ===');
  console.log(`provider=${provider.provider || ''} model=${continueConfig.model || provider.model || ''}`);
  console.log(`指令栈续写层=${(continueCompile.appliedLayers || []).map((layer) => layer.id).join(',') || '(无)'}`);
  console.log(`指令栈改写层=${(rewriteCompile.appliedLayers || []).map((layer) => layer.id).join(',') || '(无)'}`);

  for (const item of [continuePreview, rewritePreview, continueSentSummary, rewriteSentSummary]) {
    console.log(`\n--- ${item.label} ---`);
    console.log(`messages=${item.messageCount} system=${item.systemChars}字 user=${item.userChars}字 total=${item.totalChars}字`);
    console.log(`续写标记=${item.hasContinueMarkers} 改写标记=${item.hasRewriteMarkers}`);
    printBlock(`${item.label} · system 前 500 字`, item.systemPreview);
    printBlock(`${item.label} · user 前 800 字`, item.userPreview);
  }

  console.log('\n[API] 续写 writer-prose ...');
  const continueOut = await streamOnce('continue', continuePrompt, continueConfig);
  printBlock(
    `续写输出 ok=${continueOut.ok} ${continueOut.chars}字 ${continueOut.durationMs}ms${continueOut.error ? ` error=${continueOut.error}` : ''}`,
    continueOut.content || continueOut.error || '(空)'
  );

  console.log(`[API] 改写 writer-rewrite ...`);
  let rewriteOut = await streamOnce('rewrite', rewritePrompt, rewriteConfig);
  if (!rewriteOut.ok || !clean(rewriteOut.content)) {
    console.log('[API] 改写第一次无正文，降低温度重试一次 ...');
    rewriteOut = await streamOnce('rewrite-retry', rewritePrompt, { ...rewriteConfig, temperature: 0.4, maxTokens: 500 });
  }
  printBlock(
    `改写输出 ok=${rewriteOut.ok} ${rewriteOut.chars}字 ${rewriteOut.durationMs}ms${rewriteOut.error ? ` error=${rewriteOut.error}` : ''}`,
    rewriteOut.content || rewriteOut.error || '(空)'
  );

  const continueLooksLikeNewProse = continueOut.content.length > SELECTED.length * 2
    && !continueOut.content.trim().startsWith(SELECTED.slice(0, 8));
  const rewriteStaysOnSelection = rewriteOut.content.includes('玄关') || rewriteOut.content.includes('呼吸');
  const rewriteDidNotContinuePlot = !/点头|把话说清|今晚/.test(rewriteOut.content);

  console.log('\n===== 粗判断 =====');
  console.log(`续写预览含续写契约、不含改写契约: ${continuePreview.hasContinueMarkers && !continuePreview.hasRewriteMarkers}`);
  console.log(`改写预览含改写契约、不含续写契约: ${rewritePreview.hasRewriteMarkers && !rewritePreview.hasContinueMarkers}`);
  console.log(`续写输出像往下写新正文: ${continueLooksLikeNewProse} chars=${continueOut.chars}`);
  console.log(`改写输出仍落在选区意象: ${rewriteStaysOnSelection} chars=${rewriteOut.chars}`);
  console.log(`改写没有去写续写 beat（点头/把话说清/今晚）: ${rewriteDidNotContinuePlot}`);
  if (continueOut.usage || rewriteOut.usage) {
    console.log(`续写 tokens in/out=${continueOut.usage && continueOut.usage.promptTokens}/${continueOut.usage && continueOut.usage.completionTokens}`);
    console.log(`改写 tokens in/out=${rewriteOut.usage && rewriteOut.usage.promptTokens}/${rewriteOut.usage && rewriteOut.usage.completionTokens}`);
  }
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});

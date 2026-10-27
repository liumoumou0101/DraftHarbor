const { randomUUID } = require('crypto');

function invalid(message) { throw Object.assign(new Error(message), { statusCode: 400 }); }
function fields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label} 必须是对象`);
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid(`${label} 包含不允许的字段`);
}
function text(value, label, max = 2000, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max) invalid(`${label} 内容无效或超出限制`);
  return value;
}
function list(value, label, max, normalize) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) invalid(`${label} 数量超出限制`);
  return value.map(normalize);
}
function normalizeContext(value, scenes, entries) {
  if (value === undefined) return null;
  fields(value, ['kind', 'sceneId', 'entryId', 'title', 'text', 'truncated'], '讨论来源');
  if (!['scene', 'selection', 'entry', 'candidate', 'project'].includes(value.kind)) invalid('讨论来源类型无效');
  for (const [key, collection] of [['sceneId', scenes], ['entryId', entries]]) {
    if (value[key] !== undefined && !collection.has(text(value[key], '来源 ID', 200))) invalid('讨论来源不属于当前项目');
  }
  if (value.kind === 'scene' && !value.sceneId) invalid('场景来源需要场景 ID');
  if (value.kind === 'entry' && !value.entryId) invalid('资料来源需要资料 ID');
  if (value.truncated !== undefined && typeof value.truncated !== 'boolean') invalid('来源截断标记无效');
  return { ...value, title: text(value.title, '来源标题', 500, true), text: text(value.text, '来源文字', 32000, true) };
}
function sourceStrings(item) {
  // Match a quote inside one actual textual field, never serialized keys or metadata IDs.
  return ['title', 'content', 'body', 'summary', 'tags', 'aliases', 'characterProfile'].flatMap((key) => {
    const value = item[key];
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.filter((part) => typeof part === 'string');
    return value && typeof value === 'object' ? Object.values(value).filter((part) => typeof part === 'string') : [];
  });
}
function normalizeArtifacts(value, read) {
  if (value === undefined) return undefined;
  fields(value, ['evidence', 'branches', 'handoff', 'reminders'], '搭档提案');
  function grounded(item, reminder = false) {
    fields(item, reminder ? ['text', 'kind', 'id', 'quote'] : ['kind', 'id', 'quote', 'note'], '依据');
    if (!['scene', 'entry'].includes(item.kind)) invalid('依据来源类型无效');
    const id = text(item.id, '依据 ID', 200);
    const quote = text(item.quote, '原文引用', 4000);
    const source = read.get(`${item.kind}:${id}`);
    if (!source || !sourceStrings(source.item).some((part) => part.includes(quote))) invalid('依据必须引用本轮完整读取来源中的准确原文');
    return { kind: item.kind, id, quote, ...(reminder ? { text: text(item.text, '提醒') } : item.note !== undefined ? { note: text(item.note, '依据说明', 2000, true) } : {}) };
  }
  const result = {
    evidence: list(value.evidence, '依据', 20, (item) => grounded(item)),
    branches: list(value.branches, '分支（最多三个）', 3, (item) => {
      fields(item, ['title', 'action', 'cost', 'consequence', 'beats'], '分支');
      return { id: randomUUID(), title: text(item.title, '分支标题', 200), action: text(item.action, '行动'), cost: text(item.cost, '代价'), consequence: text(item.consequence, '后果'), beats: list(item.beats, '情节节拍', 12, (beat) => text(beat, '情节节拍')) };
    }),
    reminders: list(value.reminders, '提醒', 20, (item) => grounded(item, true))
  };
  if (value.handoff !== undefined) {
    fields(value.handoff, ['intent', 'notes'], '写作准备');
    result.handoff = { intent: text(value.handoff.intent, '写作意图', 4000), notes: text(value.handoff.notes, '写作要求', 8000, true) };
  }
  return result;
}
function planningMemory(session) {
  const decisions = session.companion && session.companion.decisions;
  if (!Array.isArray(decisions)) return [];
  // Only bound the per-run projection; the durable author history stays intact.
  // Count serialized characters because escaping also consumes the prompt budget.
  const memory = [];
  let chars = 2;
  for (let index = decisions.length - 1; index >= 0; index -= 1) {
    const item = decisions[index];
    if (!item || !['accepted', 'rejected', 'superseded'].includes(item.status)) continue;
    const entry = { status: item.status, text: String(item.text || '').slice(0, 4000), reason: String(item.reason || '').slice(0, 2000) };
    const size = JSON.stringify(entry).length + (memory.length ? 1 : 0);
    if (chars + size > 24000) break;
    memory.push(entry);
    chars += size;
  }
  return memory;
}
module.exports = { normalizeContext, normalizeArtifacts, planningMemory };

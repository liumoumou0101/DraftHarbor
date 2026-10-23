const crypto = require("crypto");
function digest(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}
function id() {
  return crypto.randomUUID();
}
function bounded(value, max = 100000) {
  const text = String(value ?? "");
  if (text.length > max) throw new Error("文本超过长度限制");
  return text;
}
function brief(input = {}) {
  const out = {};
  for (const key of [
    "intent",
    "outcome",
    "boundaries",
    "seedText",
    "protectedText",
    "styleExample",
    "styleNotes",
  ])
    out[key] = bounded(input[key], 20000);
  out.entryMode = ["intent", "dialogue", "freewrite"].includes(input.entryMode)
    ? input.entryMode
    : "intent";
  out.targetChars = Math.max(
    100,
    Math.min(10000, Number(input.targetChars) || 1500),
  );
  return out;
}
function protectionIssues(text, protectedText) {
  return String(protectedText || "")
    .split(/\r?\n/)
    .filter((x) => x && !text.includes(x))
    .map((quote) => ({ quote, message: "保留原句缺失或被修改" }));
}
function replaceRange(text, range, replacement) {
  if (
    !range ||
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.end <= range.start ||
    range.end > text.length
  )
    throw new Error("请选择有效的精确修改范围");
  return text.slice(0, range.start) + replacement + text.slice(range.end);
}
function evidence(item, text) {
  if (
    !item ||
    typeof item.quote !== "string" ||
    !item.quote
  )
    throw new Error("证据引文与正文位置不符");
  if (
    Number.isInteger(item.start) && Number.isInteger(item.end) &&
    item.start >= 0 && item.end <= text.length &&
    text.slice(item.start, item.end) === item.quote
  ) return { quote: item.quote, start: item.start, end: item.end };
  const start = text.indexOf(item.quote);
  // Search from the next code unit so overlapping matches are ambiguous too.
  if (start < 0 || text.indexOf(item.quote, start + 1) !== -1)
    throw new Error("证据引文与正文位置不符：重复引文需要有效的精确位置");
  return { quote: item.quote, start, end: start + item.quote.length };
}
// A model can omit an attribution wrapper from its exact quote. Inspect the
// enclosing sentence and quotation state instead of trusting that substring.
function attributedEvidence(text, start, end) {
  const before = text.slice(0, start);
  const opening = { "“": "”", "「": "」", "『": "』", "‘": "’" };
  const closing = new Set(Object.values(opening));
  const stack = [];
  let asciiQuote = false;
  for (const char of before) {
    if (opening[char]) stack.push(opening[char]);
    else if (closing.has(char) && stack.at(-1) === char) stack.pop();
    else if (char === '"') asciiQuote = !asciiQuote;
  }
  if (stack.length || asciiQuote) return true;
  const boundaries = /[。！？.!?\r\n]/;
  let left = start,
    right = end;
  while (left > 0 && !boundaries.test(text[left - 1])) left--;
  while (right < text.length && !boundaries.test(text[right])) right++;
  const sentence = text.slice(left, right);
  return /声称|据说|认为|相信|猜测|也许|可能|或许|似乎|听说|传闻|推测|觉得|未必|不确定|他说|她说|说[：:]|说道|表示|宣称|断言|确信|担心|[“”「」『』‘’"]|\b(said|says?|claims?|believes?|perhaps|maybe|might|seems?|reportedly)\b/i.test(
    sentence,
  );
}
function validateKnowledge(item, text, source) {
  const proof = evidence(item, text);
  if (
    !["world", "belief", "reader"].includes(item.kind) ||
    !["explicit", "claim", "implied", "undecided"].includes(item.certainty)
  )
    throw new Error("知识类别或确定性无效");
  if (
    item.kind === "world" &&
    (item.certainty !== "explicit" ||
      attributedEvidence(text, proof.start, proof.end))
  )
    throw new Error("角色主张或不确定信息不可成为客观世界事实");
  if (item.kind === "belief" && !String(item.character || "").trim())
    throw new Error("角色认知需要明确角色");
  return {
    id: id(),
    kind: item.kind,
    text: bounded(item.text, 4000),
    character: bounded(item.character, 500),
    certainty: item.certainty,
    ...proof,
    source,
    status: "proposed",
  };
}
function parseReply(action, raw) {
  if (["draft", "repair"].includes(action)) {
    const text = bounded(raw);
    if (!text.trim()) throw new Error("生成返回空正文");
    return text;
  }
  try {
    const obj =
      typeof raw === "string"
        ? JSON.parse(bounded(raw).replace(/^```(?:json)?\s*|\s*```$/g, ""))
        : raw;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw Error();
    if (
      action === "prepare" &&
      (!Array.isArray(obj.decisions) || obj.decisions.length !== 3)
    )
      throw Error();
    if (
      ["review", "extract"].includes(action) &&
      (!Array.isArray(obj.findings) || !Array.isArray(obj.knowledge))
    )
      throw Error();
    return obj;
  } catch {
    throw new Error("模型返回格式无效：需要有效 JSON，原候选已保留");
  }
}
function review(reply, text, source) {
  return {
    findings: reply.findings.slice(0, 50).map((x) => {
      if (!["consistency", "craft"].includes(x.kind))
        throw new Error("检查类别无效");
      return {
        id: id(),
        kind: x.kind,
        message: bounded(x.message, 4000),
        suggestion: bounded(x.suggestion, 4000),
        ...evidence(x, text),
      };
    }),
    knowledge: reply.knowledge
      .slice(0, 50)
      .map((x) => validateKnowledge(x, text, source)),
  };
}
module.exports = {
  digest,
  id,
  bounded,
  brief,
  protectionIssues,
  replaceRange,
  evidence,
  validateKnowledge,
  parseReply,
  review,
};

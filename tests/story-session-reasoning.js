const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const projects = require("../desktop/services/project-service");
const store = require("../desktop/storage/story-session-store");
const { createStorySessionService } = require("../desktop/services/story-session-service");

const pause = () => new Promise(resolve => setImmediate(resolve));
const providerSettings = {
  providerSettings: {
    mode: "api", provider: "openai-compatible", model: "workflow-test-model",
    endpoint: "https://example.invalid/v1/chat/completions", apiKey: "test-private-key",
  },
};
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
async function fixture(test, options = {}) {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "story-reasoning-"));
  const made = await projects.createProject(dataRoot, { id: "reasoning-project", title: "思考记录" });
  const base = { dataRoot, projectId: made.project.id };
  const f = { ...base, projectPath: made.projectPath, sceneId: made.project.scenes[0].id };
  f.service = createStorySessionService({ readSettings: async () => providerSettings, ...options });
  f.session = (await f.service.createSession({ ...base, sceneId: f.sceneId })).session;
  f.args = extra => ({ ...base, sessionId: f.session.id, expectedRevision: f.session.revision, ...extra });
  f.call = async (method, extra) => {
    const result = await f.service[method](f.args(extra));
    if (result.session) f.session = result.session;
    return result;
  };
  f.wait = async condition => {
    const deadline = Date.now() + 5000;
    do {
      await pause();
      await f.call("getSession");
      if (condition(f.session)) return;
    } while (Date.now() < deadline);
    throw Error("Timed out waiting for story reasoning state");
  };
  f.finish = () => f.wait(s => s.job.status !== "running");
  try { await test(f); }
  finally {
    await f.call("cancelJob");
    await pause();
    const target = path.resolve(dataRoot);
    assert.equal(path.dirname(target), path.resolve(os.tmpdir()));
    assert.ok(path.basename(target).startsWith("story-reasoning-"));
    await fs.rm(target, { recursive: true, force: true });
  }
}

const tests = [
  ["running thoughts remain separate from prose and polling preserves author revisions", async () => {
    const gate = deferred();
    let emit;
    await fixture(async f => {
      await f.call("startJob", { action: "draft" });
      const revision = f.session.revision;
      await f.wait(() => !!emit);
      emit("先考虑人物动机。", { type: "reasoning", signature: "private-signature" });
      emit("她推开门。", { type: "content" });
      emit("opaque-secret", { type: "signature" });
      await f.call("getSession");
      assert.equal(f.session.job.reasoning, "先考虑人物动机。");
      assert.equal(f.session.job.partialText, "她推开门。");
      assert.equal(f.session.job.model, "workflow-test-model");
      assert.ok(!Number.isNaN(Date.parse(f.session.job.createdAt)));
      assert.equal(f.session.revision, revision);
      gate.resolve();
      await f.finish();
      assert.equal(f.session.job.status, "completed");
      assert.equal(f.session.candidates.at(-1).text, "她推开门。");
      const record = f.session.reasoningHistory[0];
      assert.equal(record.reasoning, "先考虑人物动机。");
      assert.equal(record.candidateId, f.session.activeCandidateId);
      assert.equal(record.id, f.session.job.id);
      assert.equal(record.status, "completed");
      const saved = JSON.stringify(await store.read(f.projectPath, f.session.id));
      assert.ok(!saved.includes("private-signature"));
      assert.ok(!saved.includes("opaque-secret"));
      assert.ok(!saved.includes("test-private-key"));
      const reopened = await f.service.createSession({ ...f.args(), sceneId: f.sceneId });
      assert.deepEqual(reopened.session.reasoningHistory, f.session.reasoningHistory);
      await f.call("adoptCandidate", { candidateId: f.session.activeCandidateId, acceptedKnowledgeIds: [] });
      assert.equal((await projects.openProject(f.dataRoot, f.projectId)).project.scenes[0].content, "她推开门。");
    }, { generate: async ({ onToken }) => { emit = onToken; await gate.promise; } });
  }],
  ["cancel captures the latest thoughts and late old tokens cannot contaminate a retry", async () => {
    const gates = [deferred(), deferred()];
    const emitters = [];
    await fixture(async f => {
      await f.call("updateSession", { candidateText: "作者保留稿。" });
      await f.call("startJob", { action: "draft" });
      await f.wait(() => emitters.length === 1);
      const firstId = f.session.job.id;
      emitters[0]("第一轮思考。", { type: "reasoning" });
      emitters[0]("尚未成稿。", { type: "content" });
      await f.call("cancelJob");
      assert.equal(f.session.reasoningHistory[0].reasoning, "第一轮思考。");
      assert.equal(f.session.reasoningHistory[0].status, "cancelled");
      assert.equal(f.session.candidates.at(-1).text, "作者保留稿。");
      assert.equal((await projects.openProject(f.dataRoot, f.projectId)).project.scenes[0].content, "");
      await f.call("startJob", { action: "draft" });
      await f.wait(() => emitters.length === 2);
      emitters[0]("旧请求迟到的思考。", { type: "reasoning" });
      emitters[1]("第二轮思考。", { type: "reasoning" });
      emitters[1]("重试正文。");
      gates[0].resolve();
      gates[1].resolve();
      await f.finish();
      assert.equal(f.session.candidates.at(-1).text, "重试正文。");
      assert.equal(f.session.job.reasoning, "第二轮思考。");
      assert.deepEqual(f.session.reasoningHistory.map(r => r.id), [f.session.job.id, firstId]);
      assert.deepEqual(f.session.reasoningHistory.map(r => r.reasoning), ["第二轮思考。", "第一轮思考。"]);
    }, { generate: async ({ onToken }) => { const index = emitters.push(onToken) - 1; await gates[index].promise; } });
  }],
  ["quiet trailing thoughts reach durable storage without requiring a poll or completion", async () => {
    const gate = deferred();
    let emit;
    await fixture(async f => {
      try {
        await f.call("startJob", { action: "draft" });
        await f.wait(() => !!emit);
        const revision = f.session.revision;
        emit("第一段。", { type: "reasoning" });
        let saved;
        const deadline = Date.now() + 5000;
        do {
          saved = await store.read(f.projectPath, f.session.id);
          if (saved.job.reasoning === "第一段。") break;
          await pause();
        } while (Date.now() < deadline);
        assert.equal(saved.job.reasoning, "第一段。");
        emit("最后一段。", { type: "reasoning" });
        do {
          saved = await store.read(f.projectPath, f.session.id);
          if (saved.job.reasoning === "第一段。最后一段。") break;
          await new Promise(resolve => setTimeout(resolve, 10));
        } while (Date.now() < deadline);
        assert.equal(saved.job.reasoning, "第一段。最后一段。");
        assert.equal(saved.job.status, "running");
        assert.equal(saved.revision, revision);
      } finally { gate.resolve("最终正文。"); }
      await f.finish();
    }, { generate: async ({ onToken }) => { emit = onToken; return gate.promise; } });
  }],
  ["a transient file lock retries quiet progress instead of discarding the last thoughts", async () => {
    const gate = deferred();
    let emit;
    await fixture(async f => {
      const write = store.write;
      let locked = true;
      store.write = async (projectPath, session) => {
        if (locked && session.job?.status === "running" && session.job.reasoning === "需要重试保存。") {
          locked = false;
          throw Object.assign(Error("simulated Windows file busy"), { code: "EPERM", syscall: "rename" });
        }
        return write(projectPath, session);
      };
      try {
        await f.call("startJob", { action: "draft" });
        await f.wait(() => !!emit);
        emit("需要重试保存。", { type: "reasoning" });
        let saved;
        const deadline = Date.now() + 2000;
        do {
          await new Promise(resolve => setTimeout(resolve, 10));
          saved = await store.read(f.projectPath, f.session.id);
          if (saved.job.reasoning === "需要重试保存。") break;
        } while (Date.now() < deadline);
        assert.equal(saved.job.reasoning, "需要重试保存。");
        assert.equal(saved.job.status, "running");
      } finally { store.write = write; gate.resolve("最终正文。"); }
      await f.finish();
    }, { generate: async ({ onToken }) => { emit = onToken; return gate.promise; } });
  }],
  ["failed and reasoning-only responses preserve thoughts without manufacturing a draft", async () => {
    let attempts = 0;
    await fixture(async f => {
      await f.call("updateSession", { candidateText: "原候选。" });
      await f.call("startJob", { action: "draft" });
      await f.finish();
      assert.equal(f.session.job.status, "failed");
      assert.equal(f.session.reasoningHistory[0].reasoning, "失败前的分析。");
      assert.equal(f.session.candidates.length, 1);
      await f.call("startJob", { action: "draft" });
      await f.finish();
      assert.equal(f.session.job.status, "failed");
      assert.equal(f.session.reasoningHistory[0].reasoning, "只有分析。");
      assert.equal(f.session.candidates.at(-1).text, "原候选。");
      assert.ok(!JSON.stringify(f.session).includes("secret-token-123456"));
    }, { generate: async ({ onToken }) => {
      onToken(++attempts === 1 ? "失败前的分析。" : "只有分析。", { type: "reasoning" });
      if (attempts === 1) throw Error("authorization=secret-token-123456");
    } });
  }],
  ["failed final saves retain thoughts without linking to a discarded candidate", () => fixture(async f => {
    const write = store.write;
    let failOnce = true;
    store.write = async (projectPath, session) => {
      if (failOnce && session.job?.status === "completed") {
        failOnce = false;
        throw Error("simulated interrupted final save");
      }
      return write(projectPath, session);
    };
    try {
      await f.call("startJob", { action: "draft" });
      await f.finish();
      assert.equal(f.session.job.status, "failed");
      assert.equal(f.session.candidates.length, 0);
      assert.equal(f.session.reasoningHistory[0].reasoning, "生成过程仍可复盘。");
      assert.equal(f.session.reasoningHistory[0].candidateId, undefined);
    } finally { store.write = write; }
  }, { generate: async ({ onToken }) => { onToken("生成过程仍可复盘。", { type: "reasoning" }); return "未保存候选。"; } })],
  ["legacy sessions gain empty history and restart retains persisted partial thoughts", () => fixture(async f => {
    const stored = await store.read(f.projectPath, f.session.id);
    delete stored.reasoningHistory;
    await store.write(f.projectPath, stored);
    await f.call("getSession");
    assert.deepEqual(f.session.reasoningHistory, []);
    stored.job = { id: "old-job", action: "draft", status: "running", partialText: "未完成正文", reasoning: "重启前保存的分析。", model: "old-model", createdAt: "2026-11-05T00:00:00.000Z" };
    await store.write(f.projectPath, stored);
    await f.call("getSession");
    assert.equal(f.session.job.status, "interrupted");
    assert.equal(f.session.reasoningHistory[0].reasoning, "重启前保存的分析。");
    assert.equal(f.session.reasoningHistory[0].status, "interrupted");
    const revision = f.session.revision;
    await f.call("getSession");
    assert.equal(f.session.reasoningHistory.length, 1);
    assert.equal(f.session.revision, revision);
    assert.deepEqual((await store.read(f.projectPath, f.session.id)).reasoningHistory, f.session.reasoningHistory);
  }, { generate: async () => "正文" })],
  ["oversized thoughts are bounded with a flag and never consume the prose budget", () => fixture(async f => {
    await f.call("startJob", { action: "draft" });
    await f.finish();
    assert.equal(f.session.job.status, "completed");
    assert.equal(f.session.job.reasoning.length, 100000);
    assert.equal(f.session.job.reasoningTruncated, true);
    assert.equal(f.session.reasoningHistory[0].reasoningTruncated, true);
    assert.equal(f.session.candidates.at(-1).text, "完整正文。");
  }, { generate: async ({ onToken }) => {
    onToken("思".repeat(99999), { type: "reasoning" });
    onToken("考".repeat(3), { type: "reasoning" });
    onToken("完整正文。");
  } })],
  ["structured legacy replies parse independently of reasoning and history remains bounded", () => fixture(async f => {
    for (let i = 0; i < 22; i++) {
      await f.call("startJob", { action: i === 0 ? "prepare" : "review" });
      await f.finish();
      assert.equal(f.session.job.status, "completed");
    }
    assert.equal(f.session.decisions.length, 3);
    assert.equal(f.session.reasoningHistory.length, 20);
    assert.equal(f.session.reasoningHistory[0].id, f.session.job.id);
    assert.equal(new Set(f.session.reasoningHistory.map(r => r.id)).size, 20);
    assert.ok(f.session.reasoningHistory.every(r => r.reasoning === ""));
    assert.equal(f.session.candidates.length, 0);
  }, { generate: async ({ action }) => action === "prepare" ? { decisions: [1, 2, 3].map(i => ({ title: `方向${i}` })) } : { findings: [], knowledge: [] } })],
  ["repair and review histories retain the exact candidate association", () => fixture(async f => {
    await f.call("updateSession", { candidateText: "她推门。" });
    const parentId = f.session.activeCandidateId;
    await f.call("startJob", { action: "repair", range: { start: 1, end: 2 } });
    await f.finish();
    const repairedId = f.session.activeCandidateId;
    assert.notEqual(repairedId, parentId);
    assert.equal(f.session.candidates.at(-1).text, "她开门。");
    assert.equal(f.session.reasoningHistory[0].candidateId, repairedId);
    await f.call("startJob", { action: "review" });
    await f.finish();
    assert.equal(f.session.job.status, "completed");
    assert.equal(f.session.reasoningHistory[0].candidateId, repairedId);
    assert.equal(f.session.reasoningHistory[1].candidateId, repairedId);
    assert.equal(f.session.candidates.length, 2);
  }, { generate: async ({ action, onToken }) => {
    onToken("保持选区外原文。", { type: "reasoning" });
    return action === "repair" ? "开" : { findings: [], knowledge: [] };
  } })],
  ["default provider bridge forwards reasoning while JSON remains valid", async () => {
    const previous = globalThis.__draftHarborGenerationStub;
    globalThis.__draftHarborGenerationStub = async (_prompt, onToken) => {
      onToken("检查证据。", { type: "reasoning" });
      onToken('{"findings":[],"knowledge":[]}', { type: "content" });
    };
    try {
      await fixture(async f => {
        await f.call("startJob", { action: "review" });
        await f.finish();
        assert.equal(f.session.job.status, "completed");
        assert.equal(f.session.reasoningHistory[0].reasoning, "检查证据。");
        assert.deepEqual(f.session.sourceReview.findings, []);
        assert.equal(f.session.candidates.length, 0);
      });
    } finally { globalThis.__draftHarborGenerationStub = previous; }
  }],
];

async function run() {
  let failures = 0;
  for (const [name, test] of tests) {
    try { await test(); console.log(`PASS ${name}`); }
    catch (error) { failures++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failures) throw Error(`${failures} story reasoning regressions failed`);
}
module.exports = { run };
if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });

const assert = require("assert");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const projects = require("../desktop/services/project-service");
const store = require("../desktop/storage/story-session-store");
const {
  createStorySessionService,
} = require("../desktop/services/story-session-service");
(async () => {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "story-session-"));
  try {
    const made = await projects.createProject(dataRoot, {
      id: "story-project",
      title: "隔离测试",
    });
    const projectId = made.project.id,
      sceneId = made.project.scenes[0].id,
      base = { dataRoot, projectId };
    let reply = "候选正文。",
      held,
      fail = false,
      lastContext, lastPrompt;
    const service = createStorySessionService({
      generate: async ({ signal, context, prompt, onToken }) => {
        lastContext = context;
        lastPrompt = prompt;
        onToken("进度");
        if (held) await held;
        if (signal.aborted)
          throw Object.assign(Error("abort"), { name: "AbortError" });
        if (fail) throw Error("authorization=secret-token-123456");
        return reply;
      },
    });
    let { session } = await service.createSession({
      ...base,
      sceneId,
      brief: { intent: "写相遇" },
    });
    const args = () => ({
      ...base,
      sessionId: session.id,
      expectedRevision: session.revision,
    });
    const settle = async () => {
      for (let i = 0; i < 200; i++) {
        session = (await service.getSession({ ...base, sessionId: session.id }))
          .session;
        if (session.job.status !== "running") return;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw Error("timeout");
    };
    const start = async (action) => {
      session = (await service.startJob({ ...args(), action })).session;
      await settle();
    };
    await start("draft");
    assert.strictEqual(session.candidates.length, 1);
    assert.strictEqual(lastContext.brief.styleExample, "");
    assert.strictEqual(
      (await projects.openProject(dataRoot, projectId)).project.scenes[0]
        .content,
      "",
    );
    const c = session.candidates[0];
    reply = JSON.stringify({
      findings: [
        { kind: "craft", message: "可再展开", quote: "候选" },
      ],
      knowledge: [
        {
          kind: "reader",
          certainty: "undecided",
          text: "等待揭晓",
          quote: "候选",
          start: 99,
          end: 101,
        },
      ],
    });
    await start("review");
    assert.strictEqual(session.candidates[0].review.knowledge.length, 1);
    assert.strictEqual(session.candidates[0].review.knowledge[0].start, 0);
    assert.strictEqual(session.candidates[0].review.findings[0].end, 2);
    assert.match(lastPrompt, /offsets are optional/);
    assert.deepStrictEqual(
      (await service.listSessions(base)).knowledge,
      [],
      "candidate proposals never become canon",
    );
    const originalWrite = store.write;
    let failFinalSave = true;
    store.write = async (p, value) => {
      if (
        failFinalSave &&
        value.adoptions.some((a) => a.status === "applied")
      ) {
        failFinalSave = false;
        throw Error("injected session finalization failure");
      }
      return originalWrite(p, value);
    };
    try {
      await assert.rejects(
        () =>
          service.adoptCandidate({
            ...args(),
            candidateId: c.id,
            acceptedKnowledgeIds: [
              session.candidates[0].review.knowledge[0].id,
            ],
          }),
        /injected/,
      );
    } finally {
      store.write = originalWrite;
    }
    session = (await service.getSession(args())).session;
    assert.strictEqual(session.adoptions[0].status, "applied");
    const a = session.adoptions[0];
    assert.strictEqual(
      (await service.listSessions(base)).knowledge[0].status,
      "accepted",
    );
    const repeat = await service.adoptCandidate({
      ...args(),
      expectedRevision: 0,
      candidateId: c.id,
    });
    session = repeat.session;
    assert.strictEqual(session.adoptions.length, 1);
    const next = await service.newScene({
      ...base,
      afterSceneId: sceneId,
      title: "另一场景",
    });
    let project = (await projects.openProject(dataRoot, projectId)).project;
    project.scenes.find((x) => x.id === next.session.sceneId).content =
      "独立修改";
    await projects.saveProject(dataRoot, project);
    session = (await service.undoAdoption({ ...args(), adoptionId: a.id }))
      .session;
    project = (await projects.openProject(dataRoot, projectId)).project;
    assert.strictEqual(
      project.scenes.find((x) => x.id === sceneId).content,
      "",
    );
    assert.strictEqual(
      project.scenes.find((x) => x.id === next.session.sceneId).content,
      "独立修改",
    );
    assert.deepStrictEqual((await service.listSessions(base)).knowledge, []);
    await assert.rejects(() =>
      service.getSession({
        dataRoot,
        projectId: "other",
        sessionId: session.id,
      }),
    );
    session = (await service.refreshSource(args())).session;
    let release;
    held = new Promise((r) => {
      release = r;
    });
    reply = "第二候选";
    session = (await service.startJob({ ...args(), action: "draft" })).session;
    session = (
      await service.updateSession({ ...args(), brief: { intent: "改方向" } })
    ).session;
    release();
    held = null;
    await settle();
    assert.ok(session.candidates.at(-1).stale);
    await assert.rejects(
      () =>
        service.adoptCandidate({
          ...args(),
          candidateId: session.candidates.at(-1).id,
        }),
      /changed|stale|变化|过期/,
    );
    await assert.rejects(
      () =>
        service.startJob({
          ...args(),
          action: "repair",
          range: { start: 0, end: 1 },
        }),
      /过期|变化/,
    );
    // A scene write while the provider is held also invalidates the result.
    held = new Promise((r) => {
      release = r;
    });
    session = (await service.startJob({ ...args(), action: "draft" })).session;
    project = (await projects.openProject(dataRoot, projectId)).project;
    project.scenes.find((x) => x.id === sceneId).content = "外部原文修改";
    project.scenes.find((x) => x.id === sceneId).updatedAt =
      "2090-01-01T00:00:00.000Z";
    await projects.saveProject(dataRoot, project);
    release();
    held = null;
    await settle();
    assert.ok(session.candidates.at(-1).stale);
    await assert.rejects(
      () =>
        service.adoptCandidate({
          ...args(),
          candidateId: session.activeCandidateId,
        }),
      /变化|过期/,
    );
    session = (await service.refreshSource(args())).session;
    await assert.rejects(
      () =>
        service.startJob({
          ...args(),
          action: "repair",
          range: { start: 0, end: 1 },
        }),
      /过期|变化/,
    );
    const count = session.candidates.length;
    reply = "not JSON";
    await start("review");
    assert.strictEqual(session.job.status, "failed");
    assert.strictEqual(session.candidates.length, count);
    fail = true;
    await start("draft");
    assert.strictEqual(session.job.status, "failed");
    assert.ok(!JSON.stringify(session.job.error).includes("secret-token"));
    fail = false;
    held = new Promise((r) => {
      release = r;
    });
    session = (await service.startJob({ ...args(), action: "draft" })).session;
    session = (await service.cancelJob(args())).session;
    assert.strictEqual(session.job.status, "cancelled");
    release();
    held = null;
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(
      (await service.getSession(args())).session.candidates.length,
      count,
    );
    session = (
      await service.updateSession({
        ...args(),
        brief: { protectedText: "必须保留" },
        candidateText: "前必须保留后",
      })
    ).session;
    // Refreshing or manually editing an obsolete candidate cannot bless its
    // inherited source. Generate a fresh parent before testing valid repair.
    reply = "前必须保留后";
    await start("draft");
    session = (
      await service.updateSession({ ...args(), candidateText: "前必须保留后" })
    ).session;
    reply = "替换";
    session = (
      await service.startJob({
        ...args(),
        action: "repair",
        range: { start: 0, end: 1 },
      })
    ).session;
    await settle();
    assert.strictEqual(session.candidates.at(-1).text, "替换必须保留后");
    reply = "删除";
    session = (
      await service.startJob({
        ...args(),
        action: "repair",
        range: { start: 2, end: 6 },
      })
    ).session;
    await settle();
    assert.ok(session.candidates.at(-1).protectionIssues.length);
    await assert.rejects(
      () =>
        service.adoptCandidate({
          ...args(),
          candidateId: session.activeCandidateId,
        }),
      /保留/,
    );
    session = (
      await service.updateSession({ ...args(), candidateText: "新必须保留稿" })
    ).session;
    session = (
      await service.adoptCandidate({
        ...args(),
        candidateId: session.activeCandidateId,
        acceptedKnowledgeIds: [],
      })
    ).session;
    project = (await projects.openProject(dataRoot, projectId)).project;
    project.scenes.find((x) => x.id === sceneId).content = "后续修改";
    project.scenes.find((x) => x.id === sceneId).updatedAt =
      "2099-01-01T00:00:00.000Z";
    await projects.saveProject(dataRoot, project);
    await assert.rejects(
      () =>
        service.undoAdoption({
          ...args(),
          adoptionId: session.adoptions.at(-1).id,
        }),
      /修改|变化/,
    );
    // Simulate crash after manuscript application but before session finalization.
    const stored = await store.read(made.projectPath, session.id);
    stored.adoptions.at(-1).status = "pending";
    await store.write(made.projectPath, stored);
    project = (await projects.openProject(dataRoot, projectId)).project;
    const current = project.scenes.find((x) => x.id === sceneId);
    current.content = session.candidates.at(-1).text;
    current.updatedAt = stored.adoptions.at(-1).appliedUpdatedAt;
    await projects.saveProject(dataRoot, project);
    session = (await service.getSession(args())).session;
    assert.strictEqual(session.adoptions.at(-1).status, "applied");
    const fake = await store.read(made.projectPath, session.id);
    fake.job = {
      id: "interrupted-job",
      status: "running",
      action: "draft",
      partialText: "片段",
    };
    await store.write(made.projectPath, fake);
    session = (await service.getSession(args())).session;
    assert.strictEqual(session.job.status, "interrupted");
    // Existing manuscript can be inspected without first manufacturing a draft.
    session = (
      await service.getSession({ ...base, sessionId: next.session.id })
    ).session;
    session = (await service.refreshSource(args())).session;
    reply = JSON.stringify({
      findings: [],
      knowledge: [
        {
          kind: "reader",
          certainty: "explicit",
          text: "独立修改",
          quote: "独立",
          start: 0,
          end: 2,
        },
      ],
    });
    await start("extract");
    assert.strictEqual(session.candidates.length, 0);
    assert.strictEqual(
      session.sourceReview.knowledge[0].source.candidateId,
      "",
    );
    reply = JSON.stringify({
      decisions: [1, 2, 3].map((i) => ({
        title: `方向${i}`,
        action: `行动${i}`,
        cost: `代价${i}`,
        consequence: `后果${i}`,
        beats: ["推进"],
      })),
    });
    await start("prepare");
    assert.strictEqual(session.decisions.length, 3);
    session = (
      await service.updateSession({
        ...args(),
        selectedDecisionId: session.decisions[1].id,
        brief: {
          entryMode: "dialogue",
          seedText: "作者原话",
          styleNotes: "简洁",
        },
      })
    ).session;
    reply = "新方向候选";
    await start("draft");
    assert.strictEqual(lastContext.selectedDirection.title, "方向2");
    assert.strictEqual(lastContext.originalAuthorProse, "作者原话");
    assert.strictEqual(lastContext.brief.styleExample, "");
    assert.ok(!lastContext.knowledge.some((k) => k.status !== "accepted"));
    // Revising authoritative prose starts a fresh branch, never rebases history.
    session = (await service.adoptCandidate({ ...args(), candidateId: session.activeCandidateId, acceptedKnowledgeIds: [] })).session;
    const adoptedId = session.activeCandidateId;
    const historyIds = session.candidates.map(c => c.id);
    const adoptionRecords = JSON.stringify(session.adoptions);
    await assert.rejects(() => service.reviseSource({ ...args(), expectedRevision: session.revision - 1 }), /变化/);
    const authoritative = (await projects.openProject(dataRoot, projectId)).project;
    const manuscriptBefore = JSON.stringify(authoritative);
    const revisedResult = await service.reviseSource(args());
    session = revisedResult.session;
    const fresh = session.candidates.at(-1);
    assert.strictEqual(revisedResult.project, undefined, 'revise creates a candidate without manuscript writes');
    assert.strictEqual(JSON.stringify((await projects.openProject(dataRoot, projectId)).project), manuscriptBefore);
    assert.strictEqual(fresh.origin, 'source');
    assert.strictEqual(fresh.text, authoritative.scenes.find(s => s.id === session.sceneId).content);
    assert.strictEqual(fresh.sourceDigest, session.source.digest);
    assert.strictEqual(fresh.sourceUpdatedAt, session.source.updatedAt);
    assert.strictEqual(fresh.selectedDecisionId, session.selectedDecisionId);
    assert.ok(fresh.memoryDigest);
    assert.strictEqual(fresh.stale, false);
    assert.deepStrictEqual(session.candidates.slice(0, -1).map(c => c.id), historyIds);
    assert.strictEqual(JSON.stringify(session.adoptions), adoptionRecords);
    assert.equal(session.candidates.find(c => c.id === adoptedId).stale, false, 'the exact saved adoption remains usable without rebasing history');
    session = (await service.updateSession({ ...args(), candidateText: fresh.text + '。手写补充。' })).session;
    reply = '修改';
    held = new Promise(resolve => { release = resolve; });
    session = (await service.startJob({ ...args(), action: 'repair', range: { start: 0, end: 2 } })).session;
    await assert.rejects(() => service.reviseSource(args()), /进行/);
    release(); held = null;
    await settle();
    assert.strictEqual(session.job.status, 'completed');
    const finalText = session.candidates.at(-1).text;
    session = (await service.adoptCandidate({ ...args(), candidateId: session.activeCandidateId, acceptedKnowledgeIds: [] })).session;
    assert.strictEqual((await projects.openProject(dataRoot, projectId)).project.scenes.find(s => s.id === session.sceneId).content, finalText);
    assert.ok(session.candidates.find(c => c.id === adoptedId).stale);
    const second = await projects.createProject(dataRoot, {
      id: "second-project",
      title: "独立项目",
    });
    assert.deepStrictEqual(
      (await service.listSessions({ dataRoot, projectId: second.project.id }))
        .knowledge,
      [],
    );
    console.log("story-session service passed");
  } finally {
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

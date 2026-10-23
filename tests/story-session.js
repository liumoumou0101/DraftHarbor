const assert = require("assert");
const d = require("../src/core/workflow/story-session");
assert.deepStrictEqual(d.protectionIssues("甲乙", "甲\n乙"), []);
assert.strictEqual(d.protectionIssues("甲", "甲\n乙").length, 1);
assert.strictEqual(
  d.replaceRange("前甲后", { start: 1, end: 2 }, "乙"),
  "前乙后",
);
assert.throws(() => d.replaceRange("abc", { start: 2, end: 8 }, "x"));
const source = {
  sceneId: "s",
  candidateId: "c",
  digest: d.digest("他声称门开着。"),
};
assert.throws(() =>
  d.validateKnowledge(
    {
      kind: "world",
      certainty: "claim",
      text: "门开着",
      quote: "他声称",
      start: 0,
      end: 3,
    },
    "他声称门开着。",
    source,
  ),
);
assert.throws(() =>
  d.validateKnowledge(
    {
      kind: "belief",
      certainty: "claim",
      character: "他",
      text: "门开着",
      quote: "不存在",
      start: 0,
      end: 3,
    },
    "他声称门开着。",
    source,
  ),
);
assert.strictEqual(
  d.validateKnowledge(
    {
      kind: "belief",
      certainty: "claim",
      character: "他",
      text: "门开着",
      quote: "他声称",
      start: 0,
      end: 3,
    },
    "他声称门开着。",
    source,
  ).kind,
  "belief",
);
assert.throws(() => d.parseReply("review", "not json"));
assert.throws(() =>
  d.validateKnowledge(
    {
      kind: "world",
      certainty: "explicit",
      text: "门开着",
      quote: "他说门开着",
      start: 0,
      end: 5,
    },
    "他说门开着",
    source,
  ),
);
console.log("story-session domain passed");

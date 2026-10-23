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
assert.deepStrictEqual(d.evidence({ quote: '灯塔' }, '🌊海边灯塔。'), { quote: '灯塔', start: 4, end: 6 });
assert.deepStrictEqual(d.evidence({ quote: '灯塔', start: 3, end: 5 }, '🌊海边灯塔。'), { quote: '灯塔', start: 4, end: 6 });
assert.throws(() => d.evidence({ quote: '灯塔' }, '灯塔旁还有灯塔。'), /证据/);
assert.throws(() => d.evidence({ quote: '灯塔', start: 1, end: 3 }, '灯塔旁还有灯塔。'), /证据/);
assert.deepStrictEqual(d.evidence({ quote: '灯塔', start: 5, end: 7 }, '灯塔旁还有灯塔。'), { quote: '灯塔', start: 5, end: 7 });
assert.throws(() => d.evidence({ quote: '虚构引文' }, '只有灯塔。'), /证据/);
assert.throws(() => d.evidence({ quote: 'aa' }, 'aaa'), /证据/, 'overlapping occurrences are ambiguous');
assert.throws(() => d.validateKnowledge({ kind: 'world', certainty: 'explicit', text: '门开着', quote: '门开着', start: 0, end: 3 }, '🌊他说：“门开着。”', source), /客观/, 'attribution uses resolved UTF16 offsets');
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

for (const text of [
  "他说：“门开着。”",
  "也许，门开着。",
  "他说：“我到了。门开着。屋里有人。”",
  "Perhaps the door is open.",
]) {
  const quote = text.includes("门开着") ? "门开着" : "the door is open";
  const start = text.indexOf(quote);
  const proposal = {
    kind: "world",
    certainty: "explicit",
    text: quote,
    quote,
    start,
    end: start + quote.length,
  };
  assert.throws(() => d.validateKnowledge(proposal, text, source), /客观/);
  assert.strictEqual(
    d.validateKnowledge(
      { ...proposal, kind: "belief", character: "他", certainty: "claim" },
      text,
      source,
    ).kind,
    "belief",
  );
  assert.strictEqual(
    d.validateKnowledge(
      { ...proposal, kind: "reader", certainty: "undecided" },
      text,
      source,
    ).kind,
    "reader",
  );
}

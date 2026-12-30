import assert from "node:assert/strict";
import test from "node:test";
import { mergeSummary, snapshotBytes } from "../src/streamSummary.ts";

test("UTF-8 summary increments are idempotent across answer frames", () => {
  let state = { revision: 2, summary: "", summarySize: 0 };
  let expected = "",
    legacy = 0,
    sent = 0;
  for (let i = 0; i < 750; ++i) {
    const part = ["检查", "🌿", " mixed \n"][i % 3];
    expected += part;
    const frame = {
      revision: 2,
      summaryFrom: state.summarySize,
      summarySize: Buffer.byteLength(expected),
      summaryPart: part,
    };
    const patch = mergeSummary(state, frame);
    assert.ok(patch);
    Object.assign(state, patch);
    assert.equal(state.summary, expected);
    assert.deepEqual(mergeSummary(state, frame), {});
    assert.deepEqual(
      mergeSummary(state, { revision: 2, summarySize: frame.summarySize }),
      {},
    );
    sent += Buffer.byteLength(part);
    legacy += Buffer.byteLength(expected);
  }
  assert.equal(sent, 4500);
  assert.equal(legacy, 1689250);
});

test("missing summary chunks require recovery and new turns clear the previous text", () => {
  const live = { revision: 2, summary: "🌿", summarySize: 4 };
  assert.equal(
    mergeSummary(live, {
      revision: 2,
      summaryFrom: 7,
      summarySize: 10,
      summaryPart: "文",
    }),
    null,
  );
  assert.equal(mergeSummary(live, { revision: 2, summarySize: 10 }), null);
  const summary = "🌿中文";
  assert.deepEqual(mergeSummary(live, { revision: 2, summary }), {
    summary,
    summarySize: 10,
  });
  assert.deepEqual(mergeSummary(live, { revision: 3 }), {
    summary: null,
    summarySize: 0,
  });
  assert.equal(snapshotBytes(summary), 10);
});

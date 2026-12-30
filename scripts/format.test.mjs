import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

test("a cold formatter gets a separate startup budget, but slow parses still time out", () => {
  const source = readFileSync(
    new URL("../src/format.ts", import.meta.url),
    "utf8",
  );
  const { code } = transformSync(source, {
    loader: "ts",
    format: "iife",
    globalName: "formatter",
    define: { "import.meta.url": JSON.stringify(import.meta.url) },
  });
  const workers = [],
    timers = new Map(),
    applied = [];
  class Worker {
    constructor() {
      workers.push(this);
    }
    postMessage({ text }) {
      this.text = text;
    }
    terminate() {
      this.stopped = true;
    }
    emit(data) {
      this.onmessage({ data });
    }
  }
  const { format } = runInNewContext(code + "\nformatter", {
    URL,
    Worker,
    window: {
      setTimeout(fn, ms) {
        timers.set(fn, ms);
        return fn;
      },
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
  });
  const submit = (text) =>
    format({ text, apply: (html) => applied.push(html) });
  submit("cold");
  submit("slow");
  submit("next");
  assert.deepEqual([...timers.values()], [8000]);
  workers[0].emit({ ready: true });
  assert.deepEqual([...timers.values()], [2000]);
  assert.deepEqual(applied, []);
  workers[0].emit("<p>cold</p>");
  assert.equal(workers[0].text, "slow");
  assert.deepEqual([...timers.values()], [2000]);
  timers.keys().next().value();
  assert.equal(workers[0].stopped, true);
  assert.equal(workers[1].text, "next");
  workers[0].emit("late");
  workers[1].emit({ ready: true });
  workers[1].emit("<p>next</p>");
  assert.deepEqual(applied, ["<p>cold</p>", "<p>next</p>"]);
  assert.deepEqual([...timers.values()], [30000]);
});

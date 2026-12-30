// One formatter per workbench, not per message or per open conversation.
interface Task {
  text: string;
  language?: string;
  apply?: (html: string) => void;
}
const queue = new Set<Task>();
let worker: Worker | undefined, active: Task | undefined, timer: number;

function stop() {
  worker?.terminate();
  worker = undefined;
}
function finish(html?: string | null) {
  clearTimeout(timer);
  const task = active;
  active = undefined;
  try {
    if (typeof html === "string" && html) task?.apply?.(html);
  } finally {
    pump();
  }
}
function pump() {
  if (active) return;
  clearTimeout(timer);
  const task = queue.values().next().value;
  if (!task) {
    timer = window.setTimeout(stop, 30_000);
    return;
  }
  queue.delete(task);
  active = task;
  const fail = () => {
    stop();
    finish();
  };
  try {
    const cold = !worker;
    const w = (worker ??= new Worker(
      new URL("./format.worker.ts", import.meta.url),
      { type: "module" },
    ));
    w.onmessage = (event) => {
      if (worker !== w) return;
      if (event.data?.ready === true) {
        // Loading the worker bundle should not consume the parsing budget.
        clearTimeout(timer);
        timer = window.setTimeout(fail, 2000);
        return;
      }
      finish(event.data);
    };
    w.onerror = (event) => {
      event.preventDefault();
      if (worker === w) fail();
    };
    timer = window.setTimeout(fail, cold ? 8000 : 2000);
    w.postMessage({
      text: task.text,
      language: task.language,
    });
  } catch {
    stop();
    queue.clear();
    finish();
  }
}

export function format(task: Task) {
  if (queue.size >= 128) return () => {};
  queue.add(task);
  pump();
  return () => {
    queue.delete(task);
    task.apply = undefined;
  };
}

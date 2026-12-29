import { tr } from "./locale";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { X } from "lucide-solid";

type Question = {
  title: string;
  detail: string;
  action: string;
  destructive: boolean;
  resolve: (ok: boolean) => void;
};
const [pending, setPending] = createSignal<Question>();
export const confirming = () => !!pending();
export function ask(
  title: string,
  detail: string,
  action: string,
  destructive = false,
) {
  if (pending()) return Promise.resolve(false);
  return new Promise<boolean>((resolve) =>
    setPending({ title, detail, action, destructive, resolve }),
  );
}

function Prompt(p: { question: Question }) {
  let dialog!: HTMLDialogElement;
  const q = p.question;
  function finish(ok: boolean) {
    if (q !== pending()) return;
    dialog.close();
    q.resolve(ok);
    setPending(undefined);
  }
  onMount(() => dialog.showModal());
  onCleanup(() => {
    if (dialog.open) dialog.close();
    q.resolve(false);
  });
  return (
    <dialog
      ref={dialog}
      class="modal confirm-dialog"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-detail"
      onCancel={(e) => {
        e.preventDefault();
        finish(false);
      }}
      onClick={(e) => {
        if (e.target === dialog) finish(false);
      }}
    >
      <div>
        <button
          class="close"
          aria-label="关闭确认"
          onClick={() => finish(false)}
        >
          <X />
        </button>
        <h2 id="confirm-title">{q.title}</h2>
        <p class="plain" id="confirm-detail">
          {q.detail}
        </p>
        <div class="row">
          <span class="spacer" />
          <button autofocus class="pill" onClick={() => finish(false)}>
            {tr("取消")}
          </button>
          <button
            class="pill primary"
            classList={{ destructive: q.destructive }}
            onClick={() => finish(true)}
          >
            {q.action}
          </button>
        </div>
      </div>
    </dialog>
  );
}
export function Confirm() {
  return (
    <Show keyed when={pending()}>
      {(question) => <Prompt question={question} />}
    </Show>
  );
}

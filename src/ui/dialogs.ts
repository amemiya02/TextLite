// Accessible modal dialogs (native <dialog closedby="any"> + top-layer animations)
// and toast notifications.

import { h, icon, iconButton } from "./dom";

export interface DialogButton {
  id: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  detail?: string;
  buttons: DialogButton[];
  cancelId?: string;
}

let openModals = 0;
let modalIdSeq = 0;

export const modalOpen = (): boolean => openModals > 0;

// Feature detection for discrete `display` + `overlay` top-layer exit transitions.
let displayTransitionSupport: boolean | undefined;
function canTransitionDisplay(): boolean {
  if (displayTransitionSupport !== undefined) return displayTransitionSupport;
  if (typeof CSS === "undefined" || !CSS.supports?.("transition-behavior", "allow-discrete") || !document.body) return false;
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  displayTransitionSupport = getComputedStyle(probe).display === "block";
  probe.remove();
  return displayTransitionSupport;
}

const supportsTopLayerExit = () =>
  typeof CSS !== "undefined" && !!CSS.supports?.("overlay", "auto") && canTransitionDisplay();

function finishDialogExit(dialog: HTMLDialogElement): void {
  const remove = () => {
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  if (typeof dialog.getAnimations !== "function") {
    remove();
    return;
  }
  if (supportsTopLayerExit()) {
    if (dialog.open) dialog.close();
    const anims = dialog.getAnimations({ subtree: true });
    if (anims.length === 0) {
      dialog.remove();
      return;
    }
    void Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 400))]).then(() => dialog.remove());
  } else {
    dialog.setAttribute("data-closing", "");
    const anims = dialog.getAnimations({ subtree: true });
    if (anims.length === 0) {
      remove();
      return;
    }
    void Promise.race([Promise.allSettled(anims.map((a) => a.finished)), new Promise((r) => setTimeout(r, 400))]).then(() => {
      dialog.removeAttribute("data-closing");
      remove();
    });
  }
}

export function runModal<T>(build: (dialog: HTMLDialogElement, close: (value: T) => void) => void, cancelValue: T): Promise<T> {
  return new Promise((resolve) => {
    const dialog = h("dialog", { class: "modal", closedby: "any" });
    const previousFocus = document.activeElement as HTMLElement | null;
    let settled = false;
    const close = (value: T) => {
      if (settled) return;
      settled = true;
      openModals--;
      finishDialogExit(dialog);
      previousFocus?.focus?.();
      resolve(value);
    };
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close(cancelValue);
    });
    // Native `closedby="any"` handles light-dismiss when supported; fallback checks bounding rect.
    if (typeof HTMLDialogElement === "undefined" || !("closedBy" in HTMLDialogElement.prototype)) {
      dialog.addEventListener("click", (e) => {
        if (e.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
        close(cancelValue);
      });
    } else {
      dialog.addEventListener("close", () => close(cancelValue));
    }
    build(dialog, close);
    const titleEl = dialog.querySelector(".modal-title");
    if (titleEl) {
      const id = titleEl.id || `tl-modal-title-${++modalIdSeq}`;
      titleEl.id = id;
      dialog.setAttribute("aria-labelledby", id);
    }
    document.body.append(dialog);
    openModals++;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  });
}

export function confirmDialog(options: ConfirmOptions): Promise<string> {
  return runModal<string>((dialog, close) => {
    const buttons = options.buttons.map((b) =>
      h("button", { class: `button${b.primary ? " primary" : ""}${b.danger ? " danger" : ""}`, type: "button", onClick: () => close(b.id) }, b.label),
    );
    dialog.append(
      h("h2", { class: "modal-title" }, options.title),
      h("p", { class: "modal-message" }, options.message),
      options.detail ? h("p", { class: "modal-detail" }, options.detail) : "",
      h("div", { class: "modal-buttons" }, ...buttons),
    );
    queueMicrotask(() => (buttons.find((_, i) => options.buttons[i].primary) ?? buttons[0])?.focus());
  }, options.cancelId ?? "cancel");
}

export interface PromptOptions {
  title: string;
  value?: string;
  placeholder?: string;
  confirmLabel?: string;
  validate?: (value: string) => string | null;
  selectStem?: boolean;
}

export function promptDialog(options: PromptOptions): Promise<string | null> {
  return runModal<string | null>((dialog, close) => {
    const input = h("input", {
      class: "text-input",
      type: "text",
      value: options.value ?? "",
      placeholder: options.placeholder ?? "",
      spellcheck: false,
      autocomplete: "off",
    });
    const error = h("p", { class: "modal-error", role: "alert" });
    input.addEventListener("input", () => (error.textContent = ""));
    const form = h(
      "form",
      {
        onSubmit: (e: Event) => {
          e.preventDefault();
          const value = input.value.trim();
          const problem = value ? (options.validate?.(value) ?? null) : "Enter a name.";
          if (problem) {
            error.textContent = problem;
            input.focus();
            return;
          }
          close(value);
        },
      },
      h("h2", { class: "modal-title" }, options.title),
      input,
      error,
      h(
        "div",
        { class: "modal-buttons" },
        h("button", { class: "button", type: "button", onClick: () => close(null) }, "Cancel"),
        h("button", { class: "button primary", type: "submit" }, options.confirmLabel ?? "OK"),
      ),
    );
    dialog.append(form);
    queueMicrotask(() => {
      input.focus();
      const dot = options.selectStem ? input.value.lastIndexOf(".") : -1;
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    });
  }, null);
}

/** For work that takes long enough to wonder about. `onCancel` runs if the user stops it. */
export function progressDialog(title: string, onCancel: () => void): Progress {
  const message = h("p", { class: "modal-message", role: "status" });
  let finish = () => {};
  void runModal<"done" | "cancel">((dialog, close) => {
    finish = () => close("done");
    const stop = h("button", { class: "button", type: "button", onClick: () => close("cancel") }, "Cancel");
    dialog.append(h("h2", { class: "modal-title" }, title), message, h("div", { class: "modal-buttons" }, stop));
    queueMicrotask(() => stop.focus());
  }, "cancel").then((how) => how === "cancel" && onCancel());
  return { update: (text) => void (message.textContent = text), close: () => finish() };
}

// ---- toasts -----------------------------------------------------------------

export interface ToastAction {
  label: string;
  run: () => unknown;
}

export interface ToastOptions {
  type?: "info" | "success" | "warning" | "error";
  actions?: ToastAction[];
  timeout?: number;
}

let toastHost: HTMLElement | null = null;
function toasts(): HTMLElement {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(toastHost);
  }
  return toastHost;
}

function dismissToast(el: HTMLElement): void {
  el.classList.add("leaving");
  setTimeout(() => el.remove(), 170);
}

export interface Progress {
  update(message: string): void;
  close(): void;
}

export function progressToast(message: string): Progress {
  const body = h("div", { class: "toast-body" }, message);
  const el = h("div", { class: "toast info" }, icon("info"), body);
  toasts().append(el);
  return {
    update: (next) => void (body.textContent = next),
    close: () => dismissToast(el),
  };
}

export function toast(message: string, options: ToastOptions = {}): () => void {
  const type = options.type ?? "info";
  const timeout = options.timeout ?? (options.actions?.length ? 0 : type === "error" ? 8000 : 4000);
  const dismiss = (): void => {
    clearTimeout(timer);
    dismissToast(el);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // It stays as long as it is being read or used.
  const hold = () => clearTimeout(timer);
  const release = () => void (timeout > 0 && (hold(), (timer = setTimeout(dismiss, timeout))));
  const el: HTMLDivElement = h(
    "div",
    { class: `toast ${type}`, role: type === "error" ? "alert" : null, onMouseenter: hold, onMouseleave: release, onFocusin: hold, onFocusout: release },
    icon(type),
    h("div", { class: "toast-body" }, message),
    options.actions?.length
      ? h(
          "div",
          { class: "toast-actions" },
          ...options.actions.map((a) =>
            h("button", { class: "button small", type: "button", onClick: () => { dismiss(); void a.run(); } }, a.label),
          ),
        )
      : null,
    iconButton("close", "Dismiss", dismiss, "", 14),
  );
  // The same message again replaces the one that is still there. Callers word theirs so that two about different things differ.
  for (const old of toasts().children) if (old.querySelector(".toast-body")?.textContent === message) old.remove();
  toasts().append(el);
  release();
  return dismiss;
}

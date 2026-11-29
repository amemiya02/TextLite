// Modal dialogs (confirm / prompt) and toast notifications.

import { h, icon } from "../core/util";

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
  /** Returned on Escape / backdrop click. Defaults to "cancel". */
  cancelId?: string;
}

let openModals = 0;

/** True while a modal dialog is up; global shortcuts are suspended. */
export function modalOpen(): boolean {
  return openModals > 0;
}

/** Shows a modal dialog whose content `build` fills in; resolves with what it passes to `close`. */
export function runModal<T>(build: (dialog: HTMLDialogElement, close: (value: T) => void) => void, cancelValue: T): Promise<T> {
  return new Promise((resolve) => {
    const dialog = h("dialog", { class: "modal" });
    const previousFocus = document.activeElement as HTMLElement | null;
    let settled = false;
    const close = (value: T) => {
      if (settled) return;
      settled = true;
      openModals--;
      dialog.close();
      dialog.remove();
      previousFocus?.focus?.();
      resolve(value);
    };
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close(cancelValue);
    });
    dialog.addEventListener("mousedown", (e) => {
      if (e.target === dialog) close(cancelValue);
    });
    build(dialog, close);
    document.body.append(dialog);
    openModals++;
    dialog.showModal();
  });
}

export function confirmDialog(options: ConfirmOptions): Promise<string> {
  return runModal<string>((dialog, close) => {
    const buttons = options.buttons.map((b) =>
      h(
        "button",
        {
          class: `button${b.primary ? " primary" : ""}${b.danger ? " danger" : ""}`,
          type: "button",
          onClick: () => close(b.id),
        },
        b.label,
      ),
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
  /** Returns an error message, or null when the value is acceptable. */
  validate?: (value: string) => string | null;
  /** Select only the name part before the extension. */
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
    const submit = () => {
      const value = input.value.trim();
      const problem = value ? (options.validate?.(value) ?? null) : "Enter a name.";
      if (problem) {
        error.textContent = problem;
        input.focus();
        return;
      }
      close(value);
    };
    input.addEventListener("input", () => (error.textContent = ""));
    const form = h(
      "form",
      {
        onSubmit: (e: Event) => {
          e.preventDefault();
          submit();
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

// ---- toasts -----------------------------------------------------------------

export interface ToastAction {
  label: string;
  run: () => unknown;
}

export interface ToastOptions {
  type?: "info" | "success" | "warning" | "error";
  actions?: ToastAction[];
  /** Milliseconds before auto-dismiss; 0 keeps it until dismissed. */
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

export interface ProgressToast {
  update(message: string): void;
  close(): void;
}

/** A toast for a running task: it stays until closed and its text can change. */
export function progressToast(message: string): ProgressToast {
  const body = h("div", { class: "toast-body" }, message);
  const el = h("div", { class: "toast info" }, body);
  toasts().append(el);
  return {
    update(next) {
      body.textContent = next;
    },
    close() {
      el.classList.add("leaving");
      setTimeout(() => el.remove(), 160);
    },
  };
}

export function toast(message: string, options: ToastOptions = {}): () => void {
  const type = options.type ?? "info";
  const sticky = options.actions && options.actions.length > 0;
  const timeout = options.timeout ?? (sticky ? 0 : type === "error" ? 8000 : 4000);

  const dismiss = () => {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 160);
  };
  const el = h(
    "div",
    { class: `toast ${type}` },
    h("div", { class: "toast-body" }, message),
    options.actions?.length
      ? h(
          "div",
          { class: "toast-actions" },
          ...options.actions.map((a) =>
            h(
              "button",
              {
                class: "button small",
                type: "button",
                onClick: () => {
                  dismiss();
                  void a.run();
                },
              },
              a.label,
            ),
          ),
        )
      : null,
    h("button", { class: "icon-button toast-close", type: "button", title: "Dismiss", "aria-label": "Dismiss", onClick: dismiss }, icon("close", 14)),
  );
  toasts().append(el);
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}

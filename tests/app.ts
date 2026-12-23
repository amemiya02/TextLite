// Starts the whole interface on the in-memory backend, for tests that drive it.

import { menuDefinitions, registerAppCommands } from "../src/app/commands";
import { initBackend } from "../src/core/backend";
import { createLayout, type Layout } from "../src/views/layout";

export async function startApp(): Promise<void> {
  // happy-dom reports selection changes synchronously, in the middle of an editor update; browsers do not.
  const dispatch = document.dispatchEvent.bind(document);
  document.dispatchEvent = (e) => e.type === "selectionchange" || dispatch(e);
  await initBackend();
  const host = document.createElement("div");
  host.id = "app";
  document.body.append(host);
  let layout: Layout;
  registerAppCommands(() => layout);
  layout = createLayout(host, menuDefinitions);
}

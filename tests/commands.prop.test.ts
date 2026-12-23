import fc from "fast-check";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initBackend } from "../src/core/backend";
import {
  commandForKey,
  commandKey,
  handleGlobalKeydown,
  keyText,
  parseKey,
  registerCommands,
  setKeyOverrides,
  usableKey,
} from "../src/core/commands";
import { modalOpen, runModal } from "../src/ui/dialogs";

beforeAll(async () => {
  await initBackend();
});

beforeEach(() => {
  setKeyOverrides({});
});

describe("commands & shortcuts property tests (historical bug c5c44fe + counterexample #7)", () => {
  const validKeyArb = fc
    .tuple(
      fc.boolean(), // Mod
      fc.boolean(), // Alt
      fc.boolean(), // Shift
      fc.oneof(
        fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split("")),
        fc.integer({ min: 1, max: 24 }).map((n) => `F${n}`),
        fc.constantFrom("Enter", "Tab", "Escape", "Space", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Insert", "Delete", "Backspace", "=", "-", "/", "\\", "[", "]", ",", ".", "`"),
      ),
    )
    .map(([mod, alt, shift, key]) => {
      const parts: string[] = [];
      if (mod) parts.push("Mod");
      if (alt) parts.push("Alt");
      if (shift) parts.push("Shift");
      parts.push(key);
      return parts.join("+");
    })
    .filter((k) => usableKey(k));

  it("parseKey(keyText(k)) round-trips every valid shortcut", () => {
    fc.assert(
      fc.property(validKeyArb, (k) => {
        expect(parseKey(keyText(k))).toBe(k);
        expect(parseKey(keyText(k).toLowerCase())).toBe(k);
        expect(parseKey(`  ${keyText(k).replace(/\+/g, " + ")}  `)).toBe(k);
      }),
      { numRuns: 300 },
    );
  });

  it("Counterexample #7: parses Ctrl++ / Mod++ and rejects out-of-range F-keys (F0, F25..F99)", () => {
    expect(parseKey("Ctrl++")).toBe("Mod+=");
    expect(parseKey("Mod++")).toBe("Mod+=");
    expect(parseKey("Ctrl+Shift++")).toBe("Mod+Shift+=");
    expect(usableKey("F0")).toBe(false);
    expect(parseKey("F0")).toBeNull();
    fc.assert(
      fc.property(fc.integer({ min: 25, max: 99 }), (n) => {
        expect(usableKey(`F${n}`)).toBe(false);
        expect(parseKey(`F${n}`)).toBeNull();
      }),
    );
  });

  it("rejects plain typing characters without modifiers", () => {
    fc.assert(
      fc.property(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789=-/\\[],.`".split("")), (ch) => {
        expect(parseKey(ch)).toBeNull();
        expect(parseKey(`Shift+${ch}`)).toBeNull();
      }),
    );
  });

  it("overrides take precedence over defaults and removing clears keymap", () => {
    const spyA = vi.fn();
    const spyB = vi.fn();
    registerCommands([
      { id: "test.a", title: "A", key: "Mod+K", run: spyA },
      { id: "test.b", title: "B", key: "Mod+L", run: spyB },
    ]);
    expect(commandForKey("Mod+K")?.id).toBe("test.a");
    expect(setKeyOverrides({ "test.b": "Ctrl+K" })).toEqual([]);
    expect(commandForKey("Mod+K")?.id).toBe("test.b");
    expect(commandKey({ id: "test.a", title: "A", key: "Mod+K", run: spyA })).toBeUndefined();

    // Removing a command's shortcut unbinds it
    expect(setKeyOverrides({ "test.a": "" })).toEqual([]);
    expect(commandForKey("Mod+K")).toBeUndefined();
  });

  it("Historical bug c5c44fe: blocks webview shortcuts and suspends commands while modal is open", async () => {
    const fired = vi.fn();
    registerCommands([{ id: "test.reloadBlock", title: "ReloadBlock", key: "Mod+R", run: fired }]);

    // Simulate native backend flag via a spyable modal
    let closeFn!: (v: string) => void;
    const promise = runModal<string>((_dialog, close) => {
      closeFn = close;
    }, "cancel");
    expect(modalOpen()).toBe(true);

    // While modal is open, Mod+R MUST NOT fire the command
    const ev = new KeyboardEvent("keydown", { key: "r", code: "KeyR", ctrlKey: true, cancelable: true });
    handleGlobalKeydown(ev, modalOpen());
    expect(fired).not.toHaveBeenCalled();

    closeFn("done");
    await promise;
    expect(modalOpen()).toBe(false);

    // After modal closes, Mod+R fires the command
    const ev2 = new KeyboardEvent("keydown", { key: "r", code: "KeyR", ctrlKey: true, cancelable: true });
    handleGlobalKeydown(ev2, modalOpen());
    expect(fired).toHaveBeenCalledTimes(1);
    expect(ev2.defaultPrevented).toBe(true);
  });
});

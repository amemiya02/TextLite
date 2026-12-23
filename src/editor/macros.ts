// Keyboard macros: record typing, keys and commands, then replay them as one undoable change.

import { isolateHistory } from "@codemirror/commands";
import { ChangeSet, countColumn, EditorSelection, findColumn, Prec, type EditorState, type Extension } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { Emitter, isMac } from "../core/util";
import { h } from "../ui/dom";
import { bookmarkLines, withBookmarks } from "./bookmarks";

interface KeyStep {
  key: string;
  code: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export type MacroStep = { text: string } | KeyStep | { command: string };

const MAX_STEPS = 10_000;
const MAX_RUNS = 100_000;
/** How long playback may keep the window waiting before it shows progress, and how often it lets it breathe from then on. */
const PATIENCE_MS = 250;
const SLICE_MS = 50;
const PASSIVE_KEYS = new Set([
  "Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "NumLock", "ScrollLock", "Dead", "Process", "Unidentified",
]);
/** Like a failed motion in Vim, a search or a move that finds nothing ends the playback. */
const MUST_MOVE = new Set(["find.next", "find.previous", "bookmarks.next", "bookmarks.previous"]);

export const macroEvents = new Emitter<{ recording: boolean }>();

let recording: MacroStep[] | null = null;
let composed = { text: "", at: 0 };

export const isRecording = (): boolean => recording != null;

export function startRecording(): void {
  recording = [];
  macroEvents.emit("recording", true);
}

export function stopRecording(): MacroStep[] {
  const steps = recording ?? [];
  recording = null;
  macroEvents.emit("recording", false);
  return steps;
}

function record(step: MacroStep): void {
  if (!recording || recording.length >= MAX_STEPS) return;
  const last = recording[recording.length - 1];
  if ("text" in step && last && "text" in last) last.text += step.text;
  else recording.push(step);
}

export const recordCommand = (id: string): void => record({ command: id });

/** The browser handles these itself, so no key binding would replay them. */
function clipboardCommand(e: KeyboardEvent): string | null {
  const mod = (isMac ? e.metaKey : e.ctrlKey) && !e.altKey;
  const key = e.key.toLowerCase();
  if (mod && !e.shiftKey && (key === "x" || key === "c" || key === "v")) return key === "x" ? "edit.cut" : key === "c" ? "edit.copy" : "edit.paste";
  if (isMac) return null;
  if (e.key === "Insert" && e.shiftKey !== mod) return mod ? "edit.copy" : "edit.paste";
  return e.key === "Delete" && e.shiftKey && !mod ? "edit.cut" : null;
}

function recordKey(e: KeyboardEvent): void {
  if (!recording || e.isComposing || e.keyCode === 229 || PASSIVE_KEYS.has(e.key)) return;
  const typed = e.key.length === 1 && (e.getModifierState?.("AltGraph") || (!e.ctrlKey && !e.metaKey && (!e.altKey || isMac)));
  if (typed) return; // Arrives as text.
  const command = clipboardCommand(e);
  if (command) record({ command });
  else record({ key: e.key, code: e.keyCode, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey });
}

export const macroRecorder: Extension = [
  EditorView.domEventObservers({
    keydown: (e) => recordKey(e),
    compositionend(e) {
      if (!recording || !e.data) return;
      composed = { text: e.data, at: performance.now() };
      record({ text: e.data });
    },
  }),
  Prec.highest(
    EditorView.inputHandler.of((view, _from, _to, text) => {
      if (!recording || view.composing) return false;
      // The finished text, or the part of it that was new, may arrive once more right after the composition.
      const repeated = text !== "" && composed.text.includes(text) && performance.now() - composed.at < 60;
      composed = { text: "", at: 0 };
      if (!repeated) record({ text });
      return false;
    }),
  ),
];

/** Reads steps back from the session file, dropping anything malformed. */
export function readSteps(data: unknown): MacroStep[] {
  if (!Array.isArray(data)) return [];
  const steps: MacroStep[] = [];
  for (const raw of data.slice(0, MAX_STEPS)) {
    if (!raw || typeof raw !== "object") continue;
    const step = raw as Record<string, unknown>;
    if (typeof step.text === "string") steps.push({ text: step.text });
    else if (typeof step.command === "string") steps.push({ command: step.command });
    else if (typeof step.key === "string") {
      steps.push({ key: step.key, code: Number(step.code) || 0, ctrl: !!step.ctrl, alt: !!step.alt, shift: !!step.shift, meta: !!step.meta });
    }
  }
  return steps;
}

// ---- playback ---------------------------------------------------------------

export interface MacroHost {
  view: EditorView;
  /** The state to replay on, without the parts only a visible editor needs. */
  prepare(state: EditorState): EditorState;
  /** Resolves to false if the command failed. */
  runCommand(id: string): Promise<boolean>;
  withStage<T>(view: EditorView, fn: () => Promise<T>): Promise<T>;
  /** Shows that the macro is still playing. The user must not be able to edit meanwhile, only to cancel. */
  progress(onCancel: () => void): { update(text: string): void; close(): void };
}

export type PlayResult = { runs: number; stopped: "done" | "blocked" | "limit" | "conflict" | "cancelled" };

/** Up and Down by text line: a hidden view has no reliable layout, and a macro should not depend on wrapping. */
function moveByLine(view: EditorView, forward: boolean, extend: boolean): boolean {
  const { state } = view;
  let moved = false;
  const ranges = state.selection.ranges.map((range) => {
    if (!range.empty && !extend) {
      moved = true;
      return EditorSelection.cursor(forward ? range.to : range.from);
    }
    const line = state.doc.lineAt(range.head);
    const number = line.number + (forward ? 1 : -1);
    if (number < 1 || number > state.doc.lines) return range;
    moved = true;
    const goal = range.goalColumn ?? countColumn(line.text, state.tabSize, range.head - line.from);
    const target = state.doc.line(number);
    const head = target.from + findColumn(target.text, goal, state.tabSize);
    return extend ? EditorSelection.range(range.anchor, head, goal) : EditorSelection.cursor(head, 0, undefined, goal);
  });
  if (moved) view.dispatch({ selection: EditorSelection.create(ranges, state.selection.mainIndex), userEvent: "select" });
  return moved;
}

function typeText(view: EditorView, text: string): void {
  for (const char of text) {
    const { state } = view;
    const { from, to } = state.selection.main;
    const insert = () => state.update(state.replaceSelection(char), { userEvent: "input.type" });
    if (!state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, char, insert))) view.dispatch(insert());
  }
}

function pressKey(view: EditorView, step: KeyStep): boolean {
  if ((step.key === "ArrowUp" || step.key === "ArrowDown") && !step.ctrl && !step.alt && !step.meta) {
    return moveByLine(view, step.key === "ArrowDown", step.shift);
  }
  const event = { key: step.key, keyCode: step.code, ctrlKey: step.ctrl, altKey: step.alt, shiftKey: step.shift, metaKey: step.meta };
  runScopeHandlers(view, event as KeyboardEvent, "editor");
  return true;
}

/** Composes neighbours pairwise: folding thousands of edits one by one would be quadratic. */
function composeAll(sets: ChangeSet[], length: number): ChangeSet {
  if (sets.length === 0) return ChangeSet.empty(length);
  while (sets.length > 1) {
    const next: ChangeSet[] = [];
    for (let i = 0; i < sets.length; i += 2) next.push(i + 1 < sets.length ? sets[i].compose(sets[i + 1]) : sets[i]);
    sets = next;
  }
  return sets[0];
}

/**
 * Replays the steps on a hidden copy of the editor and applies the outcome in
 * one transaction, so that a single undo takes all of it back. "end" repeats
 * until the cursor stops getting closer to the end of the document.
 */
export async function playMacro(host: MacroHost, steps: readonly MacroStep[], times: number | "end"): Promise<PlayResult> {
  const { view } = host;
  const start = view.state;
  const box = view.dom.getBoundingClientRect();
  const parent = h("div", { class: "macro-stage", inert: true });
  parent.style.width = `${box.width}px`;
  parent.style.height = `${box.height}px`;
  document.body.append(parent);

  let sets: ChangeSet[] = [];
  const stage = new EditorView({
    parent,
    state: host.prepare(start),
    dispatchTransactions(transactions, target) {
      target.update(transactions);
      for (const tr of transactions) if (tr.docChanged) sets.push(tr.changes);
    },
  });

  const runOnce = async (): Promise<boolean> => {
    for (const step of steps) {
      const before = stage.state;
      if ("text" in step) typeText(stage, step.text);
      else if ("command" in step) {
        if (!(await host.runCommand(step.command))) return false;
        const stuck = stage.state.doc === before.doc && stage.state.selection.eq(before.selection);
        if (stuck && MUST_MOVE.has(step.command)) return false;
      } else if (!pressKey(stage, step)) return false;
    }
    return true;
  };

  const limit = times === "end" ? MAX_RUNS : Math.min(times, MAX_RUNS);
  const started = performance.now();
  let breath = started;
  const shown: { progress?: ReturnType<MacroHost["progress"]> } = {};
  let cancelled = false;
  let runs = 0;

  /** Now and then lets the window draw and react. */
  const breathe = async (): Promise<void> => {
    const now = performance.now();
    if (now - started < PATIENCE_MS || now - breath < SLICE_MS) return;
    shown.progress ??= host.progress(() => (cancelled = true));
    shown.progress.update(`Played ${runs.toLocaleString()} times so far.`);
    await new Promise((resolve) => setTimeout(resolve));
    breath = performance.now();
  };

  let stopped: PlayResult["stopped"] = "done";
  let end: EditorState;
  try {
    await host.withStage(stage, async () => {
      while (runs < limit) {
        const before = stage.state;
        const kept = sets.length;
        const finished = await runOnce();
        const { state } = stage;
        const head = state.selection.main.head;
        const from = before.selection.main.head;
        if (times === "end" && state.doc.lineAt(head).number < before.doc.lineAt(from).number) {
          // A search wrapped around to text that was already handled.
          stage.setState(before);
          sets = sets.slice(0, kept);
          return;
        }
        runs++;
        if (!finished) {
          stopped = times === "end" ? "done" : "blocked";
          return;
        }
        if (times === "end" && state.doc.length - head >= before.doc.length - from) return;
        await breathe();
        if (cancelled) return;
      }
      if (times === "end" || runs < times) stopped = "limit";
    });
    end = stage.state;
  } finally {
    shown.progress?.close();
    stage.destroy();
    parent.remove();
  }

  if (cancelled) return { runs: 0, stopped: "cancelled" };
  if (view.state.doc !== start.doc) return { runs: 0, stopped: "conflict" };
  const marks = bookmarkLines(end);
  const changes = composeAll(sets, start.doc.length);
  const { ranges, mainIndex } = end.selection;
  view.dispatch({
    changes,
    selection: EditorSelection.create(ranges.map((r) => EditorSelection.range(r.anchor, r.head)), mainIndex),
    effects: marks.length || bookmarkLines(start).length ? withBookmarks(marks) : [],
    annotations: isolateHistory.of("full"),
    userEvent: "input.macro",
    scrollIntoView: true,
  });
  return { runs, stopped };
}

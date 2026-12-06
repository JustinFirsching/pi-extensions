import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { browseLists, type ListBrowserList } from "@justinfirsching/pi-extension-shared/list-browser";
import { editPromptInList } from "@justinfirsching/pi-extension-shared/prompt-ui";
import type { PromptQueue, QueuedPrompt } from "./queue-state.ts";

const QUEUE_LISTS = [
  { id: "steer", title: "Steering queue" },
  { id: "followUp", title: "Prompt queue" },
] as const satisfies readonly ListBrowserList<PromptQueue>[];

export type QueueEditorCallbacks = {
  getItems: (queue: PromptQueue) => readonly QueuedPrompt[];
  registerRefresh: (refresh: () => void) => () => void;
  setOpen: (open: boolean) => void;
  deleteKeys: () => readonly string[];
  sendNowKeys: () => readonly string[];
  undoKeys: () => readonly string[];
  onEdit: (queue: PromptQueue, prompt: QueuedPrompt, text: string) => void;
  onDelete: (queue: PromptQueue, prompt: QueuedPrompt) => number | undefined;
  onRestore: (queue: PromptQueue, prompt: QueuedPrompt, index: number) => void;
  onMoveItem: (queue: PromptQueue, promptId: number, delta: number) => boolean;
  onSendNow: (queue: PromptQueue, prompt: QueuedPrompt) => void;
  afterClose: () => void;
};

/** Owns the browse/edit/delete/undo UI flow; queue mutations stay in the caller. */
export async function editPromptQueues(
  ctx: ExtensionContext,
  callbacks: QueueEditorCallbacks,
): Promise<void> {
  if (ctx.ui.getEditorText().trim().length > 0) {
    ctx.ui.notify(
      "Queue or clear the current draft before editing queued prompts.",
      "warning",
    );
    return;
  }

  type UndoEntry =
    | { kind: "delete"; queue: PromptQueue; prompt: QueuedPrompt; index: number }
    | { kind: "edit"; queue: PromptQueue; promptId: number; previousText: string };
  const undoStack: UndoEntry[] = [];

  const deletePrompt = (queue: PromptQueue, prompt: QueuedPrompt): boolean => {
    const index = callbacks.onDelete(queue, prompt);
    if (index === undefined) return false;
    undoStack.push({ kind: "delete", queue, prompt, index });
    return true;
  }

  const editPrompt = (
    queue: PromptQueue,
    prompt: QueuedPrompt,
    text: string,
  ): void => {
    if (!callbacks.getItems(queue).some((item) => item.id === prompt.id)) return;
    undoStack.push({
      kind: "edit",
      queue,
      promptId: prompt.id,
      previousText: prompt.text,
    });
    callbacks.onEdit(queue, prompt, text);
  };

  const undoLastChange = (): boolean => {
    const undo = undoStack.at(-1);
    if (!undo) return false;

    if (undo.kind === "delete") {
      if (callbacks.getItems(undo.queue).some((item) => item.id === undo.prompt.id)) {
        undoStack.pop();
        return false;
      }
      callbacks.onRestore(undo.queue, undo.prompt, undo.index);
      undoStack.pop();
      return true;
    }

    const prompt = callbacks.getItems(undo.queue).find(
      (item) => item.id === undo.promptId,
    );
    if (!prompt) {
      undoStack.pop();
      return false;
    }
    callbacks.onEdit(undo.queue, prompt, undo.previousText);
    undoStack.pop();
    return true;
  };

  callbacks.setOpen(true);
  try {
    while (true) {
      const selection = await browseLists<PromptQueue, "delete" | "send", "undo">(ctx, {
        title: "Prompt queues",
        lists: QUEUE_LISTS,
        getItems: callbacks.getItems,
        registerRefresh: callbacks.registerRefresh,
        onMoveItem: callbacks.onMoveItem,
        actions: [
          { key: callbacks.deleteKeys(), label: "delete", action: "delete" },
          { key: callbacks.sendNowKeys(), label: "send now", action: "send" },
        ],
        globalActions: [
          { key: callbacks.undoKeys(), label: "undo", action: "undo" },
        ],
        onGlobalAction: (action) => {
          if (action === "undo" && !undoLastChange()) {
            ctx.ui.notify("Nothing to undo.", "info");
          }
        },
        enterLabel: "edit",
        blockedMessage: "Browse prompt queues",
      });
      if (!selection) return;

      const items = callbacks.getItems(selection.listId);
      const prompt = items.find((item) => item.id === selection.itemId);
      if (!prompt) continue;

      if (selection.action === "delete") {
        deletePrompt(selection.listId, prompt);
        continue;
      }

      if (selection.action === "send") {
        callbacks.onSendNow(selection.listId, prompt);
        return;
      }
      const queueName = selection.listId === "steer" ? "steering" : "prompt";
      await editPromptInList(ctx, {
        title: `Edit ${queueName} prompt`,
        items,
        selected: prompt,
        getKey: (item) => item.id,
        getText: (item) => item.text,
        onDelete: (item) => {
          deletePrompt(selection.listId, item);
        },
        onEdit: (item, text) => {
          editPrompt(selection.listId, item, text);
        },
      });
    }
  } finally {
    callbacks.setOpen(false);
    callbacks.afterClose();
  }
}

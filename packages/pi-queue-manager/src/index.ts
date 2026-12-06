import {
  type AgentSettledEvent,
  type ExtensionAPI,
  type ExtensionContext,
  type InputEvent,
  type InputEventResult,
  type MessageEndEvent,
  type SessionStartEvent,
  type Theme,
  type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { Text, type Component, type TUI } from "@earendil-works/pi-tui";
import { editPromptQueues, type QueueEditorCallbacks } from "./queue-editor.ts";
import { registerSessionBranchReplay } from "@justinfirsching/pi-extension-shared/session-events";
import {
  PromptQueueState,
  type PendingDispatch,
  type PromptQueue,
  type QueueEvent,
  type QueueReplayEntry,
  type QueuedPrompt,
} from "./queue-state.ts";

function queuedPromptContent(
  prompt: QueuedPrompt,
): string | (TextContent | ImageContent)[] {
  return prompt.images?.length
    ? [{ type: "text", text: prompt.text }, ...prompt.images]
    : prompt.text;
}

const openMenuKeys = ["ctrl+shift+q"] as const;
const queueDeleteKeys = ["x"] as const;
const queueSendNowKeys = ["s"] as const;
const queueUndoKeys = ["u"] as const;

export default function queueManagerExtension(pi: ExtensionAPI) {
  const queues = new PromptQueueState();
  let activeContext: ExtensionContext | undefined;
  let queueEditorOpen = false;
  let editorCloseWaiters: Array<() => void> = [];
  let pendingDispatch: PendingDispatch | undefined;
  let pendingSendNow: PendingDispatch | undefined;
  let pendingSteeringDispatch: QueuedPrompt[] = [];
  let handoffSteeringPrompt: QueuedPrompt | undefined;
  let refreshQueueScreen: () => void = () => {};

  function hasEditorDraft(): boolean {
    return (activeContext?.ui.getEditorText().trim().length ?? 0) > 0;
  }

  function waitForQueueEditorClose(): Promise<void> {
    if (!queueEditorOpen) return Promise.resolve();
    return new Promise((resolve) => editorCloseWaiters.push(resolve));
  }

  function closeQueueEditor(): void {
    queueEditorOpen = false;
    const waiters = editorCloseWaiters;
    editorCloseWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function appendQueueEvent(event: QueueEvent): void {
    pi.appendEntry(event.customType, event.data);
  }

  function resetQueueState(): void {
    queues.reset();
    pendingDispatch = undefined;
    pendingSendNow = undefined;
    pendingSteeringDispatch = [];
  }

  function applyQueueEvent(entry: QueueReplayEntry): void {
    queues.apply(entry);
  }

  function refreshAfterReplay(): void {
    // Tree navigation replays the event log; the move itself must not consume an item.
    updateQueueWidget();
  }

  const unregisterReplay = registerSessionBranchReplay(pi, {
    reset: resetQueueState,
    apply: applyQueueEvent,
    afterReplay: refreshAfterReplay,
  });

  function renderQueueStatus(_tui: TUI, theme: Theme): Component {
    const status = [
      queues.count("steer") > 0 ? `Steer ${queues.count("steer")}` : undefined,
      queues.count("followUp") > 0 ? `Prompt ${queues.count("followUp")}` : undefined,
    ]
      .filter((item): item is string => item !== undefined)
      .join(" · ");
    return new Text(theme.fg("muted", status));
  }

  function updateQueueWidget(): void {
    if (!activeContext) return;
    if (queueEditorOpen || queues.totalCount === 0) {
      activeContext.ui.setWidget("prompt-queue", undefined);
      refreshQueueScreen();
      return;
    }

    activeContext.ui.setWidget("prompt-queue", renderQueueStatus, {
      placement: "aboveEditor",
    });
    refreshQueueScreen();
  }

  function dispatchPendingSendNow(ctx: ExtensionContext): boolean {
    if (!pendingSendNow || queueEditorOpen || !ctx.isIdle() || hasEditorDraft()) {
      return false;
    }

    const dispatch = pendingSendNow;
    pendingSendNow = undefined;
    pendingDispatch = { ...dispatch, awaitingMessageEnd: true };
    updateQueueWidget();
    pi.sendUserMessage(queuedPromptContent(dispatch.prompt), {
      expandPromptTemplates: true,
    });
    return true;
  }

  function dispatchNext(): void {
    if (
      queueEditorOpen ||
      hasEditorDraft() ||
      queues.count("steer") > 0 ||
      pendingSteeringDispatch.length > 0 ||
      pendingSendNow
    ) {
      return;
    }

    const prompt = queues.shift("followUp");
    if (!prompt) return;

    // Commit dequeue when the prompt's assistant turn ends. Rewinding before
    // that event leaves the item queued; rewinding past it keeps it popped.
    pendingDispatch = { prompt, queue: "followUp", awaitingMessageEnd: true };
    updateQueueWidget();
    pi.sendUserMessage(queuedPromptContent(prompt), { expandPromptTemplates: true });
  }

  function enqueuePrompt(
    text: string,
    queue: PromptQueue,
    images?: ImageContent[],
  ): void {
    const ctx = activeContext;
    if (!ctx) return;

    const prompt = queues.enqueue(queue, text, images);
    appendQueueEvent({
      customType: "queue_append",
      data: { prompt, queue },
    });
    updateQueueWidget();

    const queueName = queue === "steer" ? "Steering" : "Follow-up";
    ctx.ui.notify(`${queueName} prompt queued. ${queues.count(queue)} in this queue.`, "info");
    if (queue === "followUp" && ctx.isIdle()) dispatchNext();
  }

  function enqueueFollowUp(text: string, images?: ImageContent[]): void {
    enqueuePrompt(text, "followUp", images);
  }

  function enqueueSteering(text: string, images?: ImageContent[]): void {
    enqueuePrompt(text, "steer", images);
  }

  function handleInput(event: InputEvent): InputEventResult {
    if (event.streamingBehavior === "steer") {
      // Let this extension's own handoff pass through instead of capturing it again.
      if (
        event.source === "extension" &&
        event.text === handoffSteeringPrompt?.text
      ) {
        handoffSteeringPrompt = undefined;
        return { action: "continue" };
      }
      enqueueSteering(event.text, event.images);
      return { action: "handled" };
    }

    if (event.streamingBehavior === "followUp") {
      enqueueFollowUp(event.text, event.images);
      return { action: "handled" };
    }

    return { action: "continue" };
  }

  function handleMessageEnd(event: MessageEndEvent, ctx: ExtensionContext): void {
    if (event.message.role !== "user") return;

    if (pendingDispatch?.awaitingMessageEnd) {
      pendingDispatch.awaitingMessageEnd = false;
      return;
    }

    const prompt = pendingSteeringDispatch.shift();
    if (!prompt) return;
    if (handoffSteeringPrompt?.id === prompt.id) handoffSteeringPrompt = undefined;
    // The local queue was popped when handed to Pi; message_end releases the in-flight gate.
    updateQueueWidget();

    // If Send Now is waiting, stop before the model responds to this steer.
    if (pendingSendNow) ctx.abort();
  }

  async function handleTurnEnd(event: TurnEndEvent, ctx: ExtensionContext): Promise<void> {
    if (pendingDispatch && event.outcome === "completed") {
      appendQueueEvent({
        customType: "queue_pop",
        data: { promptId: pendingDispatch.prompt.id, queue: pendingDispatch.queue },
      });
      pendingDispatch = undefined;
    }
    updateQueueWidget();
    // Pi emits turn_end for errors and aborts too, but doesn't poll its native
    // steering queue afterward. Keep local prompts queued until a completed turn.
    if (event.outcome !== "completed") return;

    // Send Now has already aborted, or is waiting to abort after a pending
    // native steer reaches message_end. Do not hand off another local steer.
    if (pendingSendNow) return;

    // Only hand off another steer after message_end confirms the previous one
    // reached the conversation. Otherwise leave it local for the next run.
    if (pendingSteeringDispatch.length > 0 || queues.count("steer") === 0) return;
    if (queueEditorOpen) await waitForQueueEditorClose();
    if (pendingSendNow || queues.count("steer") === 0) return;

    const prompt = queues.shift("steer");
    if (!prompt) return;
    pendingSteeringDispatch.push(prompt);
    appendQueueEvent({
      customType: "queue_pop",
      data: { promptId: prompt.id, queue: "steer" },
    });
    updateQueueWidget();

    handoffSteeringPrompt = prompt;
    try {
      pi.sendUserMessage(queuedPromptContent(prompt), {
        deliverAs: "steer",
        expandPromptTemplates: true,
      });
    } catch (error) {
      const pendingIndex = pendingSteeringDispatch.indexOf(prompt);
      if (pendingIndex >= 0) pendingSteeringDispatch.splice(pendingIndex, 1);
      queues.restore("steer", prompt, 0);
      handoffSteeringPrompt = undefined;
      appendQueueEvent({
        customType: "queue_append",
        data: { prompt, queue: "steer", index: 0 },
      });
      updateQueueWidget();
      ctx.ui.notify(`Could not dispatch steering prompt: ${String(error)}`, "warning");
    }
  }

  function handleAgentSettled(_event: AgentSettledEvent, ctx: ExtensionContext): void {
    // Pi owns any prompt already handed off, even if it did not produce message_end
    // (for example, an extension command). Do not restore it here or it may run twice.
    pendingSteeringDispatch = [];
    handoffSteeringPrompt = undefined;

    let restoredPendingDispatch = false;
    if (pendingDispatch) {
      queues.restore(pendingDispatch.queue, pendingDispatch.prompt, 0);
      pendingDispatch = undefined;
      restoredPendingDispatch = true;
    }
    if (pendingSendNow && dispatchPendingSendNow(ctx)) return;
    if (
      restoredPendingDispatch ||
      queues.count("steer") > 0 ||
      pendingSteeringDispatch.length > 0
    ) {
      updateQueueWidget();
      return;
    }
    if (ctx.isIdle()) dispatchNext();
  }

  function getQueueItems(queue: PromptQueue): readonly QueuedPrompt[] {
    return queues.list(queue);
  }

  function registerQueueScreenRefresh(refresh: () => void): () => void {
    refreshQueueScreen = refresh;
    return () => {
      if (refreshQueueScreen === refresh) refreshQueueScreen = () => {};
    };
  }

  function setQueueEditorOpen(open: boolean): void {
    if (open) {
      queueEditorOpen = true;
      updateQueueWidget();
      return;
    }

    closeQueueEditor();
    updateQueueWidget();
  }

  function onQueueEdit(queue: PromptQueue, prompt: QueuedPrompt, text: string): void {
    if (!queues.edit(queue, prompt.id, text)) return;
    appendQueueEvent({
      customType: "queue_edit",
      data: { promptId: prompt.id, text, queue },
    });
    updateQueueWidget();
  }

  function onQueueDelete(queue: PromptQueue, prompt: QueuedPrompt): number | undefined {
    const removed = queues.removeAt(queue, prompt.id);
    if (!removed) return undefined;
    appendQueueEvent({
      customType: "queue_pop",
      data: { promptId: removed.prompt.id, queue },
    });
    updateQueueWidget();
    return removed.index;
  }

  function onQueueRestore(queue: PromptQueue, prompt: QueuedPrompt, index: number): void {
    queues.restore(queue, prompt, index);
    appendQueueEvent({
      customType: "queue_append",
      data: { prompt, queue, index },
    });
    updateQueueWidget();
  }

  function onQueueMove(queue: PromptQueue, promptId: number, delta: number): boolean {
    const index = queues.move(queue, promptId, delta);
    if (index === undefined) return false;
    appendQueueEvent({
      customType: "queue_move",
      data: { promptId, index, queue },
    });
    updateQueueWidget();
    return true;
  }

  function onQueueSendNow(queue: PromptQueue, prompt: QueuedPrompt): void {
    if (pendingSendNow) {
      activeContext?.ui.notify("A Send Now request is already pending.", "warning");
      return;
    }

    const removed = queues.remove(queue, prompt.id);
    if (!removed) return;
    pendingSendNow = { prompt: removed, queue };
    updateQueueWidget();
    if (!activeContext?.isIdle() && pendingSteeringDispatch.length === 0) {
      activeContext?.abort();
    }
  }

  function afterQueueEditorClose(): void {
    if (pendingSendNow && activeContext) {
      dispatchPendingSendNow(activeContext);
    } else if (activeContext?.isIdle()) {
      dispatchNext();
    }
  }

  const queueEditorCallbacks: QueueEditorCallbacks = {
    getItems: getQueueItems,
    registerRefresh: registerQueueScreenRefresh,
    setOpen: setQueueEditorOpen,
    deleteKeys: () => queueDeleteKeys,
    sendNowKeys: () => queueSendNowKeys,
    undoKeys: () => queueUndoKeys,
    onEdit: onQueueEdit,
    onDelete: onQueueDelete,
    onRestore: onQueueRestore,
    onMoveItem: onQueueMove,
    onSendNow: onQueueSendNow,
    afterClose: afterQueueEditorClose,
  };

  function editQueuedPrompt(ctx: ExtensionContext): void {
    void editPromptQueues(ctx, queueEditorCallbacks).catch((error) => {
      ctx.ui.notify(`Queue editor failed: ${String(error)}`, "error");
    });
  }

  for (const key of openMenuKeys) {
    pi.registerShortcut(key, {
      description: "Open prompt queue manager",
      handler: (ctx) => {
        if (ctx.mode === "tui") editQueuedPrompt(ctx);
      },
    });
  }

  function handleSessionStart(_event: SessionStartEvent, ctx: ExtensionContext): void {
    activeContext = ctx;
    updateQueueWidget();
  }

  pi.on("input", handleInput);
  pi.on("message_end", handleMessageEnd);
  pi.on("turn_end", handleTurnEnd);
  pi.on("agent_settled", handleAgentSettled);
  pi.on("session_start", handleSessionStart);
  pi.on("session_shutdown", unregisterReplay);
}

import type { CustomEntry } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";

export type PromptQueue = "followUp" | "steer";
export type QueuedPrompt = { id: number; text: string; images?: ImageContent[] };
export type PendingDispatch = {
  prompt: QueuedPrompt;
  queue: PromptQueue;
  awaitingMessageEnd?: boolean;
};

export type QueueAppendEvent = {
  customType: "queue_append";
  data: { prompt: QueuedPrompt; queue?: PromptQueue; index?: number };
};

export type QueueEditEvent = {
  customType: "queue_edit";
  data: { promptId: number; text: string; queue?: PromptQueue };
};

export type QueuePopEvent = {
  customType: "queue_pop";
  data: { promptId: number; queue?: PromptQueue };
};

export type QueueMoveEvent = {
  customType: "queue_move";
  data: { promptId: number; index: number; queue: PromptQueue };
};

export type QueueEvent =
  | QueueAppendEvent
  | QueueEditEvent
  | QueuePopEvent
  | QueueMoveEvent;

export type QueueAppendReplayEntry = CustomEntry<{
  prompt: QueuedPrompt;
  queue?: PromptQueue;
  index?: number;
}> & { customType: "queue_append" };

export type QueueEditReplayEntry = CustomEntry<{
  promptId: number;
  text: string;
  queue?: PromptQueue;
}> & { customType: "queue_edit" };

export type QueuePopReplayEntry = CustomEntry<{
  promptId: number;
  queue?: PromptQueue;
}> & { customType: "queue_pop" };

export type QueueMoveReplayEntry = CustomEntry<{
  promptId: number;
  index: number;
  queue: PromptQueue;
}> & { customType: "queue_move" };

export type QueueReplayEntry =
  | QueueAppendReplayEntry
  | QueueEditReplayEntry
  | QueuePopReplayEntry
  | QueueMoveReplayEntry;

/** Owns the extension-managed steering and follow-up queues and their stable IDs. */
export class PromptQueueState {
  private items: Record<PromptQueue, QueuedPrompt[]> = {
    followUp: [],
    steer: [],
  };
  private nextId = 1;

  list(queue: PromptQueue): readonly QueuedPrompt[] {
    return this.items[queue];
  }

  count(queue: PromptQueue): number {
    return this.items[queue].length;
  }

  get totalCount(): number {
    return this.items.followUp.length + this.items.steer.length;
  }

  enqueue(queue: PromptQueue, text: string, images?: ImageContent[]): QueuedPrompt {
    const prompt = this.clonePrompt({ id: this.nextId++, text, images });
    this.items[queue].push(prompt);
    return this.clonePrompt(prompt);
  }

  find(queue: PromptQueue, id: number): QueuedPrompt | undefined {
    return this.items[queue].find((prompt) => prompt.id === id);
  }

  edit(queue: PromptQueue, id: number, text: string): QueuedPrompt | undefined {
    const prompt = this.find(queue, id);
    if (prompt) prompt.text = text;
    return prompt;
  }

  remove(queue: PromptQueue, id: number): QueuedPrompt | undefined {
    return this.removeAt(queue, id)?.prompt;
  }

  removeAt(
    queue: PromptQueue,
    id: number,
  ): { prompt: QueuedPrompt; index: number } | undefined {
    const items = this.items[queue];
    const index = items.findIndex((prompt) => prompt.id === id);
    if (index < 0) return undefined;
    const [prompt] = items.splice(index, 1);
    return prompt ? { prompt, index } : undefined;
  }

  shift(queue: PromptQueue): QueuedPrompt | undefined {
    return this.items[queue].shift();
  }

  move(queue: PromptQueue, id: number, delta: number): number | undefined {
    const items = this.items[queue];
    const sourceIndex = items.findIndex((prompt) => prompt.id === id);
    if (sourceIndex < 0) return undefined;
    const targetIndex = Math.max(0, Math.min(items.length - 1, sourceIndex + delta));
    if (targetIndex === sourceIndex) return undefined;
    const [prompt] = items.splice(sourceIndex, 1);
    if (!prompt) return undefined;
    items.splice(targetIndex, 0, prompt);
    return targetIndex;
  }

  private moveTo(queue: PromptQueue, id: number, index: number): void {
    const items = this.items[queue];
    const sourceIndex = items.findIndex((prompt) => prompt.id === id);
    if (sourceIndex < 0) return;
    const [prompt] = items.splice(sourceIndex, 1);
    if (!prompt) return;
    const targetIndex = Math.max(0, Math.min(index, items.length));
    items.splice(targetIndex, 0, prompt);
  }

  /** Restore at a specific slot, or append when no slot is supplied. */
  restore(queue: PromptQueue, prompt: QueuedPrompt, index = this.items[queue].length): void {
    const items = this.items[queue];
    const restored = this.clonePrompt(prompt);
    const insertAt = Math.max(0, Math.min(index, items.length));
    items.splice(insertAt, 0, restored);
    this.nextId = Math.max(this.nextId, restored.id + 1);
  }

  private clonePrompt(prompt: QueuedPrompt): QueuedPrompt {
    return {
      id: prompt.id,
      text: prompt.text,
      ...(prompt.images
        ? { images: prompt.images.map((image) => ({ ...image })) }
        : {}),
    };
  }

  reset(): void {
    this.items = { followUp: [], steer: [] };
    this.nextId = 1;
  }

  apply(entry: QueueReplayEntry): void {
    switch (entry.customType) {
      case "queue_append":
        this.restore(
          entry.data.queue ?? "followUp",
          entry.data.prompt,
          entry.data.index,
        );
        return;
      case "queue_edit":
        this.edit(
          entry.data.queue ?? "followUp",
          entry.data.promptId,
          entry.data.text,
        );
        return;
      case "queue_pop":
        this.remove(entry.data.queue ?? "followUp", entry.data.promptId);
        return;
      case "queue_move":
        this.moveTo(entry.data.queue, entry.data.promptId, entry.data.index);
    }
  }
}

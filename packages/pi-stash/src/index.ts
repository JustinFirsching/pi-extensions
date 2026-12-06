import type {
  CustomEntry,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { browseLists } from "@justinfirsching/pi-extension-shared/list-browser";
import { pickPrompt } from "@justinfirsching/pi-extension-shared/prompt-ui";
import { registerSessionBranchReplay } from "@justinfirsching/pi-extension-shared/session-events";

const toggleStashKeys = ["ctrl+s"] as const;
const openStashManagerKeys = ["ctrl+shift+s"] as const;
const deleteStashedDraftKeys = ["x"] as const;

type StashEvent =
  | { customType: "stash_append"; data: { text: string } }
  | { customType: "stash_pop"; data: { index: number } }
  | {
      customType: "stash_move";
      data: { fromIndex: number; toIndex: number };
    };

type StashReplayEntry =
  | (CustomEntry<{ text: string }> & { customType: "stash_append" })
  | (CustomEntry<{ index: number }> & { customType: "stash_pop" })
  | (CustomEntry<{ fromIndex: number; toIndex: number }> & {
      customType: "stash_move";
    });

export default function stashExtension(pi: ExtensionAPI) {
  let stashedDrafts: string[] = [];
  let handleToggleShortcut: (() => void) | undefined;
  let handleManagerShortcut: (() => void) | undefined;

  for (const key of toggleStashKeys) {
    pi.registerShortcut(key, {
      description: "Toggle prompt stash",
      handler: (ctx) => {
        if (ctx.mode === "tui") handleToggleShortcut?.();
      },
    });
  }
  for (const key of openStashManagerKeys) {
    pi.registerShortcut(key, {
      description: "Open prompt stash manager",
      handler: (ctx) => {
        if (ctx.mode === "tui") handleManagerShortcut?.();
      },
    });
  }

  const appendStashEvent = (event: StashEvent) =>
    pi.appendEntry(event.customType, event.data);

  function resetStashState(): void {
    stashedDrafts = [];
  }

  function removeStashedDraft(index: number): string | undefined {
    const text = stashedDrafts[index];
    if (text === undefined) return undefined;

    stashedDrafts.splice(index, 1);
    appendStashEvent({ customType: "stash_pop", data: { index } });
    return text;
  }

  function moveStashedDraft(fromIndex: number, toIndex: number): boolean {
    if (
      fromIndex < 0 || fromIndex >= stashedDrafts.length ||
      toIndex < 0 || toIndex >= stashedDrafts.length ||
      fromIndex === toIndex
    ) {
      return false;
    }

    const [text] = stashedDrafts.splice(fromIndex, 1);
    if (text === undefined) return false;
    stashedDrafts.splice(toIndex, 0, text);
    appendStashEvent({
      customType: "stash_move",
      data: { fromIndex, toIndex },
    });
    return true;
  }

  function applyStashEvent(entry: StashReplayEntry): void {
    switch (entry.customType) {
      case "stash_append":
        stashedDrafts.push(entry.data.text);
        return;
      case "stash_pop":
        if (stashedDrafts[entry.data.index] !== undefined) {
          stashedDrafts.splice(entry.data.index, 1);
        }
        return;
      case "stash_move": {
        const { fromIndex, toIndex } = entry.data;
        if (
          fromIndex < 0 || fromIndex >= stashedDrafts.length ||
          toIndex < 0 || toIndex >= stashedDrafts.length
        ) {
          return;
        }
        const [text] = stashedDrafts.splice(fromIndex, 1);
        if (text !== undefined) stashedDrafts.splice(toIndex, 0, text);
      }
    }
  }

  function reconcileStashDraft(ctx: ExtensionContext): void {
    // If Pi restored a stashed draft into the composer, don't offer a duplicate.
    const draft = ctx.ui.getEditorText().trim();
    const index = draft
      ? stashedDrafts.findIndex((text) => text.trim() === draft)
      : -1;
    if (index >= 0) {
      stashedDrafts.splice(index, 1);
      appendStashEvent({ customType: "stash_pop", data: { index } });
    }
  }

  const unregisterReplay = registerSessionBranchReplay(pi, {
    reset: resetStashState,
    apply: applyStashEvent,
    afterReplay: reconcileStashDraft,
  });
  pi.on("session_shutdown", unregisterReplay);

  pi.on("session_start", (_event, ctx) => {
    const restoreDraft = (selectedIndex: number | undefined) => {
      if (selectedIndex === undefined) return;

      const text = removeStashedDraft(selectedIndex);
      if (text === undefined) return;

      ctx.ui.setEditorText(text);
      ctx.ui.notify(
        `Draft restored. ${stashedDrafts.length} stashed ${stashedDrafts.length === 1 ? "prompt" : "prompts"} remain.`,
        "info",
      );
    };

    const deleteDraft = (selectedIndex: number): void => {
      if (removeStashedDraft(selectedIndex) === undefined) return;
      ctx.ui.notify(
        `Draft deleted. ${stashedDrafts.length} stashed ${stashedDrafts.length === 1 ? "prompt" : "prompts"} remain.`,
        "info",
      );
    };

    const openStashManager = async () => {
      if (ctx.mode === "tui") {
        while (true) {
          const options = stashedDrafts
            .map((text, index) => ({ id: index, text, label: "" }))
            .reverse();
          const updateOptionLabels = () => {
            options.forEach((item, index) => {
              item.label = `Draft ${index + 1}: ${item.text.replace(/\s+/g, " ").trim()}`;
            });
          };
          updateOptionLabels();
          const selection = await browseLists(ctx, {
            title: "Stash manager",
            lists: [{ id: "stash", title: "Stashed prompts" }],
            getItems: () => options,
            actions: [{ key: deleteStashedDraftKeys, label: "delete", action: "delete" }],
            onMoveItem: (_listId, itemId, delta) => {
              const fromDisplayIndex = options.findIndex((item) => item.id === itemId);
              const toDisplayIndex = fromDisplayIndex + delta;
              if (
                fromDisplayIndex < 0 ||
                toDisplayIndex < 0 ||
                toDisplayIndex >= options.length
              ) {
                return false;
              }

              const length = stashedDrafts.length;
              const fromIndex = length - 1 - fromDisplayIndex;
              const toIndex = length - 1 - toDisplayIndex;
              if (!moveStashedDraft(fromIndex, toIndex)) return false;

              const [item] = options.splice(fromDisplayIndex, 1);
              if (item) options.splice(toDisplayIndex, 0, item);
              updateOptionLabels();
              return true;
            },
            enterLabel: "restore",
            blockedMessage: "Stash manager",
          });
          if (!selection) return;

          const selectedDisplayIndex = options.findIndex(
            (item) => item.id === selection.itemId,
          );
          if (selectedDisplayIndex < 0) return;
          const selectedIndex = stashedDrafts.length - 1 - selectedDisplayIndex;

          if (selection.action === "delete") {
            deleteDraft(selectedIndex);
            continue;
          }

          restoreDraft(selectedIndex);
          return;
        }
      }

      while (true) {
        const options = stashedDrafts
          .map((text, index) => ({ index, text }))
          .reverse();
        const selected = await pickPrompt(
          ctx,
          "Stash manager",
          options,
          (draft) => draft.text,
          (_draft, index, preview) => `Draft ${options.length - index}: ${preview}`,
        );
        if (!selected) return;

        const action = await ctx.ui.select(
          "Stashed prompt",
          ["Restore", "Delete", "Move up", "Move down", "Cancel"],
        );
        if (action === "Delete") {
          deleteDraft(selected.index);
          continue;
        }
        if (action === "Move up" || action === "Move down") {
          const delta = action === "Move up" ? 1 : -1;
          if (!moveStashedDraft(selected.index, selected.index + delta)) {
            ctx.ui.notify(
              action === "Move up" ? "Draft is already at the top." : "Draft is already at the bottom.",
              "info",
            );
          }
          continue;
        }
        if (action === "Restore") restoreDraft(selected.index);
        return;
      }
    };

    handleManagerShortcut = () => {
      if (ctx.ui.getEditorText().length > 0) {
        ctx.ui.notify("Clear the current draft to browse stashed prompts.", "info");
      } else {
        void openStashManager();
      }
    };

    handleToggleShortcut = () => {
      const editorText = ctx.ui.getEditorText();
      if (editorText.length > 0) {
        stashedDrafts.push(editorText);
        appendStashEvent({
          customType: "stash_append",
          data: { text: editorText },
        });
        ctx.ui.setEditorText("");
        ctx.ui.notify(
          `Draft stashed. ${stashedDrafts.length} stashed ${stashedDrafts.length === 1 ? "prompt" : "prompts"}.`,
          "info",
        );
      } else if (stashedDrafts.length > 0) {
        restoreDraft(stashedDrafts.length - 1);
      } else {
        ctx.ui.notify("No stashed prompts to restore.", "info");
      }
    };

  });
}

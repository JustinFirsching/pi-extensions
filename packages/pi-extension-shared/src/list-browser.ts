import type {
  AppKeybinding,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  matchesKey,
  truncateToWidth,
  type KeyId,
  visibleWidth,
} from "@earendil-works/pi-tui";

export type ListBrowserItem = { id: number; text: string; label?: string };
export type ListBrowserList<TListId extends string> = {
  id: TListId;
  title: string;
};
export type ListBrowserSelection<
  TListId extends string,
  TAction extends string = never,
> = {
  listId: TListId;
  itemId: number;
  action: "select" | TAction;
};
export type ListBrowserAction<TAction extends string> = {
  key: string | readonly string[];
  label: string;
  action: TAction;
};

export type ListBrowserOptions<
  TListId extends string,
  TItemAction extends string = never,
  TGlobalAction extends string = never,
> = {
  title: string;
  lists: readonly ListBrowserList<TListId>[];
  getItems: (listId: TListId) => readonly ListBrowserItem[];
  registerRefresh?: (refresh: () => void) => () => void;
  actions?: readonly ListBrowserAction<TItemAction>[];
  onMoveItem?: (listId: TListId, itemId: number, delta: number) => boolean;
  globalActions?: readonly ListBrowserAction<TGlobalAction>[];
  onGlobalAction?: (action: TGlobalAction) => void;
  enterLabel?: string;
  blockedMessage?: string;
};

/** A vertically stacked, Tab-navigable browser for one or more lists. */
export async function browseLists<
  TListId extends string,
  TItemAction extends string = never,
  TGlobalAction extends string = never,
>(
  ctx: ExtensionContext,
  options: ListBrowserOptions<TListId, TItemAction, TGlobalAction>,
): Promise<ListBrowserSelection<TListId, TItemAction> | undefined> {
  if (ctx.mode !== "tui" || options.lists.length === 0) return undefined;

  return ctx.ui.custom<ListBrowserSelection<TListId, TItemAction> | undefined>(
    (tui, theme, keybindings, done) => {
      let activeListIndex = 0;
      const selectedIndex = new Map<TListId, number>(
        options.lists.map((list) => [list.id, 0]),
      );
      const scrollTop = new Map<TListId, number>(
        options.lists.map((list) => [list.id, 0]),
      );
      let visibleRows = 1;
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      const keybindingKeys = (action: AppKeybinding): readonly string[] =>
        keybindings.getKeys(action);
      const selectUpKeys = keybindingKeys("tui.select.up");
      const selectDownKeys = keybindings.getKeys("tui.select.down");
      const pageUpKeys = keybindings.getKeys("tui.select.pageUp");
      const pageDownKeys = keybindings.getKeys("tui.select.pageDown");
      const withShift = (keys: readonly string[]) =>
        keys.map((key) => `shift+${key}`);
      const matchesAnyKey = (data: string, keys: readonly string[]) =>
        keys.some((key) => matchesKey(data, key as KeyId));
      const moveUpKeys = withShift(selectUpKeys);
      const moveDownKeys = withShift(selectDownKeys);
      const movePageUpKeys = withShift(pageUpKeys);
      const movePageDownKeys = withShift(pageDownKeys);

      const invalidate = () => {
        cachedWidth = undefined;
        cachedLines = undefined;
      };
      const requestRender = () => {
        invalidate();
        tui.requestRender();
      };
      const unregisterRefresh = options.registerRefresh?.(requestRender);

      const keepSelectionVisible = (listId: TListId) => {
        const length = options.getItems(listId).length;
        if (length === 0) {
          selectedIndex.set(listId, 0);
          scrollTop.set(listId, 0);
          return;
        }

        const selected = Math.max(0, Math.min(selectedIndex.get(listId) ?? 0, length - 1));
        let top = Math.max(0, Math.min(scrollTop.get(listId) ?? 0, length - visibleRows));
        if (selected < top) top = selected;
        else if (selected >= top + visibleRows) top = selected - visibleRows + 1;
        selectedIndex.set(listId, selected);
        scrollTop.set(listId, top);
      };

      const renderList = (listId: TListId, width: number): string[] => {
        const list = options.lists.find((item) => item.id === listId);
        if (!list) return [];

        const items = options.getItems(listId);
        keepSelectionVisible(listId);
        const focused = options.lists[activeListIndex]?.id === listId;
        const header = `${focused ? theme.fg("accent", "▸ ") : "  "}${theme.fg(
          focused ? "accent" : "muted",
          `${list.title} (${items.length})`,
        )}`;
        const lines = options.lists.length > 1
          ? [truncateToWidth(header, width)]
          : [];

        for (let row = 0; row < visibleRows; row += 1) {
          const index = (scrollTop.get(listId) ?? 0) + row;
          const item = items[index];
          if (!item) {
            lines.push(
              row === 0 && items.length === 0
                ? truncateToWidth(`  ${theme.fg("dim", "(empty)")}`, width)
                : "",
            );
            continue;
          }

          const selected = focused && index === (selectedIndex.get(listId) ?? 0);
          const prefix = selected ? theme.fg("accent", "› ") : "  ";
          const text = (item.label ?? item.text).replace(/\s+/g, " ").trim();
          lines.push(
            truncateToWidth(
              `${prefix}${selected ? theme.fg("accent", text) : theme.fg("text", text)}`,
              width,
            ),
          );
        }
        return lines;
      };

      const moveSelection = (delta: number) => {
        const list = options.lists[activeListIndex];
        if (!list) return;
        const length = options.getItems(list.id).length;
        if (length === 0) return;
        selectedIndex.set(
          list.id,
          Math.max(0, Math.min(length - 1, (selectedIndex.get(list.id) ?? 0) + delta)),
        );
        keepSelectionVisible(list.id);
        requestRender();
      };

      const moveItem = (delta: number) => {
        const list = options.lists[activeListIndex];
        if (!list || !options.onMoveItem) return;
        const item = options.getItems(list.id)[selectedIndex.get(list.id) ?? 0];
        if (!item || !options.onMoveItem(list.id, item.id, delta)) return;
        const movedIndex = options.getItems(list.id).findIndex(
          (candidate) => candidate.id === item.id,
        );
        if (movedIndex >= 0) selectedIndex.set(list.id, movedIndex);
        keepSelectionVisible(list.id);
        requestRender();
      };

      const switchList = (delta: number) => {
        const count = options.lists.length;
        if (count < 2) return;
        activeListIndex = (activeListIndex + delta + count) % count;
        requestRender();
      };

      const formatKey = (key: string): string =>
        key.split("+").map((part, index) => {
          const token = part.toLowerCase();
          const aliases: Record<string, string> = {
            tab: "Tab",
            enter: "Enter",
            escape: "Esc",
            esc: "Esc",
            up: "↑",
            down: "↓",
            left: "←",
            right: "→",
            pageup: "PgUp",
            pagedown: "PgDn",
            ctrl: "Ctrl",
            control: "Ctrl",
            shift: "Shift",
            alt: "Alt",
            meta: "Meta",
          };
          return aliases[token] ?? (index > 0 && part.length === 1 ? part.toUpperCase() : part);
        }).join("+");
      const formatKeys = (keys: readonly string[]): string =>
        [...new Set(keys)].map(formatKey).join("/");
      const switchListKeys = [
        ...keybindingKeys("tui.input.tab"),
        ...keybindingKeys("app.thinking.cycle"),
      ];
      const selectKeys = [
        ...keybindingKeys("tui.select.up"),
        ...keybindingKeys("tui.select.down"),
        ...keybindingKeys("tui.select.pageUp"),
        ...keybindingKeys("tui.select.pageDown"),
      ];
      const helpText = [
        ...(options.lists.length > 1
          ? [`${formatKeys(switchListKeys)}: switch list`]
          : []),
        `${formatKeys(selectKeys)}: select`,
        ...(options.onMoveItem
          ? [`${formatKeys([...moveUpKeys, ...moveDownKeys, ...movePageUpKeys, ...movePageDownKeys])}: move`]
          : []),
        `${formatKeys(keybindingKeys("tui.select.confirm"))}: ${options.enterLabel ?? "select"}`,
        ...(options.actions ?? []).map(({ key, label }) =>
          `${formatKeys(typeof key === "string" ? [key] : key)}: ${label}`,
        ),
        ...(options.globalActions ?? []).map(({ key, label }) =>
          `${formatKeys(typeof key === "string" ? [key] : key)}: ${label}`,
        ),
        `${formatKeys(keybindingKeys("tui.select.cancel"))}: close`,
      ].join("  ");

      return {
        render(width: number): string[] {
          if (cachedLines && cachedWidth === width) return cachedLines;
          cachedWidth = width;

          const rows = tui.terminal.rows;
          const listCount = options.lists.length;
          const hasMultipleLists = listCount > 1;
          const innerWidth = Math.max(1, width - 2);
          const fixedRows = 4 + listCount - 1;
          const rowsPerList = hasMultipleLists ? 3 : 0;
          visibleRows = Math.max(
            1,
            Math.min(
              12,
              Math.floor((rows - fixedRows - listCount * rowsPerList) / listCount),
            ),
          );
          const title = theme.fg("accent", options.title);
          const paneWidth = hasMultipleLists ? Math.max(1, innerWidth - 2) : innerWidth;
          const lists = options.lists.map((list) => renderList(list.id, paneWidth));
          const border = (text: string) => theme.fg("borderMuted", text);
          const frameList = (lines: string[]): string[] => {
            if (!hasMultipleLists) return lines;
            const horizontal = border(`┌${"─".repeat(Math.max(0, innerWidth - 2))}┐`);
            const framed = lines.map((line) => {
              const truncated = truncateToWidth(line, paneWidth);
              const padding = Math.max(0, paneWidth - visibleWidth(truncated));
              return `${border("│")}${truncated}${" ".repeat(padding)}${border("│")}`;
            });
            return [horizontal, ...framed, border(`└${"─".repeat(Math.max(0, innerWidth - 2))}┘`)];
          };
          const body = lists.flatMap((list, index) => [
            ...frameList(list),
            ...(index < lists.length - 1 ? [""] : []),
          ]);
          const content = [
            truncateToWidth(title, innerWidth),
            truncateToWidth(theme.fg("dim", helpText), innerWidth),
            ...body,
          ];
          if (width < 3) {
            cachedLines = content;
            return cachedLines;
          }

          const horizontal = border(`┌${"─".repeat(width - 2)}┐`);
          const framedContent = content.map((line) => {
            const truncated = truncateToWidth(line, innerWidth);
            const padding = Math.max(0, innerWidth - visibleWidth(truncated));
            return `${border("│")}${truncated}${" ".repeat(padding)}${border("│")}`;
          });
          cachedLines = [
            horizontal,
            ...framedContent,
            border(`└${"─".repeat(width - 2)}┘`),
          ];
          return cachedLines;
        },
        handleInput(data: string): void {
          if (
            options.onMoveItem &&
            (matchesAnyKey(data, moveUpKeys) || matchesKey(data, "shift+k") || data === "K")
          ) {
            moveItem(-1);
          } else if (
            options.onMoveItem &&
            (matchesAnyKey(data, moveDownKeys) || matchesKey(data, "shift+j") || data === "J")
          ) {
            moveItem(1);
          } else if (options.onMoveItem && matchesAnyKey(data, movePageUpKeys)) {
            moveItem(-visibleRows);
          } else if (options.onMoveItem && matchesAnyKey(data, movePageDownKeys)) {
            moveItem(visibleRows);
          } else if (keybindings.matches(data, "tui.input.tab")) {
            switchList(1);
          } else if (keybindings.matches(data, "app.thinking.cycle")) {
            switchList(-1);
          } else if (keybindings.matches(data, "tui.select.up") || data === "k") {
            moveSelection(-1);
          } else if (keybindings.matches(data, "tui.select.down") || data === "j") {
            moveSelection(1);
          } else if (keybindings.matches(data, "tui.select.pageUp")) {
            moveSelection(-visibleRows);
          } else if (keybindings.matches(data, "tui.select.pageDown")) {
            moveSelection(visibleRows);
          } else if (keybindings.matches(data, "tui.select.confirm")) {
            const list = options.lists[activeListIndex];
            const item = list && options.getItems(list.id)[selectedIndex.get(list.id) ?? 0];
            if (list && item) done({ listId: list.id, itemId: item.id, action: "select" });
          } else {
            const globalAction = options.globalActions?.find((item) => {
              const keys = typeof item.key === "string" ? [item.key] : item.key;
              return keys.some((key) => matchesKey(data, key));
            });
            if (globalAction) {
              options.onGlobalAction?.(globalAction.action);
              requestRender();
              return;
            }

            const action = options.actions?.find((item) => {
              const keys = typeof item.key === "string" ? [item.key] : item.key;
              return keys.some((key) => matchesKey(data, key));
            });
            if (action) {
              const list = options.lists[activeListIndex];
              const item = list && options.getItems(list.id)[selectedIndex.get(list.id) ?? 0];
              if (list && item) {
                done({ listId: list.id, itemId: item.id, action: action.action });
              }
            } else if (keybindings.matches(data, "tui.select.cancel")) {
              done(undefined);
            }
          }
        },
        capturesViewportInput: true,
        invalidate,
        dispose() {
          unregisterRefresh?.();
        },
      };
    },
    { blocked: { kind: "question", message: options.blockedMessage ?? options.title } },
  );
}

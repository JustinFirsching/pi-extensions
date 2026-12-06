import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type PromptEditResult =
  | { status: "cancelled" }
  | { status: "empty" }
  | { status: "edited"; text: string };

const PREVIEW_LENGTH = {
  picker: 64,
  widget: 72,
} as const;

type PreviewTarget = keyof typeof PREVIEW_LENGTH;

function preview(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 1)}…`
    : normalized;
}

export function promptPreviewList<T>(
  prompts: readonly T[],
  getText: (prompt: T) => string,
  getLabel: (prompt: T, index: number, preview: string) => string,
  target: PreviewTarget = "picker",
): string[] {
  const maxLength = PREVIEW_LENGTH[target];
  return prompts.map((prompt, index) =>
    getLabel(prompt, index, preview(getText(prompt), maxLength)),
  );
}

async function editPrompt(
  ctx: ExtensionContext,
  title: string,
  initialText: string,
): Promise<PromptEditResult> {
  const text = await ctx.ui.editor(title, initialText);
  if (text === undefined) return { status: "cancelled" };
  if (!text.trim()) return { status: "empty" };
  return { status: "edited", text };
}

export async function editPromptInList<T, K>(
  ctx: ExtensionContext,
  options: {
    title: string;
    items: readonly T[];
    selected: T;
    getKey: (item: T) => K;
    getText: (item: T) => string;
    onEdit: (item: T, text: string) => void;
    onDelete?: (item: T) => void;
  },
): Promise<void> {
  const key = options.getKey(options.selected);
  const current = options.items.find((item) => options.getKey(item) === key);
  if (!current) {
    ctx.ui.notify("That prompt is no longer available.", "warning");
    return;
  }

  const edit = await editPrompt(ctx, options.title, options.getText(current));
  if (edit.status === "cancelled") return;
  if (edit.status === "empty") {
    if (!options.onDelete) {
      ctx.ui.notify("A prompt cannot be empty; the original was kept.", "warning");
      return;
    }

    const latest = options.items.find((item) => options.getKey(item) === key);
    if (!latest) {
      ctx.ui.notify("That prompt is no longer available.", "warning");
      return;
    }
    options.onDelete(latest);
    ctx.ui.notify("Prompt removed.", "info");
    return;
  }

  const latest = options.items.find((item) => options.getKey(item) === key);
  if (!latest) {
    ctx.ui.notify("That prompt is no longer available.", "warning");
    return;
  }

  options.onEdit(latest, edit.text);
  ctx.ui.notify("Prompt updated in place.", "info");
}

export async function pickPrompt<T>(
  ctx: ExtensionContext,
  title: string,
  prompts: readonly T[],
  getText: (prompt: T) => string,
  getLabel: (prompt: T, index: number, preview: string) => string,
): Promise<T | undefined> {
  if (prompts.length === 0) return undefined;
  if (prompts.length === 1) return prompts[0];

  const labels = promptPreviewList(prompts, getText, getLabel);
  const choice = await ctx.ui.select(title, labels);
  const index = labels.indexOf(choice ?? "");
  return index < 0 ? undefined : prompts[index];
}

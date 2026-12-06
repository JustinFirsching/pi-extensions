import type {
  CustomEntry,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

export type SessionBranchReplayHandler<TEntry extends CustomEntry = CustomEntry> = {
  reset: () => void;
  apply: (entry: TEntry) => void;
  afterReplay?: (ctx: ExtensionContext) => void;
};

type RegisteredHandler = {
  reset: () => void;
  apply: (entry: CustomEntry) => void;
  afterReplay?: (ctx: ExtensionContext) => void;
};

type ReplayRegistry = {
  handlers: Set<RegisteredHandler>;
  bound: boolean;
};

// Pi loads extensions with isolated module caches; globalThis is the shared registry boundary.
const registryHost = globalThis as typeof globalThis & {
  __dotfilesSessionBranchReplay?: ReplayRegistry;
};
const registry = (registryHost.__dotfilesSessionBranchReplay ??= {
  handlers: new Set(),
  bound: false,
});

function bindReplay(pi: ExtensionAPI): void {
  if (registry.bound) return;
  registry.bound = true;

  function replay(ctx: ExtensionContext): void {
    const activeHandlers = [...registry.handlers];
    for (const handler of activeHandlers) handler.reset();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom") continue;
      for (const handler of activeHandlers) handler.apply(entry);
    }
    for (const handler of activeHandlers) handler.afterReplay?.(ctx);
  }

  pi.on("session_start", (_event, ctx) => replay(ctx));
  pi.on("session_tree", (_event, ctx) => replay(ctx));
  pi.on("session_shutdown", () => {
    registry.handlers.clear();
    registry.bound = false;
  });
}

export function registerSessionBranchReplay<TEntry extends CustomEntry>(
  pi: ExtensionAPI,
  handler: SessionBranchReplayHandler<TEntry>,
): () => void {
  const registered: RegisteredHandler = {
    reset: handler.reset,
    apply: (entry) => handler.apply(entry as TEntry),
    afterReplay: handler.afterReplay,
  };
  registry.handlers.add(registered);
  bindReplay(pi);
  return () => registry.handlers.delete(registered);
}

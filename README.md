# Pi Extensions

A small monorepo for independently installable Pi extensions and their shared runtime helpers.

## Packages

- `@justinfirsching/pi-stash` — stash, restore, delete, and reorder prompt drafts.
- `@justinfirsching/pi-queue-manager` — manage follow-up and steering prompts.
- `@justinfirsching/pi-extension-shared` — shared browser, prompt UI, and session replay helpers; this is a dependency, not an extension to install directly.

Each package has its own `package.json` and Pi entry point. The root manifest also exposes both extensions when installing this repository as a single Git package.

## Install an individual extension

After publishing the package and its shared dependency:

```bash
pi install npm:@justinfirsching/pi-stash
pi install npm:@justinfirsching/pi-queue-manager
```

The packages are versioned independently. Publish/update `pi-extension-shared` before publishing extension releases that require a newer shared version.

## Install from this Git repository

Install the root package to load both extensions:

```bash
pi install git:github.com/JustinFirsching/pi-extensions
```

To load only stash from the Git package, use a package filter in `~/.pi/agent/settings.json`:

```json
{
  "packages": [
    {
      "source": "git:github.com/JustinFirsching/pi-extensions",
      "extensions": ["packages/pi-stash/src/index.ts"]
    }
  ]
}
```

Use `packages/pi-queue-manager/src/index.ts` to select only queue-manager. Pi fetches the repository either way; the filter controls which extension entry points it loads.

## Default shortcuts

Stash:

- `Ctrl+S`: stash the current draft, or restore the newest stashed draft when the editor is empty.
- `Ctrl+Shift+S`: open the stash manager.
- `x`: delete the highlighted stashed draft.

Queue manager:

- `Ctrl+Shift+Q`: open the queue manager.
- `x`: delete, `s`: send now, and `u`: undo.

The list browser also uses Pi's built-in navigation/confirm/cancel keybindings. For example, `tui.select.cancel` can include both `escape` and `ctrl+c` in `keybindings.json`.

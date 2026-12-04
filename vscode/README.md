# SugarCube LSP

VS Code client for the SugarCube 2 Twee definedness analyzer.

## Features

- Reports variables required by `<<include>>` that are not definitely defined.
- Reports links to unknown passages.
- Reads widget `effect` declarations from T3LT config files:
  `**/*.twee-config.{json,yaml,yml}`.

## Settings

- `sugarcubeLsp.enable`: enable or disable the language server.
- `sugarcubeLsp.trace.server`: LSP trace level (`off`, `messages`, `verbose`).

## Development

From the repository root:

```sh
npm install
npm run build:vscode
```

Then launch the extension from the `vscode/` folder.

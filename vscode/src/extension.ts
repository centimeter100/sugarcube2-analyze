import { existsSync } from "node:fs";
import * as vscode from "vscode";
import {
  LanguageClient,
  SettingMonitor,
  TransportKind,
  type LanguageClientOptions,
  type ServerOptions,
} from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const serverModule = context.asAbsolutePath("dist/server.js");

  if (!existsSync(serverModule)) {
    void vscode.window.showErrorMessage(
      "SugarCube LSP server bundle is missing. Run `npm run build:vscode`.",
    );
    return;
  }

  const serverOptions: ServerOptions = {
    run: {
      module: serverModule,
      transport: TransportKind.ipc,
    },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: {
        execArgv: ["--nolazy", "--inspect=6009"],
      },
    },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", pattern: "**/*.{twee,tw}" }],
    synchronize: {
      configurationSection: "sugarcubeLsp",
    },
    outputChannelName: "SugarCube LSP",
  };

  client = new LanguageClient(
    "sugarcubeLsp",
    "SugarCube LSP",
    serverOptions,
    clientOptions,
  );

  context.subscriptions.push(client);

  // Starts and stops the client as `sugarcubeLsp.enable` changes.
  const monitor = new SettingMonitor(client, "sugarcubeLsp.enable");
  context.subscriptions.push(monitor.start());
}

export function deactivate(): Promise<void> | undefined {
  return client?.stop();
}

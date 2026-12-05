import { fileURLToPath } from "node:url";
import {
  DidChangeWatchedFilesNotification,
  TextDocumentSyncKind,
  TextDocuments,
  type Connection,
  type Diagnostic as LspDiagnostic,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { WorkspaceIndex } from "./workspace.js";

/**
 * Wires the workspace index into an LSP connection.
 *
 * Kept separate from the process entry point so an integration test can pass
 * an in-memory connection without spawning a child process.
 */
export function createServer(connection: Connection): void {
  const documents = new TextDocuments(TextDocument);
  const index = new WorkspaceIndex();
  const published = new Set<string>();
  let workspaceRoots: string[] = [];

  const publishAllDiagnostics = async (): Promise<void> => {
    const next = new Map<string, LspDiagnostic[]>();

    for (const [uri, diagnostics] of index.getAllDiagnostics()) {
      next.set(uri, diagnostics);
    }
    for (const [uri, diagnostics] of index.getConfigDiagnostics()) {
      next.set(uri, diagnostics);
    }

    for (const [uri, diagnostics] of next) {
      await connection.sendDiagnostics({ uri, diagnostics });
      published.add(uri);
    }

    for (const uri of [...published]) {
      if (next.has(uri)) continue;
      await connection.sendDiagnostics({ uri, diagnostics: [] });
      published.delete(uri);
    }
  };

  connection.onInitialize(async (params) => {
    workspaceRoots = workspaceFolderUris(params).flatMap((uri) => {
      try {
        return [fileURLToPath(uri)];
      } catch {
        return [];
      }
    });

    await index.setWorkspaceFolders(workspaceRoots);

    return {
      capabilities: {
        textDocumentSync: {
          openClose: true,
          change: TextDocumentSyncKind.Incremental,
          save: { includeText: false },
        },
        workspace: {
          workspaceFolders: {
            supported: true,
            changeNotifications: true,
          },
        },
        definitionProvider: true,
      },
      serverInfo: {
        name: "sugarcube-lsp",
        version: "0.0.0",
      },
    };
  });

  connection.onInitialized(async () => {
    try {
      connection.workspace.onDidChangeWorkspaceFolders(async (event) => {
        const roots = new Set(workspaceRoots);

        for (const folder of event.removed) {
          try {
            roots.delete(fileURLToPath(folder.uri));
          } catch {
            // Ignore non-file workspace folders.
          }
        }

        for (const folder of event.added) {
          try {
            roots.add(fileURLToPath(folder.uri));
          } catch {
            // Ignore non-file workspace folders.
          }
        }

        workspaceRoots = [...roots];
        await index.setWorkspaceFolders(workspaceRoots);
        await publishAllDiagnostics();
      });
    } catch {
      // The client may not support workspace folder change notifications.
    }

    try {
      await connection.client.register(DidChangeWatchedFilesNotification.type, {
        watchers: [
          { globPattern: "**/*.{twee,tw}" },
          { globPattern: "**/*.twee-config.{json,yaml,yml}" },
        ],
      });
    } catch {
      // Dynamic registration is optional; a client may not support it.
    }
  });

  documents.onDidOpen(async (event) => {
    index.updateDocument(
      event.document.uri,
      event.document.getText(),
      event.document.version,
    );
    await publishAllDiagnostics();
  });

  documents.onDidChangeContent(async (event) => {
    index.updateDocument(
      event.document.uri,
      event.document.getText(),
      event.document.version,
    );
    await publishAllDiagnostics();
  });

  documents.onDidClose(async (event) => {
    await index.closeDocument(event.document.uri);
    await publishAllDiagnostics();
  });

  connection.onDidChangeWatchedFiles(async (params) => {
    await index.handleWatchedFiles(params.changes);
    await publishAllDiagnostics();
  });

  connection.onDidChangeConfiguration(async () => {
    await publishAllDiagnostics();
  });

  connection.onDefinition((params) => {
    const document = documents.get(params.textDocument.uri);
    if (document === undefined) return null;

    const reference = index.getReferenceAt(
      params.textDocument.uri,
      document.offsetAt(params.position),
    );
    if (reference === null) return null;

    const definition = index.findPassageDefinition(reference.target);
    if (definition === null) return null;

    return [
      {
        // Keep the full target expression, including quotes, so VSCode
        // underlines the whole passage title instead of a single word.
        originSelectionRange: {
          start: document.positionAt(reference.span.start),
          end: document.positionAt(reference.span.end),
        },
        targetUri: definition.uri,
        targetRange: definition.range,
        targetSelectionRange: definition.range,
      },
    ];
  });

  documents.listen(connection);
}

function workspaceFolderUris(params: {
  workspaceFolders?: readonly { uri: string }[] | null;
  rootUri?: string | null;
}): string[] {
  if (params.workspaceFolders != null) {
    return params.workspaceFolders.map((folder) => folder.uri);
  }
  return params.rootUri == null ? [] : [params.rootUri];
}

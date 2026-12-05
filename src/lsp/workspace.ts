import { readFile as readFileFromDisk, readdir } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DiagnosticSeverity,
  type Diagnostic as LspDiagnostic,
  type Location,
  type Range,
} from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import { analyzePassage, type GlobalEnv } from "../analyze/dataflow.js";
import type { LoweredPassage } from "../lower/ir.js";
import { parseAndLower, type ParseAndLowerResult } from "../pipeline.js";
import { findPassageReference, type PassageReference } from "./references.js";
import {
  isT3ltConfigFile,
  isTweeFile,
  mergeT3ltConfigs,
  parseT3ltConfig,
  type ConfigDiagnostic,
  type T3ltConfigResult,
} from "./config.js";
import {
  DIAGNOSTIC_SOURCE,
  dataflowErrorToLspDiagnostic,
  toLspDiagnostic,
  toLspRange,
} from "./diagnostics.js";

/** Mirrors LSP `FileChangeType` without importing the protocol into tests. */
export interface FileChange {
  uri: string;
  type: number;
}

const FILE_CHANGE_DELETED = 3;

export interface WorkspaceIndexOptions {
  /** Override file reads for tests or non-standard hosts. */
  readFile?: (path: string) => Promise<string>;
  /**
   * Receives passage-loading logs. Defaults to stderr so that the stdio
   * transport's protocol channel on stdout is never corrupted.
   */
  log?: (message: string) => void;
}

interface WorkspaceDocument {
  uri: string;
  text: string;
  version: number;
  open: boolean;
  result?: ParseAndLowerResult;
}

interface PassageDefinition {
  uri: string;
  passage: LoweredPassage;
  line: number;
  character: number;
  offset: number;
  /** Range covering the passage name in the header. */
  range: Range;
}

const ANALYSIS_MARKER_RE = /^t3lt\.twee-config\.(?:json|yaml|yml)$/;

/**
 * Indexes Twee files and T3LT configs for the whole workspace.
 *
 * The index owns all workspace state needed by the LSP server:
 * - the text of open documents,
 * - the text of closed files read from disk,
 * - parsed / lowered results,
 * - merged widget configs,
 * - the `GlobalEnv` passed to the data-flow analysis.
 *
 * It deliberately knows nothing about LSP connections; the server only calls
 * into it and publishes the diagnostics it returns.
 */
export class WorkspaceIndex {
  private roots: string[] = [];
  private analysisRoots: string[] = [];
  private readonly documents = new Map<string, WorkspaceDocument>();
  private readonly configs = new Map<string, T3ltConfigResult>();
  private readonly configSources = new Map<string, string>();
  private readonly diagnostics = new Map<string, LspDiagnostic[]>();
  private readonly configDiagnostics = new Map<string, LspDiagnostic[]>();
  /** First definition of each passage, used by go-to-definition. */
  private readonly passageDefinitions = new Map<string, PassageDefinition>();
  private readonly readFile: (path: string) => Promise<string>;
  private readonly log: (message: string) => void;
  private global: GlobalEnv = { passages: {}, widgets: {} };

  constructor(options: WorkspaceIndexOptions = {}) {
    this.readFile = options.readFile ?? ((path) => readFileFromDisk(path, "utf8"));
    this.log = options.log ?? ((message) => console.error(message));
  }

  get rootsCount(): number {
    return this.roots.length;
  }

  /** Replaces the workspace roots and reloads every file from disk. */
  async setWorkspaceFolders(roots: string[]): Promise<void> {
    this.roots = [...new Set(roots)];
    await this.reloadAll();
  }

  /** Reads all workspace files and rebuilds the index. */
  async reloadAll(): Promise<void> {
    const files = await this.scanRoots();
    this.analysisRoots = analysisRootsFrom(files, this.roots);

    const openDocuments = new Map(
      [...this.documents].filter(
        ([, document]) => document.open && this.isAnalyzableUri(document.uri),
      ),
    );

    this.documents.clear();
    for (const [uri, document] of openDocuments) {
      this.documents.set(uri, document);
    }

    this.configs.clear();
    this.configSources.clear();

    for (const file of files) {
      if (isT3ltConfigFile(file)) {
        await this.reloadConfig(file);
        continue;
      }

      if (!isTweeFile(file)) continue;
      if (!this.isUnderAnalysisRoot(file)) continue;

      const uri = pathToFileURL(file).href;
      if (this.documents.has(uri)) continue;

      try {
        this.documents.set(uri, {
          uri,
          text: await this.readFile(file),
          version: 0,
          open: false,
        });
      } catch {
        // An unreadable file simply does not participate in the analysis.
      }
    }

    this.rebuild();
  }

  /** Updates an open document and reanalyzes the workspace. */
  updateDocument(uri: string, text: string, version = 0): void {
    if (!this.isAnalyzableUri(uri)) {
      this.documents.delete(uri);
      this.rebuild();
      return;
    }

    this.documents.set(uri, { uri, text, version, open: true });
    this.rebuild();
  }

  /** Handles a closed document, reloading its saved contents from disk. */
  async closeDocument(uri: string): Promise<void> {
    const document = this.documents.get(uri);
    if (document === undefined) return;

    try {
      const path = fileURLToPath(uri);
      if (!this.isUnderAnalysisRoot(path)) {
        this.documents.delete(uri);
        this.rebuild();
        return;
      }

      this.documents.set(uri, {
        uri,
        text: await this.readFile(path),
        version: document.version,
        open: false,
      });
    } catch {
      this.documents.delete(uri);
    }

    this.rebuild();
  }

  /** Applies LSP file watch events and rebuilds the index. */
  async handleWatchedFiles(changes: FileChange[]): Promise<void> {
    let configChanged = false;

    for (const change of changes) {
      let path: string;
      try {
        path = fileURLToPath(change.uri);
      } catch {
        continue;
      }

      const uri = pathToFileURL(path).href;

      if (isT3ltConfigFile(path)) {
        // A marker config can change which directory is analyzed, so rescan.
        configChanged = true;
        continue;
      }

      if (!isTweeFile(path)) continue;

      const document = this.documents.get(change.uri) ?? this.documents.get(uri);
      if (document?.open === true) continue;

      if (change.type === FILE_CHANGE_DELETED) {
        this.documents.delete(change.uri);
        this.documents.delete(uri);
        continue;
      }

      if (!this.isUnderAnalysisRoot(path)) {
        this.documents.delete(change.uri);
        this.documents.delete(uri);
        continue;
      }

      try {
        this.documents.set(uri, {
          uri,
          text: await this.readFile(path),
          version: 0,
          open: false,
        });
      } catch {
        this.documents.delete(change.uri);
        this.documents.delete(uri);
      }
    }

    if (configChanged) {
      await this.reloadAll();
      return;
    }

    this.rebuild();
  }

  getGlobalEnv(): GlobalEnv {
    return this.global;
  }

  getDiagnostics(uri: string): LspDiagnostic[] {
    return this.diagnostics.get(uri) ?? [];
  }

  getAllDiagnostics(): ReadonlyMap<string, LspDiagnostic[]> {
    return this.diagnostics;
  }

  getConfigDiagnostics(): ReadonlyMap<string, LspDiagnostic[]> {
    return this.configDiagnostics;
  }

  /** Returns the static passage reference at `offset`, if any. */
  getReferenceAt(uri: string, offset: number): PassageReference | null {
    const file = this.documents.get(uri)?.result?.file;
    if (file === undefined) return null;

    return findPassageReference(file, offset);
  }

  /** Returns the first definition of `name`, matching the duplicate policy. */
  findPassageDefinition(name: string): Location | null {
    const definition = this.passageDefinitions.get(name);
    if (definition === undefined) return null;

    return { uri: definition.uri, range: definition.range };
  }

  private isUnderAnalysisRoot(path: string): boolean {
    return this.analysisRoots.some((root) => {
      const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
      return path === root || path.startsWith(prefix);
    });
  }

  private isAnalyzableUri(uri: string): boolean {
    let path: string;
    try {
      path = fileURLToPath(uri);
    } catch {
      return false;
    }

    return isTweeFile(path) && this.isUnderAnalysisRoot(path);
  }

  private async reloadConfig(path: string): Promise<void> {
    const uri = pathToFileURL(path).href;

    try {
      const source = await this.readFile(path);
      this.configSources.set(uri, source);
      this.configs.set(path, parseT3ltConfig(source, path));
    } catch {
      this.configs.delete(path);
      this.configSources.delete(uri);
    }
  }

  private async scanRoots(): Promise<string[]> {
    const files: string[] = [];

    for (const root of this.roots) {
      try {
        await walk(root, files);
      } catch {
        // Ignore missing / unreadable workspace folders.
      }
    }

    return files;
  }

  private rebuild(): void {
    const documents = [...this.documents.values()].sort((left, right) =>
      left.uri.localeCompare(right.uri),
    );

    const passages: Record<string, LoweredPassage> = {};
    const definitions = new Map<string, PassageDefinition[]>();
    const duplicates = new Map<string, PassageDefinition[]>();
    const textDocuments = new Map<string, TextDocument>();

    this.passageDefinitions.clear();

    for (const document of documents) {
      document.result = parseAndLower(document.text);

      const textDocument = TextDocument.create(
        document.uri,
        "twee",
        document.version,
        document.text,
      );
      textDocuments.set(document.uri, textDocument);

      for (const passage of document.result.file.passages) {
        const position = textDocument.positionAt(passage.start);
        const nameStart = passageNameStart(document.text, passage.start, passage.name);
        const definition: PassageDefinition = {
          uri: document.uri,
          passage,
          line: position.line,
          character: position.character,
          offset: passage.start,
          range: {
            start: textDocument.positionAt(nameStart),
            end: textDocument.positionAt(nameStart + passage.name.length),
          },
        };

        this.log(
          `[sugarcube-lsp] loaded passage "${passage.name}" at ${formatDefinition(definition)}`,
        );

        const existing = definitions.get(passage.name);
        if (existing === undefined) {
          definitions.set(passage.name, [definition]);
          this.passageDefinitions.set(passage.name, definition);
          passages[passage.name] = passage;
          continue;
        }

        existing.push(definition);

        const list = duplicates.get(document.uri) ?? [];
        list.push(definition);
        duplicates.set(document.uri, list);
      }
    }

    const mergedConfig = mergeT3ltConfigs([...this.configs.values()]);
    this.global = { passages, widgets: mergedConfig.widgets };

    this.diagnostics.clear();

    for (const document of documents) {
      const result = document.result;
      if (result === undefined) continue;

      const textDocument = textDocuments.get(document.uri);
      if (textDocument === undefined) continue;

      const diagnostics: LspDiagnostic[] = result.diagnostics.map((diagnostic) =>
        toLspDiagnostic(textDocument, diagnostic),
      );

      for (const passage of result.file.passages) {
        analyzePassage(passage, this.global, (error) => {
          diagnostics.push(dataflowErrorToLspDiagnostic(textDocument, error));
        });
      }

      for (const definition of duplicates.get(document.uri) ?? []) {
        const all = definitions.get(definition.passage.name) ?? [];
        const others = all.filter((candidate) => candidate !== definition);
        const first = all[0];
        if (first === undefined) continue;

        diagnostics.push({
          severity: DiagnosticSeverity.Warning,
          code: "duplicate-passage",
          source: DIAGNOSTIC_SOURCE,
          message: `passage "${definition.passage.name}" is defined more than once; other definitions: ${others.map(formatDefinition).join(", ")}; using the definition from ${formatDefinition(first)}`,
          range: toLspRange(
            textDocument,
            definition.passage.start,
            definition.passage.start + 1,
          ),
        });
      }

      this.diagnostics.set(document.uri, diagnostics);
    }

    this.rebuildConfigDiagnostics(mergedConfig.diagnostics);
  }

  private rebuildConfigDiagnostics(diagnostics: ConfigDiagnostic[]): void {
    this.configDiagnostics.clear();

    for (const diagnostic of diagnostics) {
      if (diagnostic.filename === undefined) continue;

      const uri = pathToFileURL(diagnostic.filename).href;
      const source = this.configSources.get(uri);
      if (source === undefined) continue;

      const textDocument = TextDocument.create(uri, "yaml", 0, source);
      const list = this.configDiagnostics.get(uri) ?? [];
      list.push(toLspDiagnostic(textDocument, diagnostic));
      this.configDiagnostics.set(uri, list);
    }
  }
}

function analysisRootsFrom(files: string[], fallbackRoots: string[]): string[] {
  const roots = new Set<string>();

  for (const file of files) {
    if (ANALYSIS_MARKER_RE.test(basename(file))) {
      roots.add(dirname(file));
    }
  }

  return roots.size > 0 ? [...roots] : [...fallbackRoots];
}

function formatDefinition(definition: PassageDefinition): string {
  return `${definition.uri}:${definition.line + 1}:${definition.character + 1} (offset ${definition.offset})`;
}

/** Locates the passage name inside its `:: Name` header line. */
function passageNameStart(source: string, passageStart: number, name: string): number {
  const lineEnd = source.indexOf("\n", passageStart);
  const headerEnd = lineEnd === -1 ? source.length : lineEnd;
  const offset = source.indexOf(name, passageStart + 2);

  if (offset === -1 || offset + name.length > headerEnd) return passageStart + 2;
  return offset;
}

async function walk(directory: string, files: string[]): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;

    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(path, files);
    } else if (entry.isFile() && (isTweeFile(path) || isT3ltConfigFile(path))) {
      files.push(path);
    }
  }
}

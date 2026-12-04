import type { CommentNode, Span } from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";

// ---------------------------------------------------------------------------
// Variables and conditions
// ---------------------------------------------------------------------------

export type TwineVar = string;

/** A variable referenced by the data-flow analysis. */
export interface VarRef extends Span {
  /** Canonical name including its sigil, e.g. `$foo` or `_foo`. */
  name: TwineVar;
}

/**
 * A variable occurrence that can later be checked for definedness.
 *
 * `read` dereferences the value (a missing variable is an error), while
 * `probe` only tests whether the variable is defined (`$x == null`,
 * `typeof $x`, `def $x`, ...).
 *
 * Not produced by the current lowering pass yet; see plan.md §6.
 */
export interface VarUse extends Span {
  name: TwineVar;
  mode: "read" | "probe";
}

/**
 * A condition refined down to definedness facts.
 *
 * - `defined` / `undefined`: the variable is a probe, not a read.
 * - `truthy` / `falsy`: truthiness tests; true implies `defined` for
 *   `truthy`, false implies `defined` for `falsy`, but not the converse.
 * - `and`: both operands must hold.
 * - `unknown`: atomically unknown; the analysis applies no facts.
 *
 * `a || b` lowers to `unknown` because either operand may make the whole
 * expression true. Negation is eliminated during lowering, so there is no
 * `not` node.
 */
export type Cond =
  | { kind: "defined"; var: VarRef }
  | { kind: "undefined"; var: VarRef }
  | { kind: "truthy"; var: VarRef }
  | { kind: "falsy"; var: VarRef }
  | { kind: "and"; left: Cond; right: Cond }
  | { kind: "unknown" };

// ---------------------------------------------------------------------------
// Core data-flow nodes
// ---------------------------------------------------------------------------

/**
 * A lowered statement that affects the must-definedness analysis.
 *
 * Lowering drops everything that cannot change which `$` / `_` variables are
 * definitely assigned: text, comments, `script`, `run`, `for`, `switch`, etc.
 * Unknown widget calls are preserved as black-box `macro` nodes.
 */
export type CoreNode = DefNode | KillNode | BranchNode | UsageNode | MacroCallNode;

/** Variables that become definitely assigned, e.g. from `<<set>>`. */
export interface DefNode extends Span {
  kind: "def";
  vars: VarRef[];
}

/** Variables that become undefined, e.g. from `<<unset>>`. */
export interface KillNode extends Span {
  kind: "kill";
  vars: VarRef[];
}

/** A lowered markup-link setter statement: assignment / update / null assignment. */
export type SetterNode = DefNode | KillNode;

/** One `if` / `elseif` arm: its condition and body. */
export type BranchArm = [cond: Cond, body: CoreNode[]];

/** A lowered `if` / `elseif` / `else` chain, flattened into arms. */
export interface BranchNode extends Span {
  kind: "branch";
  arms: BranchArm[];
  /** Body of the `else` arm, if present. */
  else?: CoreNode[];
}

/**
 * A transfer into another passage.
 *
 * `include` runs immediately: its target's `effect` is applied at the current
 * point. `link` is deferred until the player clicks: its body / setter are
 * analyzed against a snapshot of the environment taken when the link is bound,
 * and the target's `effect` is never applied.
 */
export type UsageNode = IncludeNode | LinkNode;

/** `<<include>>`: enters the target passage immediately. */
export interface IncludeNode extends Span {
  kind: "include";
  /** Static internal passage name; `null` for dynamic, external or missing targets. */
  target: string | null;
}

/** A deferred click handler, e.g. `<<link>>...<</link>>` or a markup link. */
export interface LinkNode extends Span {
  kind: "link";
  /** Static internal passage name; `null` for dynamic, external or missing targets. */
  target: string | null;
  /**
   * Present for container links such as `<<link>>...<</link>>`, even when the
   * body is empty (`[]`). Absent for standalone markup links.
   */
  body?: CoreNode[];
  /**
   * Setter from markup link syntax, e.g. `[[text][passage][setter]]`.
   *
   * Present whenever the source has a setter, even when no assignment could be
   * lowered (`[]`). For `<<link>>` link markup, SugarCube ignores the setter at
   * runtime, but it is preserved so analyze can report it.
   */
  setter?: SetterNode[];
}

/**
 * A call to a macro whose data-flow behavior is not modeled yet.
 *
 * Unknown macros are treated as SugarCube widgets and kept as black boxes so a
 * later pass can apply widget configuration without re-parsing the AST.
 */
export interface MacroCallNode extends Span {
  kind: "macro";
  name: string;
  /** Raw argument text, kept for future widget argument analysis. */
  rawArgs: string;
}

// ---------------------------------------------------------------------------
// Passage configuration
// ---------------------------------------------------------------------------

/**
 * Parsed `/% { ... } %/` passage config.
 *
 * `require` lists variables that must be defined before entering the passage.
 * `effect` lists variables the passage definitely defines; it is only applied
 * when the passage is entered through `<<include>>`, never through a link.
 *
 * Variable names are canonical, including the `$` sigil (e.g. `$foo`).
 */
export interface PassageConfig {
  require: TwineVar[];
  effect: TwineVar[];
  comment: CommentNode;
  errors: Diagnostic[];
}

export interface WidgetConfig {
  effect: TwineVar[];
}

// ---------------------------------------------------------------------------
// Lowered program
// ---------------------------------------------------------------------------

export interface LoweredPassage extends Span {
  name: string;
  tags: string[];
  /** Absent when the passage has no leading `/% %/` config comment. */
  config?: PassageConfig;
  body: CoreNode[];
}

export interface LoweredFile extends Span {
  passages: LoweredPassage[];
}

export interface LowerResult {
  file: LoweredFile;
  diagnostics: Diagnostic[];
}

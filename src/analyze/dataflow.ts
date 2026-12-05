import { negateCond, type Cond, type CoreNode, type LinkUsageNode, type LoweredPassage, type Span, type UsageNode, type VarRef } from "../index.js";
import type { MacroCallNode, PassageConfig, TwineVar, VarUse, WidgetConfig } from "../lower/ir.js";
import type { DataflowError } from "./error.js";

// I WROTE THIS

export class AssociatedKey {
    counter: number = 0;

    next(): number {
        return this.counter++;
    }
}

/**
 * ProgramPoint 表示程序在某个点时的状态.
 * key 表示程序点关联的 link id, id 为 0 表示没有关联.
 * 文中的每个 link 在分析时遇到会分配一个新的 id, 并将当前环境克隆并绑定到这个 id 上.
 */
export class ProgramPoint {
    defined: Set<TwineVar>;
    key: number;
    usage?: UsageNode;

    constructor(key: number, defined: Set<string>) {
        this.key = key;
        this.defined = new Set(defined);
    }

    define(vs: VarRef[]): void {
        vs.forEach(v => {
            this.defined.add(v.name);
        });
    }

    defineVars(vs: TwineVar[]): void {
        vs.forEach(v => {
            this.defined.add(v);
        })
    }

    kill(vs: VarRef[]): void {
        vs.forEach(v => {
            this.defined.delete(v.name);
        });
    }

    has(v: string): boolean {
        return this.defined.has(v);
    }

    clone(): ProgramPoint {
        const pp = new ProgramPoint(this.key, this.defined);
        pp.usage = this.usage;
        return pp;
    }
}

/**
 * ProgramPointSet 是一组 ProgramPoint, 特别的, 第一个 ProgramPoint 一定是 key == 0 的程序点.
 * key 为 0 的程序点不和任何 link 关联.
 *
 * TODO: 将 pps 分离为 mainPP 和 remainPPs 来显式表达这个性质
 */
export class ProgramPointSet {
    // 第 0 个 ProgramPoint 一定是 key 0
    main: ProgramPoint;
    pps: ProgramPoint[];

    constructor(main: ProgramPoint, pps: ProgramPoint[]) {
        if (main.key != 0) {
            throw new Error("main program point must have key 0");
        }

        this.main = main.clone();
        this.pps = pps.map(i => i.clone());
    }

    define(vs: VarRef[]): void {
        this.main.define(vs);
        this.pps.forEach(pp => pp.define(vs));
    }

    defineVars(vs: TwineVar[]): void {
        this.main.defineVars(vs);
        this.pps.forEach(pp => pp.defineVars(vs));
    }

    kill(vs: VarRef[]): void {
        this.main.kill(vs);
        this.pps.forEach(pp => pp.kill(vs));
    }

    intersection(other: ProgramPointSet): ProgramPointSet {
        // 合并 main
        // 由于 key 是分支唯一的, 所以只要分析实现正确, 那么就不可能合并两个 ProgramPointSet which 有相同的非 0 key 的 ProgramPoint
        // 所以对于 pps 我们直接连接在一起

        let main = intersectSets(this.main.defined, other.main.defined);
        let pps = this.pps.concat(other.pps);

        return new ProgramPointSet(new ProgramPoint(0, main), pps);
    }

    fork(key: number, usage: UsageNode): ProgramPoint {
        const pp = new ProgramPoint(key, this.main.defined);
        pp.usage = usage;

        this.pps.push(pp);

        return pp;
    }
}

type ErrorCallback = (s: DataflowError) => void;

function intersectSets<T>(left: Set<T>, right: Set<T>): Set<T> {
    const result = new Set<T>();
    for (const value of left) {
        if (right.has(value)) result.add(value);
    }
    return result;
}

export interface GlobalEnv {
    passages: Record<string, LoweredPassage>;
    widgets: Record<string, WidgetConfig>;
}

// export type GlobalEnv = Record<string, LoweredPassage>;

export function analyzePassage(
    passage: LoweredPassage,
    global: GlobalEnv,
    errorCallback: ErrorCallback
): ProgramPointSet {
    const keyGen = new AssociatedKey();
    const main = new ProgramPoint(keyGen.next(), new Set());

    const config = passage.config;
    if (config != null) {
        main.defineVars(config.require);
    }

    let pps = new ProgramPointSet(main, []);
    pps = analyzeBody(pps, passage.body, global, keyGen, errorCallback);

    // 检查 link
    for (const pp of pps.pps) {
        // 不是 key 0 pp, 所以必定有 UsageNode
        const usage = pp.usage!;
        const fakeMain = new ProgramPoint(0, pp.defined);

        checkVariableAvalibility(fakeMain, usage, global, keyGen, errorCallback);
    }

    // TODO: 这里检查 passage 的最终状态是否满足 config 的 effect 要求

    return pps;
}

// 虽然很想把 error report 做成 monad 但是还是算了
export function analyzeBody(
    init: ProgramPointSet,
    body: CoreNode[],
    global: GlobalEnv,
    keyGen: AssociatedKey,
    errorCallback: ErrorCallback,
): ProgramPointSet {
    let pps: ProgramPointSet = new ProgramPointSet(init.main, init.pps);

    for (const node of body) {
        switch (node.kind) {
            case "def":
                checkVariableUse(pps.main, node.uses, errorCallback);
                pps.define(node.vars);
                break;
            case "kill":
                checkVariableUse(pps.main, node.uses, errorCallback);
                pps.kill(node.vars);
                break;
            case "branch":
                let branchPP: ProgramPointSet[] = [];

                // loop invariant: pps 为先前 arm 条件都为假时的程序点
                for (const arm of node.arms) {
                    let cond = arm[0];
                    let body = arm[1];

                    // TODO: 检查 arm 中的变量使用
                    let ppsInBranch = assertion(pps, cond, errorCallback);
                    let ppsAfterBranch = analyzeBody(ppsInBranch, body, global, keyGen, errorCallback);
                    branchPP.push(ppsAfterBranch);

                    // 更新 pps
                    let negated = negateCond(cond);
                    pps = assertion(pps, negated, null);
                }

                if (node.else != null) {
                    let body = node.else;
                    // 根据 loop invariant, 此时 pps 为先前所有条件都为 false
                    let ppsAfterBranch = analyzeBody(pps, body, global, keyGen, errorCallback);
                    branchPP.push(ppsAfterBranch);
                } else {
                    // 将 `if (xx) {}` 扩写为 `if (xx) {} else {}`
                    branchPP.push(pps);
                }

                // 合并所有程序点
                pps = branchPP.reduce((l, r) => l.intersection(r));
                break;
            case "include":
                checkVariableUse(pps.main, node.uses, errorCallback);
                checkVariableAvalibility(pps.main, node, global, keyGen, errorCallback);
                applyPassageEffect(pps, node, global);
                break;
            case "link":
                checkVariableUse(pps.main, node.uses, errorCallback);

                // TODO: 记录一下数据流嵌套层级, 对于最顶层的 link 就不要生成 key 了
                //  ^ 或者为每个数据流分支都分配一个 id, 这样同一个分支内的多个 link 可以共享同一个 ProgramPoint
                const id = keyGen.next();
                // 在 analyzeBody 分析完整个 passage 后再检查变量可用性
                pps.fork(id, node);
                break;
            case "macro":
                checkVariableUse(pps.main, node.uses, errorCallback);
                applyWidgetEffect(pps, node, global);
                break;
            case "use":
                checkVariableUse(pps.main, node.uses, errorCallback);
                break;
        }
    }

    return pps;
}

/**
 * 检查 `usage` 在 `pp` 程序点是否可用, 如果 `usage` 是 LinkNode, 那么还会额外考虑 `<<link>>` 回调和 `[[Link=Setter]]`
 *
 * @param pp 程序点, 必须是 key 0
 * @param usage 一个 passage use 节点
 * @returns 是否成功
 */
function checkVariableAvalibility(
    pp: ProgramPoint, usage: UsageNode,
    global: GlobalEnv, keyGen: AssociatedKey,
    errorCallback: ErrorCallback
) {
    pp = pp.clone();

    const target = usage.target;
    if (target == null) return;

    if (usage.kind == "link") {
        const body = usage.body;
        if (body != null) {
            const pps = analyzeBody(new ProgramPointSet(pp, []), body, global, keyGen, errorCallback);
            pp = pps.main;
        }

        const setter = usage.setter;
        if (setter != null && body == null) {
            // <<link>> 一定会被转化为一个 body not null 的 LinkNode
            // 这种情况下参数内的 link setter 不会起作用
            const pps = analyzeBody(new ProgramPointSet(pp, []), setter, global, keyGen, errorCallback);
            pp = pps.main;
        }
    }

    let passage = global.passages[target];
    if (passage == null) {
        // 不发 unknown passage, 因为我在做模组开发
        return;
    }

    let config = passage.config;
    if (config == null) return;

    let requires = config.require;
    for (const r of requires) {
        if (! pp.has(r)) {
            errorCallback({
                kind: "VariableNotAvailable",
                span: usage,
                variable: r,
            });
        }
    }
}

function checkVariableUse(
    pp: ProgramPoint,
    uses: VarUse[],
    errorCallback: ErrorCallback,
) {
    for (const use of uses) {
        if (use.mode == "read") {
            if (! pp.has(use.name)) {
                errorCallback({
                    kind: "VariableNotAvailable",
                    span: use,
                    variable: use.name,
                })
            }
        }
    }
}

function applyPassageEffect(
    pps: ProgramPointSet,
    usage: UsageNode,
    global: GlobalEnv
) {
    const target = usage.target;
    if (target == null) return;

    const passage = global.passages[target];
    if (passage == null) return;

    const config = passage.config;
    if (config == null) return;

    pps.defineVars(config.effect);
}

function applyWidgetEffect(
    pps: ProgramPointSet,
    call: MacroCallNode,
    global: GlobalEnv
) {
    const name = call.name;
    const config = global.widgets[name];
    if (config == null) return;

    pps.defineVars(config.effect);
}

/**
 * 根据 IR 条件表达式生成变量可用性断言, 并检查变量使用情况
 *
 * @param cond 条件表达式
 */
function assertion(pps: ProgramPointSet, cond: Cond, errorCallback: ErrorCallback | null): ProgramPointSet {
    pps = new ProgramPointSet(pps.main, pps.pps)

    switch (cond.kind) {
        case "undefined":
            pps.kill([cond.var]);
            break;
        case "defined":
        case "truthy":
            pps.define([cond.var]);
            break;
        case "and":
            let left = assertion(pps, cond.left, errorCallback);
            pps = assertion(left, cond.right, errorCallback);
            break;
        // or 不能说明任何事情, 但是在被 negate 后就有用
        case "or":
            // TODO: 尽管如此, 还是要检查两侧的变量可用性, 比如 (foo != null && foo.xxx) || bar
            break;
        // falsy 不能说明任何事情, 只能说明变量是 null/undefined 或者 false
        case "falsy":
            break;
        case "unknown":
            // 检查条件表达式中的变量可用性
            if (errorCallback != null) {
                checkVariableUse(pps.main, cond.uses, errorCallback);
            }
            break;
    }

    return pps;
}
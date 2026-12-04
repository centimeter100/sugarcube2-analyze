import { negateCond, type Cond, type CoreNode, type LinkUsageNode, type LoweredPassage, type VarRef } from "../index.js";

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
    defined: Set<string>;
    key: number;

    constructor(key: number, defined: Set<string>) {
        this.key = key;
        this.defined = new Set(defined);
    }

    define(vs: VarRef[]): void {
        vs.forEach(v => {
            this.defined.add(v.name);
        });
    }

    kill(vs: VarRef[]): void {
        vs.forEach(v => {
            this.defined.delete(v.name);
        });
    }

    clone(): ProgramPoint {
        return new ProgramPoint(this.key, this.defined);
    }
}

/**
 * ProgramPointSet 是一组 ProgramPoint, 特别的, 第一个 ProgramPoint 一定是 key == 0 的程序点.
 * key 为 0 的程序点不和任何 link 关联.
 */
export class ProgramPointSet {
    pps: ProgramPoint[];

    constructor(pps: ProgramPoint[]) {
        this.pps = pps.map(i => i.clone());
    }

    define(vs: VarRef[]): void {
        this.pps.forEach(pp => pp.define(vs));
    }

    kill(vs: VarRef[]): void {
        this.pps.forEach(pp => pp.kill(vs));
    }

    intersection(other: ProgramPointSet): ProgramPointSet {
        // 首先根据 ProgramPoint 的 key 分组, 相同的 key 合并

        // TODO: ts 没有 groupBy 吗??
        let thisGroup: Record<number, ProgramPoint> = {};
        for (const pp of this.pps) {
            thisGroup[pp.key] = pp;
        }

        let otherGroup: Record<number, ProgramPoint> = {};
        for (const pp of other.pps) {
            otherGroup[pp.key] = pp;
        }

        let finalPps: ProgramPoint[] = [];

        // 对于 key 使用 union, 如果双方都有 key 那么 intersection
        // 对相同 key 且双方都有的 program point 合并
        // TODO: 根据目前的实现, 只有 key 为 0 的程序点可能被合并, 因为不同分支返回的程序点不可能有相同的非 0 key.
        for (const pp of this.pps) {
            let otherPp = otherGroup[pp.key];
            // union
            if (otherPp == null) {
                finalPps.push(pp);
                continue;
            }

            // intersect
            let final = pp.defined.intersection(otherPp.defined);
            finalPps.push(new ProgramPoint(pp.key, final));
        }

        // union
        for (const pp of other.pps) {
            const thisPp = thisGroup[pp.key];
            if (thisPp == null) {
                finalPps.push(pp);
            }
        }

        return new ProgramPointSet(finalPps);
    }
}

export type GlobalEnv = Record<string, LoweredPassage>;

export function analyzeBody(init: ProgramPointSet, body: CoreNode[], global: GlobalEnv, keyGen: AssociatedKey): ProgramPointSet {
    let pps: ProgramPointSet = new ProgramPointSet(init.pps);

    for (const node of body) {
        switch (node.kind) {
            case "def":
                pps.define(node.vars);
                break;
            case "kill":
                pps.kill(node.vars);
                break;
            // TODO: set foo = null 也要视为 kill
            case "branch":
                let branchPP: ProgramPointSet[] = [];

                // loop invariant: pps 为先前 arm 条件都为假时的程序点
                for (const arm of node.arms) {
                    let cond = arm[0];
                    let body = arm[1];

                    let ppsInBranch = assertion(pps, cond);
                    let ppsAfterBranch = analyzeBody(ppsInBranch, body, global, keyGen);
                    branchPP.push(ppsAfterBranch);

                    // 更新 pps
                    let negated = negateCond(cond);
                    pps = assertion(pps, negated);
                }

                if (node.else != null) {
                    let body = node.else;
                    // 根据 loop invariant, 此时 pps 为先前所有条件都为 false
                    let ppsAfterBranch = analyzeBody(pps, body, global, keyGen);
                    branchPP.push(ppsAfterBranch);
                } else {
                    // 将 `if (xx) {}` 扩写为 `if (xx) {} else {}`
                    branchPP.push(pps);
                }

                // 合并所有程序点
                pps = branchPP.reduce((l, r) => l.intersection(r));
                break;
            case "include":
            case "link":
                // TODO: 消费端
                // TODO: 记录一下数据流嵌套层级, 对于最顶层的 link 就不要生成 key 了
                //  ^ 或者为每个数据流分支都分配一个 id, 这样同一个分支内的多个 link 可以共享同一个 ProgramPoint
                break;
            case "macro":
                break;
        }
    }

    return pps;
}

/**
 * 根据 IR 条件表达式生成变量可用性断言
 * 
 * @param cond 条件表达式
 */
function assertion(pps: ProgramPointSet, cond: Cond): ProgramPointSet {
    pps = new ProgramPointSet(pps.pps)

    switch (cond.kind) {
        case "undefined":
            pps.kill([cond.var]);
            break;
        case "defined":
        case "truthy":
            pps.define([cond.var]);
            break;
        case "and":
            let left = assertion(pps, cond.left);
            pps = assertion(left, cond.right);
            break;
        // 注意 falsy 不能说明任何事情, 只能说明变量是 null/undefined 或者 false
        case "falsy":
        case "unknown":
            // do nothing
            break;
    }

    return pps;
}
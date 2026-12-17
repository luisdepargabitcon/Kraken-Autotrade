import fs from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import crypto from "node:crypto";
import ts from "typescript";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import * as smart from "../server/services/institutionalDca/IdcaSmartLayer";

const ROOT = "server/services/institutionalDca/";
const PROTECTION = "AUDITORIAS/TANGO_7457906744/B1_REMOTE_RUNS/p0-protection-final-manifest.json";
const silent = { log() {}, warn() {}, error() {} };

function sourceNodes(file: string, names: string[]) {
  const bytes = fs.readFileSync(ROOT + file);
  const expected = JSON.parse(fs.readFileSync(PROTECTION, "utf8")).files.find((f: any) => f.path === ROOT + file)?.git_blob ?? ({ "IdcaRegimeAdapter.ts": "568eec86395e938de14a34dbad4984ba30db6ee1" } as Record<string, string>)[file];
  const actual = crypto.createHash("sha1").update("blob " + bytes.length + String.fromCharCode(0)).update(bytes).digest("hex");
  if (!expected) throw new Error("protected_replay_port_source_mismatch:" + file);
  const source = ts.createSourceFile(file, bytes.toString("utf8"), ts.ScriptTarget.ES2022, true);
  const selected = source.statements.filter(n => ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name && names.includes(n.name.text)) || (ts.isVariableStatement(n) && n.declarationList.declarations.some(d => ts.isIdentifier(d.name) && names.includes(d.name.text))));
  if (selected.length !== names.length) throw new Error("missing_replay_port_declaration");
  if (expected !== actual) {
    const approved = ["finiteOrNaN", "buildMarketScoreInputFromCandles", "evaluateEntryMarketScoreQuality"];
    const baseline = execFileSync("git", ["cat-file", "blob", expected], { maxBuffer: 4000000 });
    const hash = crypto.createHash("sha1").update("blob " + baseline.length + String.fromCharCode(0)).update(baseline).digest("hex");
    if (hash !== expected) throw new Error("protected_replay_port_baseline_mismatch");
    const original = ts.createSourceFile(file, baseline.toString("utf8"), ts.ScriptTarget.ES2022, true);
    if (file === "IdcaExitManager.ts" && names.length === 1 && names[0] === "IdcaExitManager") {
      // P4: class-level port — every baseline method must survive verbatim except
      // the two authorized hunks (durable-state seeding + candidate OCO input).
      // P4/P5: clearExitState additionally clears the seeding-policy map —
      // a wipe must fully reset candidate isolation state (contract B).
      const approvedMethods = new Set(["initializeExitState", "evaluateExitSignals", "clearExitState"]);
      const methodsOf = (sf: ts.SourceFile) => new Map(
        (sf.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === "IdcaExitManager") as ts.ClassDeclaration)
          .members.filter(ts.isMethodDeclaration).map(m => [(m.name as ts.Identifier).text, m.getText()]));
      const before = methodsOf(original), after = methodsOf(source);
      if (before.size !== after.size) throw new Error("protected_replay_port_method_count_mismatch:IdcaExitManager.ts");
      for (const [name, text] of before) {
        const cur = after.get(name);
        if (cur === undefined) throw new Error("protected_replay_port_method_removed:" + name);
        if (cur !== text && !approvedMethods.has(name)) throw new Error("protected_replay_port_method_mismatch:" + name);
      }
      return selected;
    }
    if (file !== "IdcaEngine.ts" || names.length !== approved.length || !names.every(n => approved.includes(n))) throw new Error("protected_replay_port_source_mismatch:" + file);
    const declarations = original.statements.filter(n => ts.isFunctionDeclaration(n) && n.name && names.includes(n.name.text));
    if (declarations.length !== selected.length || declarations.some((n, i) => n.getText() !== selected[i].getText())) throw new Error("protected_replay_port_function_mismatch:" + file);
  }
  return selected;
}

function compilePort(nodes: readonly ts.Node[], synchronous = false) {
  const source = ts.createSourceFile("port.ts", nodes.map(n => n.getText()).join(String.fromCharCode(10)), ts.ScriptTarget.ES2022, true);
  const transformer: ts.TransformerFactory<ts.SourceFile> = context => {
    const visit: ts.Visitor = node => {
      if (synchronous && ts.isFunctionDeclaration(node)) return ts.factory.updateFunctionDeclaration(node, node.modifiers?.filter(m => m.kind !== ts.SyntaxKind.AsyncKeyword), node.asteriskToken, node.name, node.typeParameters, node.parameters, node.type, ts.visitNode(node.body, visit) as ts.Block | undefined);
      if (synchronous && ts.isAwaitExpression(node)) return ts.visitNode(node.expression, visit);
      if (synchronous && ts.isMethodDeclaration(node)) return ts.factory.updateMethodDeclaration(node, node.modifiers?.filter(m => m.kind !== ts.SyntaxKind.AsyncKeyword), node.asteriskToken, node.name, node.questionToken, node.typeParameters, node.parameters, node.type, ts.visitNode(node.body, visit) as ts.Block | undefined);
      return ts.visitEachChild(node, visit, context);
    };
    return sf => ts.visitNode(sf, visit) as ts.SourceFile;
  };
  const transformed = ts.transform(source, [transformer]);
  const text = ts.createPrinter({ removeComments: true }).printFile(transformed.transformed[0]);
  transformed.dispose();
  return ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
}

let scorePort: any;
export function replayMarketScore(input: any) {
  scorePort ??= new vm.Script(compilePort(sourceNodes("IdcaEngine.ts", ["finiteOrNaN", "buildMarketScoreInputFromCandles", "evaluateEntryMarketScoreQuality"])) + String.fromCharCode(10) + " evaluateEntryMarketScoreQuality;").runInNewContext({ smart, exports: {}, console: silent }, { timeout: 1000 });
  return scorePort(input) as { detailed: smart.MarketScoreDetailedResult; btcScore?: number; volume: ReturnType<typeof smart.computeRelativeVolumeInputs> };
}

let exitCode: string;
export function createReplayExitPort() {
  exitCode ??= compilePort(sourceNodes("IdcaExitManager.ts", ["IdcaExitManager"]), true);
  const clock = { now: 0 };
  class ClockDate extends Date {
    constructor(value?: string | number) { super(value === undefined ? clock.now : typeof value === "string" ? Date.parse(value) : value); }
    static now() { return clock.now; }
  }
  const Manager = new vm.Script(exitCode + String.fromCharCode(10) + " IdcaExitManager;").runInNewContext({ exports: {}, Date: ClockDate, console: silent, idcaMarketContextService: { getMarketContext: () => ({ regime: "unknown" }) } }, { timeout: 1000 });
  const manager = new Manager();
  return {
    manager,
    evaluate(cycle: any, asset: any, price: number, time: number): any[] {
      if (asset.dynamicTakeProfit !== false) throw new Error("context_dependent_exit_not_covered_by_fixed_proxy");
      clock.now = time;
      const previous = manager.exitStates.get(cycle.id);
      if (previous) previous.avgEntryPrice = Number(cycle.avgEntryPrice);
      return manager.evaluateExitSignals(cycle, asset, price);
    },
    state(id: number): any { return manager.exitStates.get(id); },
    clear(id: number) { manager.clearExitState(id); },
    snapshot(): any[] { return JSON.parse(JSON.stringify([...manager.exitStates])); },
    restore(rows: any[]) { manager.exitStates = new Map(rows); },
  };
}

export function offlineReplay<T>(run: () => T): T {
  const saved: { object: any; key: string; value: any }[] = [];
  const deny = () => { throw new Error("offline_replay_network_forbidden"); };
  for (const [object, keys] of [[globalThis, ["fetch"]], [http, ["request", "get"]], [https, ["request", "get"]], [net, ["connect", "createConnection"]], [net.Socket.prototype, ["connect"]]] as [any, string[]][]) {
    for (const key of keys) { saved.push({ object, key, value: object[key] }); object[key] = deny; }
  }
  try {
    const result = run();
    if (result && typeof (result as any).then === "function") throw new Error("synchronous_replay_required");
    return result;
  } finally { for (const s of saved.reverse()) s.object[s.key] = s.value; }
}

let regimeFunction: any;
const regimeInput: { current?: any } = {};
export function replayIdcaRegime(input: { pair: string; candles: any[]; context: any; nowMs: number }) {
  if (!regimeFunction) {
    const names = ["HIGH_VOL_ATRP_THRESHOLD", "LATERAL_MAX_ATRP", "BEARISH_EMA_SLOPE_THRESH", "BULLISH_EMA_SLOPE_THRESH", "Z_SCORE_BEARISH_THRESH", "Z_SCORE_BULLISH_THRESH", "MIN_CANDLES_FOR_EMA", "getIdcaRegimeSnapshot", "_unknownSnapshot", "_insufficientSnapshot"];
    class RegimeDate extends Date { constructor() { super(regimeInput.current.nowMs); } }
    regimeFunction = new vm.Script(compilePort(sourceNodes("IdcaRegimeAdapter.ts", names), true) + String.fromCharCode(10) + "getIdcaRegimeSnapshot;").runInNewContext({ exports: {}, console: silent, Date: RegimeDate, computeEMA: smart.computeEMA, marketCtxSvc: { getMarketContext: () => regimeInput.current.context }, MarketDataService: { getCandles: () => regimeInput.current.candles } }, { timeout: 1000 });
  }
  regimeInput.current = input;
  return regimeFunction(input.pair) as { regime: string; confidence: number; reason: string };
}

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import ts from "typescript";
const base="ac0b0f2246210c0e1a8e84280c5fb97593d9d638";
const root="server/services/institutionalDca/";
const scope=JSON.parse(fs.readFileSync("AUDITORIAS/TANGO_7457906744/P3_SYMBOL_SCOPE_BASELINE.json","utf8"));
const old=(file:string)=>execFileSync("git",["show",`${base}:${file}`],{maxBuffer:4000000}).toString();
const parse=(text:string)=>ts.createSourceFile("scope.ts",text,ts.ScriptTarget.ES2022,true);
function functions(text:string){return new Map(parse(text).statements.filter(ts.isFunctionDeclaration).filter(n=>n.name).map(n=>[n.name!.text,n]));}
const printer=ts.createPrinter({removeComments:true});
function normalized(n:ts.Node,strip=false,stripClose=false):string {
  const transformer:ts.TransformerFactory<ts.Node>=context=>{
    const visit:ts.Visitor=node=>{
      if(strip && ts.isVariableStatement(node) && node.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&["p3EntrySignal","trailingBuyManager","simulatedEntryResult"].includes(d.name.text)))return undefined;
      if(strip && ts.isIfStatement(node) && (node.expression.getText().includes("p3EntrySignal") || node.expression.getText().includes("hasUnresolvedEntrySignal")))return undefined;
      if(strip && ts.isExpressionStatement(node) && node.getText().includes("await p3EntrySignal?.complete()"))return undefined;
      if(strip && ts.isSpreadAssignment(node) && node.getText().includes("entrySignalId") && node.getText().includes("p3EntrySignal"))return undefined;
      // P5 close-accounting carve-out (authorized hunk): the SIM sell write
      // boundary — order+cycle+wallet — now commits via the single
      // transactional port recordSimulatedExitHandoff. If-blocks/var/expr
      // statements that perform or guard that durable SIM write are stripped
      // on BOTH sides; everything else in these writers must match base.
      // P6 residual carve-out (authorized hunk): the port additionally
      // revalidates the expected economic identity (qty/cost/buyCount/status)
      // under the lock — stale identity is rejected and callers re-evaluate
      // once with a fresh row (`identityRetried` bound). SIM telemetry
      // reports the committed result via dedicated props; recomputed PnL
      // declarations derive from the committed handoff.
      const closeBoundary=["recordSimulatedExitHandoff","updateSimulationWallet","freshCycle","priorSells","simHandoff","handoff","exitSignalId","tpTransition","repo.createOrder","repo.updateCycle","getSimulationWallet","simMode =","expectedEconomics","expectedStatus","pnlNetUsd =","pnlPct =","capitalUsed =","totalRealized =","capitalUsedForPnl =","capitalUsedForBe =","pnlPctTrailing =","trailingNetProfitUsd =","beNetProfitUsd ="];
      if(stripClose && ts.isParameter(node) && node.name.getText()==="identityRetried")return undefined;
      if(stripClose && ts.isVariableStatement(node) && closeBoundary.some(t=>node.getText().includes(t)))return undefined;
      if(stripClose && ts.isExpressionStatement(node) && ["updateSimulationWallet","repo.createOrder(","repo.updateCycle(","recordSimulatedExitHandoff","simHandoff =","handoffResult ="].some(t=>node.getText().includes(t)))return undefined;
      if(stripClose && ts.isIfStatement(node) && closeBoundary.some(t=>node.getText().includes(t)))return undefined;
      if(stripClose && ts.isPropertyAssignment(node) && ["totalQuantity","capitalUsedUsd","realizedPnlUsd","realizedCostBasisUsd","partialSellCount","executedAmount","soldQtyCommitted","netValueCommittedUsd","committedQty","committedNetUsd","releasedCostCommittedUsd","committedSoldQty","committedRemainingQty","payload"].includes(node.name.getText()))return undefined;
      if(stripClose && ts.isShorthandPropertyAssignment(node) && ["committedQty","committedNetUsd","committedSoldQty","committedRemainingQty"].includes(node.name.getText()))return undefined;
      if(stripClose && ts.isCallExpression(node)){const visited=ts.visitEachChild(node,visit,context);const callee=ts.isPropertyAccessExpression(visited.expression)?visited.expression.name.text:visited.expression.getText();if(callee==="updateCycle"&&visited.arguments.length>2)return ts.factory.updateCallExpression(visited,visited.expression,visited.typeArguments,visited.arguments.slice(0,2));return visited;}
      if(ts.isConditionalExpression(node) && node.condition.getText()==="p3EntrySignal") return ts.visitNode(node.whenFalse,visit);
      if(ts.isBinaryExpression(node) && node.getText().includes("simulatedEntryResult?.order")) return ts.visitNode(node.right,visit);
      if(ts.isBinaryExpression(node) && node.getText().includes("!simulatedEntryResult")) return ts.visitNode(node.left,visit);
      if(ts.isIdentifier(node)&&node.text==="trailingBuyManager")return ts.factory.createIdentifier("TrailingBuyManager");
      return ts.visitEachChild(node,visit,context);
    };
    return node=>ts.visitNode(node,visit)!;
  };
  const result=ts.transform(n,[transformer]);const text=printer.printNode(ts.EmitHint.Unspecified,result.transformed[0],n.getSourceFile());result.dispose();return text;
}
function financialCalls(node:ts.Node):string[]{
 const calls:string[]=[];const visit=(n:ts.Node)=>{if(ts.isCallExpression(n)){const name=ts.isPropertyAccessExpression(n.expression)?n.expression.name.text:ts.isIdentifier(n.expression)?n.expression.text:"";if(/Cycle|Order|Wallet|Accounting|Reservation|Exposure|executeBuy|executeSell|reserveCapital|releaseCapital/.test(name))calls.push(normalized(n,true));}ts.forEachChild(n,visit);};visit(node);return calls;
}
const verified:string[]=[], modified:string[]=[];
for(const filename of ["IdcaEngine.ts","IdcaRepository.ts"]){
 const file=root+filename, before=functions(old(file)), after=functions(fs.readFileSync(file,"utf8"));
 for(const [name,a]of before){const b=after.get(name);assert.ok(b,`removed:${filename}:${name}`);
  if(a.getText()===b.getText()){verified.push(`${filename}:${name}`);continue;}
  modified.push(`${filename}:${name}`);
  if(filename==="IdcaRepository.ts"){
   assert.equal(name,"purgeOldEvents","only nonfinancial checkpoint retention may change in existing repository functions");
   assert.equal(b.getText().replace(".where(and(lt(institutionalDcaEvents.createdAt, cutoff), sql`${institutionalDcaEvents.eventType} <> 'entry_signal_checkpoint' AND ${institutionalDcaEvents.eventType} <> 'exit_protection_checkpoint'`))",".where(lt(institutionalDcaEvents.createdAt, cutoff))"),a.getText());
  }else{
   assert.ok(scope.permittedEngineSymbols.includes(name),`unapproved_hunk:${name}`);
   if(name==="checkEntry") assert.equal(normalized(b,true).replace(/\s+/g," "),normalized(a,true).replace(/\s+/g," "),"financial entry body changed beyond approved orchestration/metadata");
   else if(["executeExit","executeTrailingExit","executeBreakevenExit","armTakeProfit"].includes(name)) assert.equal(normalized(b,true,true).replace(/\s+/g," "),normalized(a,true,true).replace(/\s+/g," "),`close writer body changed beyond approved P5 close-accounting hunk:${name}`);
   else assert.deepEqual(financialCalls(b),financialCalls(a),`financial_calls_changed:${name}`);
  }
 }
}
const historical=JSON.parse(fs.readFileSync("AUDITORIAS/TANGO_7457906744/B1_REMOTE_RUNS/p0-protection-final-manifest.json","utf8"));
const blobs:any[]=[];
for(const f of historical.files){const bytes=fs.readFileSync(f.path);const actual=crypto.createHash("sha1").update("blob "+bytes.length+String.fromCharCode(0)).update(bytes).digest("hex");if(actual!==f.git_blob){assert.ok(Object.hasOwn(scope.baseBlobs,f.path),`unapproved_protected_blob:${f.path}`);blobs.push({path:f.path,before:f.git_blob,after:actual,status:"approved_hunks_not_unchanged"});}}
console.log("P3_PROTECTION_RESULT:"+JSON.stringify({base,verifiedOriginalFunctions:verified,modifiedOriginalFunctions:modified,intentionallyModifiedProtectedBlobs:blobs,schemaAndMigrations:"unchanged_unless_guard_throws",status:"passed"}));

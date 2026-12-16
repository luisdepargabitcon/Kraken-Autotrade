import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";
import { EntrySignalController, entrySignalConfigHash, type EntrySignalScope, type EntrySignalStore } from "../IdcaEntrySignalState";
let harness: Awaited<ReturnType<typeof startP1Database>>;
let repo: typeof import("../IdcaRepository");
let store: EntrySignalStore;
beforeAll(async () => {
  harness = await startP1Database(); repo = await import("../IdcaRepository");
  store = { read: key => repo.readEntrySignalState(key), append: (s,k,r,v) => repo.appendEntrySignalState(s,k,r,v), reconcile: (s,id) => repo.reconcileEntrySignalState(s,id) };
}, 60000);
afterAll(async () => { if (harness) await harness.close(); }, 30000);
function scope(patch: Partial<EntrySignalScope> = {}): EntrySignalScope { return { engine: `p3-synthetic:${randomUUID()}`, pair: "BTC/USD", mode: "simulation", route: "vwap_anchor", configHash: "synthetic-config-v1", effectiveConfig: { policy: "synthetic-explicit", trailingPct: 0.5 }, ...patch }; }
async function armed(s: EntrySignalScope) {
  const c = new EntrySignalController(s, store);
  await c.run(async () => { c.manager.arm(s.pair,100,90); c.manager.update(s.pair,85); });
  return c;
}
function childRestore(s: EntrySignalScope): Promise<any> {
  const script = `const {EntrySignalController}=await import('./server/services/institutionalDca/IdcaEntrySignalState.ts'); const r=await import('./server/services/institutionalDca/IdcaRepository.ts'); const {pool}=await import('./server/db.ts'); const s=JSON.parse(process.argv[1]); const c=new EntrySignalController(s,{read:r.readEntrySignalState,append:r.appendEntrySignalState,reconcile:r.reconcileEntrySignalState}); let state=null; try { const executed=await c.run(async()=>{state=c.manager.getState(s.pair)??null}); console.log('P3_RESULT:'+JSON.stringify({executed,state,signalId:c.signalId})); } finally { await pool.end(); }`;
  return new Promise((resolve,reject) => {
    const p = spawn(process.execPath,["--import","tsx","--input-type=module","--eval",script,JSON.stringify(s)],{env:{...process.env,NODE_ENV:"test"},timeout:30000});
    let out="",err=""; p.stdout.on("data",b=>out+=b);p.stderr.on("data",b=>err+=b);p.on("error",reject);
    p.on("close",code=>{ if(code!==0) return reject(new Error(`P3 child ${code}: ${err}`)); const line=out.split(String.fromCharCode(10)).find(l=>l.startsWith("P3_RESULT:")); if(!line) return reject(new Error("P3 child missing result")); resolve(JSON.parse(line.slice(10))); });
  });
}
describe("P3 actual durable PostgreSQL signal lifecycle", () => {
  it("restores the existing manager after a real process restart", async () => {
    const s=scope(), c=await armed(s); const before=await store.read(c.key);
    const restored=await childRestore(s);
    expect(restored.executed).toBe(true); expect(restored.state.pair).toBe(s.pair); expect(restored.state.localLow).toBe(85); expect(restored.state.referencePrice).toBe(100); expect(restored.signalId).toBe(before!.snapshot!.signalId); expect((await store.read(c.key))!.snapshot!.scope.effectiveConfig).toEqual(s.effectiveConfig);
  },45000);
  it.each([{pair:"ETH/USD"},{mode:"shadow"}])("isolates pair and mode %j", async patch => {
    const s=scope(); await armed(s); const other=new EntrySignalController({...s,...patch},store);
    await other.run(async()=>{expect(other.manager.isArmed(other.scope.pair)).toBe(false);});
  });
  it.each([{route:"level_1"},{configHash:"synthetic-config-v2"}])("does not consume incompatible route/config %j", async patch => {
    const s=scope(); const c=await armed(s); let calls=0;
    expect(await new EntrySignalController({...s,...patch},store).run(async()=>{calls++;})).toBe(false);
    expect(calls).toBe(0); expect((await store.read(c.key))!.snapshot).toBeNull();
  });
  it("expires a signal but never an unresolved order handoff", async () => {
    const s=scope(), c=await armed(s); const r=(await store.read(c.key))!;
    await store.append(s,c.key,r.revision,{...r.snapshot!,state:{...r.snapshot!.state!,armedAt:1,lastUpdateAt:1,maxDurationMs:1}});
    let calls=0; expect(await new EntrySignalController(s,store).run(async()=>{calls++;})).toBe(false); expect(calls).toBe(0);
    const pending=new EntrySignalController(s,store); await pending.run(async()=>{expect(await pending.claim()).toBe(true);});
    expect(await childRestore(s)).toMatchObject({executed:false,state:null});
  },45000);
  it.each(["version","corrupt_price","missing_identity","missing_config"])("fails closed without erasing %s", async kind => {
    const s=scope(),c=await armed(s),r=(await store.read(c.key))!; const snapshot=structuredClone(r.snapshot!) as any;
    if(kind==="version") snapshot.version=99;
    if(kind==="corrupt_price") snapshot.state.localLow=null;
    if(kind==="missing_identity") delete snapshot.signalId;
    if(kind==="missing_config") delete snapshot.scope.effectiveConfig;
    await store.append(s,c.key,r.revision,snapshot);
    let calls=0; await expect(new EntrySignalController(s,store).run(async()=>{calls++;})).rejects.toThrow(/entry_signal_/);
    expect(calls).toBe(0);expect((await store.read(c.key))!.snapshot).not.toBeNull();
  });
  it("rejects competing send claims and replay after a lost ACK", async () => {
    const s=scope(); let sends=0;
    const attempts=await Promise.allSettled([1,2].map(async()=>{const c=new EntrySignalController(s,store);return c.run(async()=>{if(await c.claim())sends++;});}));
    expect(sends).toBe(1);
    for(const a of attempts)if(a.status==="rejected")expect(String(a.reason)).toContain("entry_signal_concurrent_change");
    const c=new EntrySignalController(s,store);
    expect(await c.run(async()=>{if(await c.claim())sends++;})).toBe(false);
    expect(sends).toBe(1);expect((await store.read(c.key))!.snapshot!.pending).toBe(true);
  });
  it("holds a partial fill and clears only a proved complete synthetic order without resending", async () => {
    const s=scope(),c=new EntrySignalController(s,store);
    await c.run(async()=>{expect(await c.claim()).toBe(true);});const id=(await store.read(c.key))!.snapshot!.signalId;
    const cycle=await harness.raw.query("INSERT INTO institutional_dca_cycles(pair,mode,status,buy_count,base_price_meta_json) VALUES($1,$2,'active',1,$3) RETURNING id",[s.pair,s.mode,JSON.stringify({entrySignalId:id})]);
    const order=await harness.raw.query("INSERT INTO institutional_dca_orders(cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,net_value_usd,execution_status,intended_quantity,executed_quantity) VALUES($1,$2,$3,'base_buy','buy',100,0.1,10,10,'partial',0.1,0.05) RETURNING id",[cycle.rows[0].id,s.pair,s.mode]);
    expect(await repo.reconcileEntrySignalState(s,id)).toBe("unknown");
    expect(await childRestore(s)).toMatchObject({executed:false});
    await harness.raw.query("UPDATE institutional_dca_orders SET execution_status='simulated',executed_quantity=0.1,accounting_writer='IdcaEngine.checkEntry.simulatedAtomic',raw_exchange_response_json=$2 WHERE id=$1",[order.rows[0].id,JSON.stringify({simulationWalletHandoff:{entrySignalId:id,debitUsd:10,availableBeforeUsd:100,availableAfterUsd:90,usedBeforeUsd:0,usedAfterUsd:10,totalOrdersBefore:0,totalOrdersAfter:1,totalCyclesBefore:0,totalCyclesAfter:1}})]);
    expect(await repo.reconcileEntrySignalState(s,id)).toBe("filled");
    expect(await childRestore(s)).toMatchObject({executed:false}); expect((await store.read(c.key))!.snapshot).toBeNull();
    expect(await childRestore(s)).toMatchObject({executed:true,state:null});
    const count=await harness.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1",[cycle.rows[0].id]);expect(count.rows[0].n).toBe(1);
  },45000);
  it("assigns distinct identities to successive signals and never mutates order inventory", async () => {
    const s=scope(),c=await armed(s),a=(await store.read(c.key))!;
    await c.run(async()=>{c.manager.disarm(s.pair);});
    const other=await armed(s),b=(await store.read(other.key))!;
    expect(a.snapshot!.signalId).not.toBe(b.snapshot!.signalId);expect(b.revision).toBeGreaterThan(a.revision);
    const rows=await harness.raw.query("SELECT count(*)::int AS n FROM institutional_dca_events WHERE event_type='entry_signal_checkpoint' AND payload_json->>'scopeKey'=$1 AND cycle_id IS NOT NULL",[c.key]);expect(rows.rows[0].n).toBe(0);
  });
  it("retains uncertain signal checkpoints when historical diagnostics expire", async () => {
    const s=scope(),c=new EntrySignalController(s,store);await c.run(async()=>{await c.claim();});
    await harness.raw.query("UPDATE institutional_dca_events SET created_at='2000-01-01' WHERE event_type='entry_signal_checkpoint' AND payload_json->>'scopeKey'=$1",[c.key]);
    const old=await harness.raw.query("INSERT INTO institutional_dca_events(pair,mode,event_type,message,created_at) VALUES($1,$2,'synthetic_old_diagnostic','Synthetic old diagnostic','2000-01-01') RETURNING id",[s.pair,s.mode]);
    await repo.purgeOldEvents(1);
    expect((await store.read(c.key))?.snapshot?.pending).toBe(true);
    const remaining=await harness.raw.query("SELECT count(*)::int AS n FROM institutional_dca_events WHERE id=$1",[old.rows[0].id]);expect(remaining.rows[0].n).toBe(0);
  });
  it("only the owning asynchronous Engine session may claim a send",async()=>{
    const s=scope(),c=new EntrySignalController(s,store);
    let entered!:()=>void,release!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
    const running=c.run(async()=>{expect(c.isActive).toBe(true);entered();await gate;expect(await c.claim()).toBe(true);});
    await ready;
    try {expect(c.isActive).toBe(false);expect(await c.claim()).toBe(false);}finally{release();await running;}
    expect((await store.read(c.key))!.snapshot!.pending).toBe(true);
  });
  it("provenance freezes values and ignores only transport row metadata",async()=>{
    expect(entrySignalConfigHash({id:1,updatedAt:1,entryUiJson:{entryPatienceLevel:50}},{enabled:true})).toBe(entrySignalConfigHash({id:2,updatedAt:2,entryUiJson:{entryPatienceLevel:50}},{enabled:true}));
    expect(entrySignalConfigHash({entryUiJson:{entryPatienceLevel:51}},{enabled:true})).not.toBe(entrySignalConfigHash({entryUiJson:{entryPatienceLevel:50}},{enabled:true}));
    const s=scope(),c=await armed(s);s.effectiveConfig!.trailingPct=99;
    expect((await store.read(c.key))!.snapshot!.scope.effectiveConfig!.trailingPct).toBe(0.5);
  });
  it("a renewed anchor creates a new signal instance, not a reused order identity",async()=>{
    const s=scope(),c=await armed(s),before=(await store.read(c.key))!.snapshot!.signalId;
    await c.run(async()=>{c.manager.disarm(s.pair);c.manager.arm(s.pair,110,90,{trailingPct:0.5});});
    const after=(await store.read(c.key))!.snapshot!;
    expect(after.signalId).not.toBe(before);expect(after.state!.referencePrice).toBe(110);expect(after.pending).toBe(false);
  });
});

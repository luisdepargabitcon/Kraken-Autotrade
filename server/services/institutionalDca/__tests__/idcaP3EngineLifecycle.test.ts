import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";
import { clearEntrySignalControllersForTest } from "../IdcaEntrySignalState";
const ports=vi.hoisted(()=>({series:vi.fn(async()=>({})),price:vi.fn(async()=>92),candles:vi.fn(async()=>[] as any[]),send:vi.fn(()=>{throw new Error("P3_REAL_ORDER_FORBIDDEN");}),ack:vi.fn(async()=>{})}));
vi.mock("../../MarketDataService",()=>({MarketDataService:{getPrice:ports.price,getCandles:ports.candles,getCandleSeries:ports.series}}));
vi.mock("../../exchanges/ExchangeFactory",()=>({ExchangeFactory:{getTradingExchange:()=>({placeOrder:ports.send,createOrder:ports.send}),getDataExchange:()=>({isInitialized:()=>false}),getDataExchangeType:()=>"kraken",getTradingExchangeType:()=>"kraken"}}));
vi.mock("../IdcaTelegramNotifier",()=>({getNearZoneThresholdPct:()=>1,alertCycleStarted:ports.ack,alertBuyExecuted:vi.fn(async()=>{}),alertTrailingBuyExecuted:vi.fn(async()=>{}),alertApproachingBuy:vi.fn(async()=>{}),alertBuyBlocked:vi.fn(async()=>{}),alertTrailingBuyArmed:vi.fn(async()=>{})}));
let h:Awaited<ReturnType<typeof startP1Database>>;
let repo:typeof import("../IdcaRepository"),engine:typeof import("../IdcaEngine");
function engineChildRestore(pair:string):Promise<any>{
 const script=`let realCalls=0;const deny=()=>{realCalls++;throw new Error('P3_CHILD_REAL_IO_FORBIDDEN');};for(const name of ['node:http','node:https']){const h=await import(name);h.default.request=deny;h.default.get=deny;}globalThis.fetch=deny;(await import('node:module')).syncBuiltinESMExports();const {ExchangeFactory}=await import('./server/services/exchanges/ExchangeFactory.ts');ExchangeFactory.getTradingExchange=deny;ExchangeFactory.getDataExchange=deny;const engine=await import('./server/services/institutionalDca/IdcaEngine.ts');const repo=await import('./server/services/institutionalDca/IdcaRepository.ts');const {pool}=await import('./server/db.ts');try{const cfg=await repo.getIdcaConfig();await engine.recoverEntrySignals(cfg);const pair=process.argv[1],asset=await repo.getAssetConfig(pair),c=engine.getEngineEntrySignalController(pair,cfg,asset,'simulation');console.log('P3_ENGINE_CHILD:'+JSON.stringify({state:c.manager.serializeState(pair)??null,signalId:c.signalId,route:c.scope.route,realCalls}));}finally{await pool.end();}`;
 return new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,["--import","tsx","--input-type=module","--eval",script,pair],{env:{...process.env,NODE_ENV:"test"},timeout:30000});
  let out="",err="";p.stdout.on("data",b=>out+=b);p.stderr.on("data",b=>err+=b);p.on("error",reject);
  p.on("close",code=>{if(code!==0)return reject(new Error(`P3 Engine child ${code}: ${err} ${out}`));const line=out.split(String.fromCharCode(10)).find(l=>l.startsWith("P3_ENGINE_CHILD:"));if(!line)return reject(new Error("P3 Engine child missing proof"));resolve(JSON.parse(line.slice("P3_ENGINE_CHILD:".length)));});
 });
}
beforeAll(async()=>{
 h=await startP1Database();
 const fs=await import("node:fs"),{getTableName,getTableColumns}=await import("drizzle-orm"),schema=await import("../../../../shared/schema");
 const lines=fs.readFileSync("db/migrations/019_institutional_dca.sql","utf8").split(String.fromCharCode(10));
 for(const table of [schema.institutionalDcaConfig,schema.institutionalDcaAssetConfigs,schema.institutionalDcaSimulationWallet]){
  const name=getTableName(table),a=lines.findIndex(l=>l.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)),b=lines.findIndex((l,i)=>i>a&&l.trim()===");");
  if(a<0||b<0)throw new Error(`P3_MISSING_AUTHENTIC_TABLE:${name}`);
  await h.raw.query(lines.slice(a,b+1).join(String.fromCharCode(10)));
  for(const c of Object.values(getTableColumns(table))as any[])await h.raw.query(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
 }
 repo=await import("../IdcaRepository");engine=await import("../IdcaEngine");
 await repo.getIdcaConfig();await repo.updateIdcaConfig({mode:"simulation",enabled:true,allocatedCapitalUsd:"1000",smartModeEnabled:true,simulationInitialBalanceUsd:"1000",entryUiJson:{entryPolicy:{version:"v2_candidate",reboundVariant:"a1c_combined",confluenceEnforcement:"diagnostic"}}});
 await repo.getSimulationWallet();await repo.updateSimulationWallet({availableBalanceUsd:"1000",usedBalanceUsd:"0",totalOrdersSimulated:0,totalCyclesSimulated:0});
 const hour=3600000,now=Math.floor(Date.now()/hour)*hour,candles=Array.from({length:300},(_,i)=>({time:now-(300-i)*hour,open:100,high:101,low:99,close:100,volume:10}));
 ports.candles.mockResolvedValue(candles);
 ports.series.mockResolvedValue({candles:candles.map(c=>({...c,openTime:c.time,closeTime:c.time+hour,isClosed:true})),gaps:0,source:"kraken",origin:"live",quality:{validity:"valid",ageMs:Date.now()-now,missing:[]}});
 for(const pair of ["BTC/USD","ETH/USD"]){await repo.getAssetConfig(pair);await repo.upsertAssetConfig(pair,{enabled:true,vwapEnabled:false,entryMode:"assisted_entry",requireReboundConfirmation:false,trailingBuyEnabled:false,trailingBuyLevel1ConfigJson:{enabled:false}});engine.__setIdcaOhlcCacheForTest(pair,candles);}
},90000);
afterAll(async()=>{if(h)await h.close();},30000);
describe("P3 actual Engine entry port with durable signal storage",()=>{
 it("recovers a lost callback after a synthetic buy without another order or wallet debit",async()=>{
  const config=await repo.getIdcaConfig(),asset=(await repo.getAssetConfig("BTC/USD"))!;
  const check=await engine.performEntryCheckForTest("BTC/USD",92,config,asset,"simulation");
  expect(check.blockReasons).toEqual([]);expect(check.allowed).toBe(true);
  ports.ack.mockRejectedValueOnce(new Error("P3_SYNTHETIC_LOST_ACK"));
  await expect(engine.checkEntryForTest("BTC/USD",92,config,asset,"simulation")).rejects.toThrow("P3_SYNTHETIC_LOST_ACK");
  const controller=engine.getEngineEntrySignalController("BTC/USD",config,asset,"simulation")!;
  expect((await repo.readEntrySignalState(controller.key))!.snapshot!.pending).toBe(true);
  const before={orders:(await h.raw.query("SELECT * FROM institutional_dca_orders ORDER BY id")).rows,wallet:await repo.getSimulationWallet(),cycles:(await h.raw.query("SELECT * FROM institutional_dca_cycles ORDER BY id")).rows};
  expect(before.orders).toHaveLength(1);expect(before.orders[0].execution_status).toBe("simulated");
  const cold=await engineChildRestore("BTC/USD");expect(cold.realCalls).toBe(0);expect(cold.state).toBeNull();
  clearEntrySignalControllersForTest();await engine.recoverEntrySignals(config);
  expect((await repo.readEntrySignalState(controller.key))!.snapshot).toBeNull();
  await engine.checkEntryForTest("BTC/USD",92,config,asset,"simulation");
  expect((await h.raw.query("SELECT * FROM institutional_dca_orders ORDER BY id")).rows).toEqual(before.orders);
  expect((await h.raw.query("SELECT * FROM institutional_dca_cycles ORDER BY id")).rows).toEqual(before.cycles);
  expect(await repo.getSimulationWallet()).toEqual(before.wallet);expect(ports.send).not.toHaveBeenCalled();
 },45000);
 it("L1 uses the selected effective ladder trigger and restores through the Engine consumer",async()=>{
  const {idcaLadderAtrpService}=await import("../IdcaLadderAtrpService");
  const ladder=idcaLadderAtrpService.createLadderConfig("balanced",50);
  await repo.upsertAssetConfig("ETH/USD",{ladderAtrpEnabled:true,ladderAtrpConfigJson:ladder,trailingBuyLevel1ConfigJson:{enabled:true,triggerLevel:0,triggerMode:"dip_pct",trailingMode:"rebound_pct",trailingValue:0.5,maxWaitMinutes:30,cancelOnRecovery:true,minVolumeCheck:false,confirmWithVwap:false}});
  const config=await repo.getIdcaConfig(),asset=(await repo.getAssetConfig("ETH/USD"))!;
  await engine.evaluatePairForTest("ETH/USD",config,"simulation");
  const c=engine.getEngineEntrySignalController("ETH/USD",config,asset,"simulation")!;
  const state=c.manager.getState("ETH/USD");expect(state?.armed).toBe(true);
  const plan=await idcaLadderAtrpService.calculateLadder("ETH/USD",ladder,undefined,state!.referencePrice);
  expect(state!.activationPrice).toBeCloseTo(plan.levels.find(l=>l.level===0)!.triggerPrice,8);
  expect(state!.referencePrice).toBeCloseTo(plan.marketContext.anchorPrice,8);
  const record=(await repo.readEntrySignalState(c.key))!;expect(record.snapshot!.scope.route).toBe("level_1");expect(record.snapshot!.pending).toBe(false);
  const cold=await engineChildRestore("ETH/USD");expect(cold.realCalls).toBe(0);expect(cold.state).toEqual(state);expect(cold.signalId).toBe(record.snapshot!.signalId);expect(cold.route).toBe("level_1");
  clearEntrySignalControllersForTest();await engine.recoverEntrySignals(config);
  expect(engine.getEngineEntrySignalController("ETH/USD",config,asset,"simulation")!.manager.getState("ETH/USD")).toEqual(state);
  expect((await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE pair='ETH/USD'")).rows[0].n).toBe(0);expect(ports.send).not.toHaveBeenCalled();
 },45000);
 it("VWAP candidate route arms the real manager and restores in a new Engine process",async()=>{
  await repo.upsertAssetConfig("ETH/USD",{vwapEnabled:true,trailingBuyEnabled:true,ladderAtrpEnabled:false,trailingBuyLevel1ConfigJson:{enabled:false}});
  const config=await repo.getIdcaConfig(),asset=(await repo.getAssetConfig("ETH/USD"))!;
  const c=engine.getEngineEntrySignalController("ETH/USD",config,asset,"simulation")!;
  const old=(await repo.readEntrySignalState(c.key))!.snapshot!.signalId;
  await engine.evaluatePairForTest("ETH/USD",config,"simulation");
  expect(c.manager.isArmed("ETH/USD")).toBe(false);
  await engine.evaluatePairForTest("ETH/USD",config,"simulation");
  const state=c.manager.serializeState("ETH/USD");expect(state?.armed).toBe(true);
  const record=(await repo.readEntrySignalState(c.key))!.snapshot!;
  expect(record.scope.route).toBe("vwap_anchor");expect(record.signalId).not.toBe(old);expect(record.pending).toBe(false);
  const cold=await engineChildRestore("ETH/USD");expect(cold.realCalls).toBe(0);expect(cold.state).toEqual(state);expect(cold.route).toBe("vwap_anchor");expect(cold.signalId).toBe(record.signalId);
  expect((await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE pair='ETH/USD'")).rows[0].n).toBe(0);expect(ports.send).not.toHaveBeenCalled();
 },45000);
});

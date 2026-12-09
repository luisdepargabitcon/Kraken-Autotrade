// Actual HTTP GET handlers, real PGlite repository; external side effects
// stubbed. Uses only loopback and the disposable fixture database.
import {describe,it,expect,vi} from "vitest";
import express from "express";
import {sql} from "drizzle-orm";
import type {AddressInfo} from "node:net";
const holder=vi.hoisted(()=>({db:null as any}));
vi.mock("../../../db",()=>({get db(){return holder.db;},pool:{}}));
vi.mock("../IdcaEngine",()=>({}));
vi.mock("../IdcaTelegramNotifier",()=>({}));
vi.mock("../IdcaExitInstructionRepository",()=>({}));
vi.mock("../IdcaExitExecutor",()=>({
 sendInstructionCreatedTelegram:vi.fn(),sendInstructionCancelledTelegram:vi.fn(),executeExitInstruction:vi.fn()
}));
vi.mock("../../serverLogsService",()=>({serverLogsService:{}}));
vi.mock("../IdcaMarketDataHealthService",()=>({checkMarketDataHealth:vi.fn(),computeEntryDataHealth:vi.fn()}));
import {makeIdcaPgliteDb,CANDIDATE_MIGRATIONS_ALL} from "./helpers/idcaPgliteDb";
import * as repo from "../IdcaRepository";
import {registerInstitutionalDcaRoutes} from "../../../routes/institutionalDca.routes";

describe("TANGO S5 actual GET consumers",()=>{
 it("clean persisted flag cannot hide structural/monetary uncertainty in list and detail",async()=>{
   const ctx=await makeIdcaPgliteDb(CANDIDATE_MIGRATIONS_ALL);holder.db=ctx.db;
   // Config table (real DDL shape via Drizzle) for endpoints resolving effective mode.
   const {getTableColumns,getTableName}=await import("drizzle-orm");
   const sch=await import("@shared/schema");
   await ctx.db.execute(sql`CREATE TABLE IF NOT EXISTS institutional_dca_config (id serial primary key)`);
   for(const c of Object.values(getTableColumns(sch.institutionalDcaConfig)) as any[]){
     if(c.name!=="id") await ctx.db.execute(sql.raw(`ALTER TABLE institutional_dca_config ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`));
   }
   await ctx.db.execute(sql`INSERT INTO institutional_dca_config (mode) VALUES ('live')`);
   const app=express();registerInstitutionalDcaRoutes(app);
   const server=app.listen(0,"127.0.0.1");
   try{
     if(!server.listening)await new Promise<void>((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
     const base="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api/institutional-dca";
     const seed=async(status:string,feeSource:string|null)=>{
       const id=Number((await ctx.db.execute(sql`INSERT INTO institutional_dca_cycles
         (pair,mode,status,total_quantity,capital_used_usd,total_cost_basis_usd,avg_entry_price,buy_count)
         VALUES ('BTC/USD','live','active','1','100','100','100',1) RETURNING id`)).rows[0].id);
       await ctx.db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status,gross_base_qty,net_base_qty,fee_source)
         VALUES (${id},'BTC/USD','live','base_buy','buy','100','1','100','0','100','seed',${status},'1','1',${feeSource})`);
       return id;
     };
     const monetary=await seed("filled",null), structural=await seed("execution_unknown_pending_reconciliation","exchange_api");
     const list=await fetch(base+"/cycles?mode=live");
     expect(list.status).toBe(200);
     const items=await list.json() as any[];
     for(const [id,kind] of [[monetary,"monetary"],[structural,"structural"]] as const){
       const detail=await fetch(base+"/cycles/"+id);expect(detail.status).toBe(200);
       const data=await detail.json() as any;
       expect(data.accountingCertainty.status).toBe("uncertain");
       expect(data.accountingCertainty.kind).toBe(kind);
       expect(items.find(c=>c.id===id).accountingCertainty).toEqual(data.accountingCertainty);
     }
     // Informes/métricas: un ciclo CERRADO con flag limpio pero evidencia incierta
     // y PnL aritméticamente calculable NUNCA se agrega como definitivo — queda
     // excluido y expuesto en uncertainCycleIds.
     const closedUncertain=Number((await ctx.db.execute(sql`INSERT INTO institutional_dca_cycles
       (pair,mode,status,total_quantity,capital_used_usd,total_cost_basis_usd,avg_entry_price,buy_count,closed_at,close_reason)
       VALUES ('BTC/USD','live','closed','0','100','100','100',1,now(),'take_profit') RETURNING id`)).rows[0].id);
     await ctx.db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status,gross_base_qty,net_base_qty,fee_source)
       VALUES (${closedUncertain},'BTC/USD','live','base_buy','buy','100','1','100','0','100','seed','execution_unknown_pending_reconciliation','1','1','exchange_api')`);
     await ctx.db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
       VALUES (${closedUncertain},'BTC/USD','live','take_profit','sell','110','1','110','0','110','seed','filled')`);
     const perf=await fetch(base+"/performance?mode=live");
     expect(perf.status).toBe(200);
     const perfData=await perf.json() as any;
     const curve=perfData.curve ?? perfData.equityCurve ?? [];
     // El PnL incierto (positivo calculable) jamás aparece en la curva definitiva.
     expect((curve as any[]).some((p:any)=>Math.abs(Number(p.pnl)-10)<0.5)).toBe(false);
     expect(Array.isArray(perfData.summary?.uncertainCycleIds)).toBe(true);
     expect(perfData.summary.uncertainCycleIds).toContain(closedUncertain);
     const summary=await fetch(base+"/summary?mode=live");
     expect(summary.status).toBe(200);
     // The manual recording endpoint's repository transaction must preserve
     // the existing known holding and cannot claim a fabricated fill.
     const before=await repo.getCycleById(monetary);
     const pending=await repo.recordUnverifiedManualBuy(monetary,{cycleId:monetary,pair:"BTC/USD",mode:"live",orderType:"manual_buy",side:"buy",
       price:"100",quantity:".1",grossValueUsd:"10",feesUsd:".01",netValueUsd:"10.01",triggerReason:"fixture"} as any,"registration-1",before!.updatedAt,ctx.db);
     expect(pending.cycle.totalQuantity).toBe(before!.totalQuantity);
     expect(pending.cycle.capitalUsedUsd).toBe(before!.capitalUsedUsd);
     expect(pending.order.fillIdsJson).toBeNull();
     expect(pending.order.executionStatus).toBe("execution_unknown_pending_reconciliation");
   }finally{
     await new Promise<void>(resolve=>server.close(()=>resolve()));await ctx.pg.close();holder.db=null;
   }
 });
});

// TANGO — integración operativa del verificador manual: POST real al endpoint
// /manual-buys/verify sobre la app express real con repositorio PGlite real.
// El venue de producción (createRevolutXVenuePort) se alimenta de
// ExchangeFactory.getExecutionVenue — aquí simulado (exigido: venue simulado),
// con la forma REAL de fills Revolut X. Acredita: el endpoint promueve con
// evidencia terminal auténtica y mantiene pendiente sin ella.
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

// Venue simulado inyectado en la factoría — la ruta de producción construye su
// venue real con createRevolutXVenuePort que delega exactamente aquí.
const venueState=vi.hoisted(()=>({fillsByOrder:new Map<string,any[]>(),statusByOrder:new Map<string,string>()}));
vi.mock("../../exchanges/ExchangeFactory",()=>({
  ExchangeFactory:{
    getExecutionVenue:vi.fn(()=>({
      getOrder:vi.fn(async (id:string)=>({id,status:venueState.statusByOrder.get(id)??"OPEN",symbol:"BTC-USD",side:"buy",
        filledSize:id==="ext-good"?.5:.25,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total"})),
      getFills:vi.fn(async (p:any)=>venueState.fillsByOrder.get(String(p.orderId))??[]),
      placeOrder:vi.fn(),createOrder:vi.fn(),
    })),
    getTradingExchange:vi.fn(()=>({placeOrder:vi.fn(),createOrder:vi.fn()})),
    getDataExchange:vi.fn(()=>({isInitialized:()=>false})),
    getDataExchangeType:vi.fn(()=>"kraken"),
  },
}));

import {makeIdcaPgliteDb,CANDIDATE_MIGRATIONS_ALL} from "./helpers/idcaPgliteDb";
import {recordUnverifiedManualBuy} from "../IdcaRepository";
import {registerInstitutionalDcaRoutes} from "../../../routes/institutionalDca.routes";

function revolutFill(fid:string,orderId:string,qty:number,price:number,fee:number,feeAsset:string){
  return {
    fill_id:fid,order_id:orderId,symbol:"BTC-USD",side:"buy",
    price,quantity:qty,fee,fee_asset:feeAsset,fee_evidence:"venue_amount",
    created_at:new Date().toISOString(),
  };
}

describe("TANGO integración operativa: POST /manual-buys/verify endpoint real",()=>{
  it("promueve con evidencia terminal auténtica y mantiene pendiente la no verificable — end-to-end HTTP",async()=>{
    const ctx=await makeIdcaPgliteDb(CANDIDATE_MIGRATIONS_ALL);holder.db=ctx.db;
    const db=ctx.db;
    // Ciclo live real con posición previa.
    const cid=Number((await db.execute(sql`INSERT INTO institutional_dca_cycles
      (pair,mode,status,total_quantity,capital_used_usd,total_cost_basis_usd,avg_entry_price,buy_count)
      VALUES ('BTC/USD','live','active','1','100000','100000','100000',1) RETURNING id`)).rows[0].id);
    const regData=(q:number,p:number,ext?:string)=>({
      cycleId:cid,pair:"BTC/USD",mode:"live",orderType:"manual_buy",side:"buy",
      price:p.toFixed(8),quantity:q.toFixed(8),
      grossValueUsd:(q*p).toFixed(8),feesUsd:"0",slippageUsd:"0",netValueUsd:(q*p).toFixed(8),
      triggerReason:"test",humanReason:"test",executionStatus:"filled",
      exchangeOrderId:ext,rawExchangeResponseJson:{manualEntry:true,exchange:"revolut_x"},
    } as any);
    // Dos registros pendientes: uno verificable (ext-good), uno sin evidencia (ext-none).
    const good=await recordUnverifiedManualBuy(cid,regData(0.5,100000,"ext-good"),`reg-good-${cid}-${Date.now()}`,null);
    const none=await recordUnverifiedManualBuy(cid,regData(0.25,100000,"ext-none"),`reg-none-${cid}-${Date.now()}`,null);
    // Venue simulado: ext-good terminal con fills auténticos; ext-none terminal SIN fills.
    venueState.statusByOrder.set("ext-good","FILLED");
    venueState.statusByOrder.set("ext-none","FILLED");
    venueState.fillsByOrder.set("ext-good",[
      revolutFill("op-vf-1","ext-good",0.3,100000,3,"USD"),
      revolutFill("op-vf-2","ext-good",0.2,100000,0.000002,"BTC"),
    ]);
    const app=express();registerInstitutionalDcaRoutes(app);
    const server=app.listen(0,"127.0.0.1");
    try{
      if(!server.listening)await new Promise<void>((resolve,reject)=>{server.once("listening",resolve);server.once("error",reject);});
      const base="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api/institutional-dca";
      const res=await fetch(base+"/manual-buys/verify",{method:"POST"});
      expect(res.status).toBe(200);
      const summary=await res.json() as any;
      expect(summary.promoted).toContain(good.order.id);
      expect(summary.stillPending).toContain(none.order.id);
      // Contabilidad real aplicada exactamente una vez: qty=1+0.499998, cost=100000+50003.
      const cyc=(await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cid}`)).rows[0] as any;
      expect(Number(cyc.total_quantity)).toBeCloseTo(1.499998,6);
      expect(Number(cyc.capital_used_usd)).toBeCloseTo(150003,2);
      // El registro sin evidencia sigue pendiente y la incertidumbre se mantiene.
      const pendingRow=(await db.execute(sql`SELECT execution_status FROM institutional_dca_orders WHERE id=${none.order.id}`)).rows[0] as any;
      expect(pendingRow.execution_status).toBe("execution_unknown_pending_reconciliation");
      expect(String(cyc.reconciliation_status??"")).not.toBe("reconciled");
      // La orden promovida tiene ids venue auténticos, jamás sintéticos.
      const goodRow=(await db.execute(sql`SELECT fill_ids_json FROM institutional_dca_orders WHERE id=${good.order.id}`)).rows[0] as any;
      const ids=JSON.parse(goodRow.fill_ids_json);
      expect([...ids].sort()).toEqual(["op-vf-1","op-vf-2"]);
    }finally{
      server.close();
      await ctx.pg.close?.();
    }
  },120_000);
});

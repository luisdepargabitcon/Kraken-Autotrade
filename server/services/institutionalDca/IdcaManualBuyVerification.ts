/** Manual registration verification: read-only venue evidence, then one
 * transactional repository promotion. No order placement or amount matching. */
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { promoteVerifiedManualBuy } from "./IdcaRepository";
import { verifyManualVenueEvidence, isManualRevolutRegistration } from "./IdcaP0ManualEvidence";
export interface ManualVerificationVenuePort {
  getFills: (params: { orderId: string; symbol?: string; limit?: number; strict?: boolean }) => Promise<any[]>;
  getOrder: (id: string) => Promise<any>;
}
export interface ManualVerificationSummary {
  scanned: number;
  promoted: number[];
  stillPending: number[];
  unverifiable: number[];
  errors: Array<{ orderId: number; error: string }>;
}
export async function verifyPendingManualBuys(
  venue: ManualVerificationVenuePort,
  opts: { cycleId?: number; dbInstance?: any } = {},
): Promise<ManualVerificationSummary> {
  const dbi=opts.dbInstance ?? db;
  const summary: ManualVerificationSummary={scanned:0,promoted:[],stillPending:[],unverifiable:[],errors:[]};
  const rows=(await dbi.execute(sql`SELECT id,cycle_id,pair,quantity,exchange_order_id,raw_exchange_response_json
    FROM institutional_dca_orders WHERE mode='live' AND execution_status='execution_unknown_pending_reconciliation'
    AND order_type='manual_buy' AND side='buy'
    ${opts.cycleId != null ? sql`AND cycle_id=${opts.cycleId}` : sql``} ORDER BY id`)).rows ?? [];
  for(const row of rows as any[]){
    summary.scanned++;
    const orderId=Number(row.id);
    try {
      const ext=row.exchange_order_id;
      const raw=typeof row.raw_exchange_response_json==="string" ? JSON.parse(row.raw_exchange_response_json) : row.raw_exchange_response_json;
      if(typeof ext!=="string" || !ext || ext!==ext.trim() || !isManualRevolutRegistration(raw?.exchange)){
        summary.unverifiable.push(orderId);continue;
      }
      if(typeof venue.getOrder!=="function"){summary.stillPending.push(orderId);continue;}
      let venueEvidence,delta;
      try{
        const order=await venue.getOrder(ext);
        const fills=await venue.getFills({orderId:ext,symbol:row.pair,limit:100,strict:true});
        venueEvidence={order,fills};
        delta=verifyManualVenueEvidence(row.pair,ext,row.quantity,venueEvidence);
      }catch{summary.stillPending.push(orderId);continue;}
      const result=await promoteVerifiedManualBuy(Number(row.cycle_id),orderId,
        {...delta,exchangeOrderId:ext,venueEvidence},{dbInstance:dbi});
      if(result.promoted)summary.promoted.push(orderId);
      else if(!result.replayed)summary.stillPending.push(orderId);
    }catch(e:any){summary.errors.push({orderId,error:String(e?.message??e)});}
  }
  return summary;
}

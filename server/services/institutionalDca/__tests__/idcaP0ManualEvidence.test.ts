import {describe,it,expect,vi} from "vitest";
import {verifyManualVenueEvidence,assertManualDeltaMatches,mergeManualReasons} from "../IdcaP0ManualEvidence";
import {readStrictVenueFillId,RevolutXService} from "../../exchanges/RevolutXService";
const order={id:"o1",symbol:"BTC-USD",side:"buy",status:"FILLED",filledSize:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total"};
const f={fill_id:"f1",order_id:"o1",symbol:"BTC-USD",side:"buy",quantity:.5,price:100,fee:.25,fee_asset:"USD",fee_evidence:"venue_amount"};
const verify=(o:any=order,fs:any[]=[f])=>verifyManualVenueEvidence("BTC/USD","o1",.5,{order:o,fills:fs});
describe("TANGO exact manual evidence boundary",()=>{
 it("verified complete venue order",()=>{expect(verify()).toMatchObject({grossQty:.5,netQty:.5,costUsd:50.25,feesUsd:.25,fillIds:["f1"]});});
 it("partial or fabricated total / wrong order metadata fails",()=>{
   for(const o of [null,{...order,status:"OPEN"},{...order,filledSize:1},{...order,filledSize:null},{...order,filledSizeEvidence:"derived_or_missing"},{...order,orderIdEvidence:"request_fallback"},{...order,id:"other"},{...order,symbol:"ETH-USD"},{...order,side:"sell"}]) expect(()=>verify(o)).toThrow();
 });
 it("invalid fee cannot become zero",()=>{
   for(const fee of [null,undefined,""," ",NaN,Infinity,false,"0junk"])expect(()=>verify(order,[{...f,fee}])).toThrow();
   expect(()=>verify(order,[{...f,fee_asset:"EUR"}])).toThrow();
   expect(verify(order,[{...f,fee:0}]).feesUsd).toBe(0);
 });
 it("duplicate/malformed target fill invalidates all evidence",()=>{
   for(const fs of [[f,f],[{...f,fill_id:" f1"}],[{...f,fill_id:""}],[{...f,fill_id:"manualreg:x"}],[{...f,side:"sell"}],[{...f,symbol:"ETH-USD"}],[{...f,quantity:"0.5x"}]])expect(()=>verify(order,fs)).toThrow();
   expect(verify(order,[f,{...f,fill_id:"foreign",order_id:"another"}]).fillIds).toEqual(["f1"]);
 });
 it("strict adapter accepts authentic identity only",()=>{
   expect(readStrictVenueFillId(undefined,"venue-123")).toBe("venue-123");
   expect(()=>readStrictVenueFillId(undefined,null,""," "," manual ","manualreg:x")).toThrow();
 });
 it("arbitrary aggregate and duplicate ids rejected",()=>{
   const d=verify();
   expect(()=>assertManualDeltaMatches(d,{...d,costUsd:51})).toThrow();
   expect(()=>assertManualDeltaMatches(d,{...d,fillIds:["f1","f1"]})).toThrow();
   expect(()=>assertManualDeltaMatches(d,d)).not.toThrow();
 });
 it("unrelated uncertainty preserved at registration",()=>{
   expect(mergeManualReasons("adjustment_pending_review:4","accounting_uncertain","manual_registration_unverified:5")).toBe("adjustment_pending_review:4; manual_registration_unverified:5");
   expect(mergeManualReasons(null,"accounting_uncertain","manual_registration_unverified:5")).toContain("cycle_marked_accounting_uncertain");
 });
});

describe("actual Revolut X adapter with mocked authenticated HTTP",()=>{
 it("strict getFills refuses synthetic fallback; non-strict remains compatible",async()=>{
   const service=RevolutXService.getInstance() as any;
   const prior=service.initialized;service.initialized=true;
   const raw={order_id:"o1",symbol:"BTC-USD",side:"buy",quantity:"0.5",price:"100",fee:"0.25",fee_currency:"USD",created_at:"2026-01-01T00:00:00Z"};
   const request=vi.spyOn(service,"signedFetch").mockImplementation(async()=>({ok:true,status:200,json:async()=>[raw]}));
   try{
     await expect(service.getFills({symbol:"BTC/USD",orderId:"o1",strict:true})).rejects.toThrow(/STRICT_FILL_IDENTITY_MISSING/);
     const legacy=await service.getFills({symbol:"BTC/USD",orderId:"o1",strict:false});
     expect(legacy[0].fill_id).toBe("2026-01-01T00:00:00Z-100");
     request.mockImplementation(async()=>({ok:true,status:200,json:async()=>[{...raw,id:"real-fill"}]}));
     const strict=await service.getFills({symbol:"BTC/USD",orderId:"o1",strict:true});
     expect(strict[0]).toMatchObject({fill_id:"real-fill",fee:.25,fee_evidence:"venue_amount"});
   }finally{request.mockRestore();service.initialized=prior;}
 });
 it("getOrder labels explicit totals separately from derived/fallback evidence",async()=>{
   const service=RevolutXService.getInstance() as any;
   const prior=service.initialized;service.initialized=true;
   const request=vi.spyOn(service,"signedFetch").mockImplementation(async()=>({ok:true,status:200,json:async()=>({id:"o1",symbol:"BTC-USD",side:"buy",status:"FILLED",filled_size:"0.5"})}));
   try{
     expect(await service.getOrder("o1")).toMatchObject({id:"o1",filledSize:.5,filledSizeEvidence:"venue_total",orderIdEvidence:"venue_id"});
     request.mockImplementation(async()=>({ok:true,status:200,json:async()=>({symbol:"BTC-USD",side:"buy",status:"FILLED",fills:[{quantity:.5,price:100}]})}));
     expect(await service.getOrder("o1")).toMatchObject({filledSize:.5,filledSizeEvidence:"derived_or_missing",orderIdEvidence:"request_fallback"});
   }finally{request.mockRestore();service.initialized=prior;}
 });
});

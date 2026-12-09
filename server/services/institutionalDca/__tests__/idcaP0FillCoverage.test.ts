import {describe,it,expect} from "vitest";
import {partitionBuyCoverage} from "../IdcaP0FillCoverage";
const ev=[{id:"f1",qty:0.3,price:100,fee:0.15,feeAsset:"USD",feeEvidence:"venue_amount"},
 {id:"f2",qty:0.2,price:100,fee:0.10,feeAsset:"USD",feeEvidence:"venue_amount"}];
const first={id:1,side:"buy",quantity:"0.3",gross_base_qty:"0.3",net_base_qty:"0.3",price:"100",
 gross_value_usd:"30",fees_usd:"0.15",net_value_usd:"30.15",fill_ids_json:'["f1"]'};
describe("exact fill partition",()=>{
 it("a covered fill is excluded from new claims",()=>{
   const p=partitionBuyCoverage("BTC/USD",[first],ev,["f1","f2"],[],false);
   expect(p.coveredIds).toEqual(["f1"]);expect(p.remainingIds).toEqual(["f2"]);
 });
 it("same amounts cannot adopt a different fill identity",()=>{
   expect(()=>partitionBuyCoverage("BTC/USD",[{...first,fill_ids_json:'["f2"]'}],ev,["f1","f2"],[],false)).toThrow();
 });
 it("no duplicate fill in two covering rows",()=>{
   expect(()=>partitionBuyCoverage("BTC/USD",[first,{...first,id:2}],ev,["f1","f2"],[],false)).toThrow();
 });
 it("no inference for missing partial identity",()=>{
   expect(()=>partitionBuyCoverage("BTC/USD",[{...first,fill_ids_json:null}],ev,["f1","f2"],[],false)).toThrow();
 });
 it("one exact legacy row may claim the full corroborated order only",()=>{
   const all={...first,quantity:"0.5",gross_base_qty:"0.5",net_base_qty:"0.5",gross_value_usd:"50",fees_usd:"0.25",net_value_usd:"50.25",fill_ids_json:null};
   expect(partitionBuyCoverage("BTC/USD",[all],ev,["f1","f2"],[],true).assignments).toEqual([{rowId:1,ids:["f1","f2"],needsStamp:true}]);
 });
});

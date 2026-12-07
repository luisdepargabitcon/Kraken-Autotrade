import React from "react";
import {beforeEach,describe,it,expect} from "vitest";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import {AdaptiveTab,CycleDetailRow,ConfigTab,DynamicDistancePanel} from "../source/InstitutionalDca.test-export";
import {EjecucionTab} from "../source/EjecucionTab";
import {calls,fixture,configSave,prohibitedMutation} from "../support/hooks";

beforeEach(()=>{
 for(const fn of Object.values(calls))fn.mockClear();
 configSave.mockClear();prohibitedMutation.mockClear();
 fixture.config={id:1,executionFeesJson:{exchange:"revolut_x",makerFeePct:0,takerFeePct:0}};
 fixture.configError=null;
 fixture.assets=[{pair:"BTC/USD",enabled:true,takeProfitPct:"4",breakevenEnabled:true,dynamicTakeProfit:true,cooldownMinutesBetweenBuys:30}];
});
describe("DIAGNOSTIC — actual page module, only internal exports added",()=>{
 it("Adaptive Salidas: one save invokes child and parent mutation twice",async()=>{
  render(<AdaptiveTab externalSubTab="salidas" externalPair="BTC/USD"/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración de Salidas"}));
  await waitFor(()=>expect(calls.asset).toHaveBeenCalledTimes(2));
  expect(calls.asset.mock.calls[0][0]).toMatchObject({pair:"BTC/USD",takeProfitPct:"4",breakevenEnabled:true,dynamicTakeProfit:true});
  expect(calls.asset.mock.calls[1][0]).toMatchObject({pair:"BTC/USD",takeProfitPct:4,breakEvenEnabled:true,dynamicTpEnabled:true});
 });
 it("Adaptive Avanzado: one save invokes child and parent mutation twice",async()=>{
  render(<AdaptiveTab externalSubTab="avanzado" externalPair="BTC/USD"/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración Avanzada"}));
  await waitFor(()=>expect(calls.asset).toHaveBeenCalledTimes(2));
  expect(calls.asset.mock.calls[0][0]).toEqual(calls.asset.mock.calls[1][0]);
 });
 it("DynamicDistancePanel: two edits before refetch send stale whole JSON",()=>{
  const payloads:any[]=[];
  render(<DynamicDistancePanel label="BTC" config={{mode:"dynamic_hybrid",aggressiveness:50,atrMultiplier:1}} defaults={{minDistancePct:1.3,maxDistancePct:25,feeFloorPct:0.8}} onSave={p=>payloads.push(p)}/>);
  const sliders=screen.getAllByRole("slider");
  fireEvent.change(sliders[0],{target:{value:"80"}});
  fireEvent.change(sliders[1],{target:{value:"2"}});
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toMatchObject({aggressiveness:80,atrMultiplier:1});
  expect(payloads[1]).toMatchObject({aggressiveness:50,atrMultiplier:2});
 });
 it("CycleDetailRow: opening manual close mounts two confirmations, no mutation",()=>{
  render(<CycleDetailRow cycle={{id:999,pair:"BTC/USD",mode:"simulation",status:"active",buyCount:1,totalQuantity:"0.01",currentPrice:"60000",avgEntryPrice:"59000",capitalUsedUsd:"590",startedAt:"2026-12-01T00:00:00Z"}}/>);
  fireEvent.click(screen.getByText("BTC/USD",{exact:true}));
  fireEvent.click(screen.getByRole("button",{name:"Cerrar posición",exact:true}));
  expect(screen.getAllByRole("heading",{name:"Cerrar posición manualmente"})).toHaveLength(2);
  expect(prohibitedMutation).not.toHaveBeenCalled();
 });
 it("ConfigTab: failed configuration query remains labelled loading",()=>{
  fixture.config=undefined;fixture.configError=new Error("unauthorized fixture");
  render(<ConfigTab configSubTab="general" setConfigSubTab={()=>{}}/>);
  expect(screen.getByText("Cargando...")).toBeTruthy();
  expect(screen.queryByText(/unauthorized/)).toBeNull();
 });
 it("EjecucionTab: zero taker fee becomes 0.09 in save payload",async()=>{
  render(<EjecucionTab pair="BTC/USD" assetConfig={fixture.assets[0]} onConfigUpdate={()=>{}}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar costes Revolut X"}));
  await waitFor(()=>expect(configSave).toHaveBeenCalledTimes(1));
  expect(configSave.mock.calls[0][0]).toMatchObject({executionFeesJson:{takerFeePct:0.09}});
 });
});

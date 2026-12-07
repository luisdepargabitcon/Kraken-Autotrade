import React from "react";
import {describe,it,expect,beforeEach} from "vitest";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import {SalidasTab} from "../source/SalidasTab";
import {AvanzadoTab} from "../source/AvanzadoTab";
import {EntradasTab} from "../source/EntradasTab";
import {calls} from "../support/hooks";
beforeEach(()=>{for(const spy of Object.values(calls))spy.mockClear();});
const noop=()=>{};
const asset=(pair:string,tp:string,cooldown:number,tb:number,coverage:number)=>({
 pair,takeProfitPct:tp,breakevenEnabled:true,dynamicTakeProfit:true,cooldownMinutesBetweenBuys:cooldown,
 ladderAtrpEnabled:true,ladderAtrpConfigJson:{profile:"aggressive",sliderIntensity:80,depthMode:"deep",targetCoveragePct:coverage},
 trailingBuyLevel1ConfigJson:{enabled:true,triggerLevel:1,trailingMode:"rebound_pct",trailingValue:tb}
});
const btc=asset("BTC/USD","4",30,0.3,8),eth=asset("ETH/USD","5.5",90,0.9,16);
describe("DIAGNOSTIC — actual IDCA component modules, boundary hooks replaced",()=>{
 it("Salidas: BTC to ETH without key sends BTC takeProfitPct to ETH",async()=>{
  const {rerender}=render(<SalidasTab pair={btc.pair} assetConfig={btc} onConfigUpdate={noop}/>);
  rerender(<SalidasTab pair={eth.pair} assetConfig={eth} onConfigUpdate={noop}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración de Salidas"}));
  await waitFor(()=>expect(calls.asset).toHaveBeenCalledTimes(1));
  expect(calls.asset.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",takeProfitPct:process.env.AUDIT_NEGATIVE==="1"?"5.5":"4"});
 });
 it("Salidas control: keyed remount sends ETH value",async()=>{
  const {rerender}=render(<SalidasTab key={btc.pair} pair={btc.pair} assetConfig={btc} onConfigUpdate={noop}/>);
  rerender(<SalidasTab key={eth.pair} pair={eth.pair} assetConfig={eth} onConfigUpdate={noop}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración de Salidas"}));
  await waitFor(()=>expect(calls.asset).toHaveBeenCalledTimes(1));
  expect(calls.asset.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",takeProfitPct:"5.5"});
 });
 it("Avanzado: BTC to ETH without key sends BTC cooldown to ETH",async()=>{
  const {rerender}=render(<AvanzadoTab pair={btc.pair} assetConfig={btc} onConfigUpdate={noop}/>);
  rerender(<AvanzadoTab pair={eth.pair} assetConfig={eth} onConfigUpdate={noop}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración Avanzada"}));
  await waitFor(()=>expect(calls.asset).toHaveBeenCalledTimes(1));
  expect(calls.asset.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",cooldownMinutesBetweenBuys:30});
 });
 it("Avanzado control: keyed remount sends ETH cooldown",async()=>{
  const {rerender}=render(<AvanzadoTab key={btc.pair} pair={btc.pair} assetConfig={btc} onConfigUpdate={noop}/>);
  rerender(<AvanzadoTab key={eth.pair} pair={eth.pair} assetConfig={eth} onConfigUpdate={noop}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración Avanzada"}));
  await waitFor(()=>expect(calls.asset).toHaveBeenCalledTimes(1));
  expect(calls.asset.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",cooldownMinutesBetweenBuys:90});
 });
 it("Entradas: initial save replaces persisted aggressive/80 profile with balanced/50",()=>{
  render(<EntradasTab pair={btc.pair} assetConfig={btc as any}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración",exact:true}));
  expect(calls.ladder).toHaveBeenCalledTimes(1);
  expect(calls.ladder.mock.calls[0][0]).toMatchObject({pair:"BTC/USD",config:{profile:"balanced",sliderIntensity:50}});
 });
 it("Entradas: BTC to ETH sends BTC trailing and ladder coverage to ETH",()=>{
  const {rerender}=render(<EntradasTab pair={btc.pair} assetConfig={btc as any}/>);
  rerender(<EntradasTab pair={eth.pair} assetConfig={eth as any}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Trailing Buy"}));
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración",exact:true}));
  expect(calls.trailing.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",config:{trailingValue:0.3}});
  expect(calls.ladder.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",config:{targetCoveragePct:8}});
 });
 it("Entradas control: keyed remount restores ETH trailing and coverage",()=>{
  const {rerender}=render(<EntradasTab key={btc.pair} pair={btc.pair} assetConfig={btc as any}/>);
  rerender(<EntradasTab key={eth.pair} pair={eth.pair} assetConfig={eth as any}/>);
  fireEvent.click(screen.getByRole("button",{name:"Guardar Trailing Buy"}));
  fireEvent.click(screen.getByRole("button",{name:"Guardar Configuración",exact:true}));
  expect(calls.trailing.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",config:{trailingValue:0.9}});
  expect(calls.ladder.mock.calls[0][0]).toMatchObject({pair:"ETH/USD",config:{targetCoveragePct:16}});
 });
});

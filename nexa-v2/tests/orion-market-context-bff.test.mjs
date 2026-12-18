// TANGO 7361956780 — E2E real: cliente API → BFF (ambas variantes) → upstream Express.
// Verifica que /api/orion/v1/market/context/:pair con par codificado %2F llega
// al upstream decodificado (BTC/USD), que la sesión es obligatoria, que las
// rutas no autorizadas siguen bloqueadas y que el par solo admite /USD.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createReadOnlyServer as createDeployed} from '../../deploy/orion/read-only-server.orion-readonly.mjs';
import {createReadOnlyServer as createNexaV2} from '../bff/read-only-server.mjs';

const bootstrap='a'.repeat(64);
const keypair=()=>crypto.webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const b64=v=>Buffer.from(v).toString('base64');
function start(app){
  return new Promise(resolve=>{
    const s=app.listen(0,'127.0.0.1',()=>resolve({server:s,base:'http://127.0.0.1:'+s.address().port}));
  });
}
const stop=s=>new Promise((resolve,reject)=>s.close(err=>err?reject(err):resolve()));
const POST=(base,p,b,h={})=>fetch(base+p,{method:'POST',
  headers:{'Content-Type':'application/json',...h},body:JSON.stringify(b)});

// Upstream mínimo que reproduce la ruta real del backend:
// app.get('/api/orion/v1/market/context/:pair') con validación "X/USD".
function upstreamApp(){
  const app=express();
  const seen=[];
  app.get('/api/orion/v1/market/context/:pair',(req,res)=>{
    seen.push(req.params.pair);
    if(!/^[A-Z0-9]{1,12}\/USD$/.test(req.params.pair))
      return res.status(400).json({error:'invalid_pair'});
    res.json({pair:req.params.pair,evaluation:{status:'ok',reason:null},zone:{segment:'equilibrio',segmentIndex:2,markerPct:50,score:0,momentumPct:0}});
  });
  app.get('/api/orion/v1/market/(ticker|candles)/:pair',(req,res)=>{
    seen.push('ticker_candles:'+req.params.pair);
    res.json({ok:true});
  });
  return {app,seen};
}

async function enrollAndSession(base,key){
  const issue=await POST(base,'/api/v2/pair/issue',{roles:['read']},{'X-Bootstrap-Code':bootstrap});
  assert.equal(issue.status,200);
  const {code}=await issue.json();
  const publicKey=b64(await crypto.webcrypto.subtle.exportKey('spki',key.publicKey));
  const deviceId=crypto.randomUUID();
  const redeemed=await POST(base,'/api/v2/pair/redeem',{deviceId,publicKey,code,platform:'android',label:'E2E'});
  assert.equal(redeemed.status,200);
  const chall=await POST(base,'/api/v2/session/challenge',{deviceId});
  const {nonce}=await chall.json();
  const signature=b64(await crypto.webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},
    key.privateKey,new TextEncoder().encode(nonce)));
  const sess=await POST(base,'/api/v2/session/redeem',{deviceId,nonce,signature});
  assert.equal(sess.status,200);
  const {token}=await sess.json();
  return {'Authorization':'Bearer '+token};
}

for(const [name,create] of [['deploy/orion-readonly',createDeployed],['nexa-v2',createNexaV2]]){
  test(`${name}: market/context llega al upstream con sesión; sin sesión 401; prohibidas 403/405`,async(t)=>{
    const dir=await mkdtemp(path.join(os.tmpdir(),'nexa-bff-ctx-'));
    t.after(async()=>{await rm(dir,{recursive:true,force:true});});
    const {app:upApp,seen}=upstreamApp();
    const up=await start(upApp);
    t.after(async()=>{await stop(up.server);});
    const upstreamOrigin='http://127.0.0.1:'+up.server.address().port;
    const gate=await create({upstream:upstreamOrigin,stateDir:dir,
      bootstrapCode:bootstrap,allowedOrigins:'https://localhost'});
    const {server,base}=await start(gate.app);
    t.after(async()=>{if(server.listening)await stop(server);});

    // Sin sesión → 401 antes de tocar upstream.
    const noAuth=await fetch(base+'/api/orion/v1/market/context/BTC%2FUSD');
    assert.equal(noAuth.status,401);
    assert.equal(seen.length,0);

    const key=await keypair();
    const headers=await enrollAndSession(base,key);

    // BTC y ETH codificados llegan decodificados al upstream.
    for(const pair of ['BTC%2FUSD','ETH%2FUSD']){
      const r=await fetch(`${base}/api/orion/v1/market/context/${pair}?timeframe=1h`,{headers});
      assert.equal(r.status,200,pair);
      const body=await r.json();
      assert.equal(body.pair,pair.replace('%2F','/'));
      assert.equal(body.evaluation.status,'ok');
    }
    assert.deepEqual(seen,['BTC/USD','ETH/USD']);

    // Par no /USD o ruta hermana no autorizada → 403, sin upstream.
    const before=seen.length;
    for(const bad of [
      '/api/orion/v1/market/context/BTC%2FEUR',
      '/api/orion/v1/market/context/BTC%2FUSD%2FEXTRA',
      '/api/orion/v1/market/orderbook/BTC%2FUSD',
      '/api/orion/v1/market/context/',
      '/api/config/api',
      '/api/orion/v1/idca/cycles/1/exit-instructions/extra',
    ]){
      const r=await fetch(base+bad,{headers});
      assert.equal(r.status,403,bad);
    }
    assert.equal(seen.length,before,'ninguna ruta prohibida alcanzó upstream');

    // Escritura sobre la ruta permitida → 405 read_only.
    const write=await POST(base,'/api/orion/v1/market/context/BTC%2FUSD',{x:1},headers);
    assert.equal(write.status,405);
    assert.equal(seen.length,before);

    // Doble codificación: la forma coincide con la allowlist pero el upstream
    // decodifica una sola vez y rechaza el par con 400 invalid_pair.
    const dbl=await fetch(base+'/api/orion/v1/market/context/BTC%252FUSD',{headers});
    assert.equal(dbl.status,400);

    // ticker/candles siguen funcionando (regresión de la misma allowlist).
    const tick=await fetch(base+'/api/orion/v1/market/ticker/BTC%2FUSD',{headers});
    assert.equal(tick.status,200);
    assert.ok(seen.at(-1).startsWith('ticker_candles:'));
  });
}

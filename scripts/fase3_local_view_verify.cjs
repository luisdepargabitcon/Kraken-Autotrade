#!/usr/bin/env node
// Verificación E1 (orden 8013600848 §E1.8) sobre la vista QA local lanzada
// por qa_local_view.cjs. Chrome limpio vía puppeteer-core (solo lanzar y
// observar — PROHIBIDO evaluateOnNewDocument / siembra por CDP; la sesión la
// inyecta el proxy de qa_stg_access.cjs). Evidencia SIN tokens en
// AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE3/.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const BASE = process.env.QA_VIEW_URL || "http://127.0.0.1:3020";
const OUT_DIR = path.resolve("AUDITORIAS/TANGO_7457906744/INTEGRAL_TRIAL/FASE3");
const PPTR = process.env.QA_PPTR_MODULES || "C:/Users/JSLUI/AppData/Local/Temp/qa-pptr/node_modules";
const CHROME = process.env.QA_CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const ROUTES = ["/", "/dca", "/spot", "/grid-isolated", "/ama", "/fiscal", "/wallet",
  "/monitor", "/backups", "/settings", "/notifications", "/integrations", "/trading"];

const ev = { startedAt: new Date().toISOString(), base: BASE, routes: {}, pageerrors: [], consoleErrors: [],
  apiResponses: {}, mutations: [], renewals: [], bannerMisses: [], reloads: 0, result: "FAIL" };
const apiHit = (u, s) => { try { const p = new URL(u).pathname; (ev.apiResponses[p] ||= new Set()).add(s); } catch {} };

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const puppeteer = require(path.join(PPTR, "puppeteer-core"));
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: "new",
    args: ["--no-first-run", "--disable-extensions", "--window-size=1400,900"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on("pageerror", e => ev.pageerrors.push({ route: page.url(), msg: String(e).slice(0, 300) }));
  page.on("console", m => { if (m.type() === "error") ev.consoleErrors.push({ route: page.url(), msg: m.text().slice(0, 250) }); });
  page.on("response", r => { if (r.url().includes("/api/")) apiHit(r.url(), r.status()); });

  const state = () => page.evaluate(() => ({
    banner: !!document.body.innerText.match(/SOLO LECTURA/i),
    gate: !!document.body.innerText.match(/Vincular este dispositivo/i),
    authed: !!sessionStorage.getItem("nexa.authv2.session"),
    title: document.title.slice(0, 80),
  }));

  // 1) 13 rutas con sesión inyectada por el proxy.
  for (const r of ROUTES) {
    try {
      await page.goto(BASE + r, { waitUntil: "domcontentloaded", timeout: 45000 });
      await new Promise(s => setTimeout(s, 2500));
      const st = await state();
      ev.routes[r] = { ok: true, banner: st.banner, authed: st.authed, gate: st.gate };
      if (!st.banner) ev.bannerMisses.push(r);
      if (["/", "/dca", "/fiscal", "/settings"].includes(r))
        await page.screenshot({ path: path.join(OUT_DIR, `fase3_local_view${r === "/" ? "_home" : r.replace(/\//g, "_")}.png`) });
    } catch (e) { ev.routes[r] = { ok: false, error: String(e).slice(0, 200) }; }
  }

  // 2) Dos recargas reales — la sesión debe persistir (proxy reinyecta).
  for (let i = 0; i < 2; i++) {
    await page.reload({ waitUntil: "domcontentloaded" });
    await new Promise(s => setTimeout(s, 2000));
    ev.reloads++;
    const st = await state();
    if (!st.authed || st.gate) { ev.pageerrors.push({ route: "reload" + i, msg: "sesión perdida tras recarga" }); }
  }

  // 3) Mutaciones → 403 (lectura del storage = observación, no siembra).
  const muts = await page.evaluate(async () => {
    const s = JSON.parse(sessionStorage.getItem("nexa.authv2.session") || "null");
    const h = s ? { authorization: "Bearer " + s.token, "content-type": "application/json", "x-nexa-csrf": s.csrf } : { "content-type": "application/json" };
    const out = [];
    for (const [m, u] of [["POST", "/api/grid-isolated/config"], ["POST", "/api/trading/start"], ["PUT", "/api/settings"], ["DELETE", "/api/institutional-dca/config"]]) {
      try { const r = await fetch(u, { method: m, headers: h, body: "{}" }); out.push({ m, u, status: r.status }); }
      catch (e) { out.push({ m, u, status: "ERR:" + String(e).slice(0, 60) }); }
    }
    return out;
  });
  ev.mutations = muts;

  // 4) Renovación: `renew` fuerza nueva sesión + rewrite del fichero → la UI sigue autenticada.
  const before = JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA || require("os").tmpdir(), "nexa-qa-local", "session.json"), "utf8"));
  const out = execFileSync(process.execPath, [path.resolve("scripts/qa_local_view.cjs"), "renew"], { encoding: "utf8" });
  const after = JSON.parse(fs.readFileSync(path.join(process.env.LOCALAPPDATA || require("os").tmpdir(), "nexa-qa-local", "session.json"), "utf8"));
  ev.renewals.push({ forced: /renovada/.test(out), tokenRotated: before.token !== after.token, newExpiresAt: after.expiresAt });
  await page.reload({ waitUntil: "domcontentloaded" });
  await new Promise(s => setTimeout(s, 2500));
  const postRenew = await state();
  ev.renewals[0].uiAuthedAfter = postRenew.authed && !postRenew.gate;
  await page.screenshot({ path: path.join(OUT_DIR, "fase3_local_view_post_renew.png") });

  await browser.close();

  // 5) Tabla de endpoints no-OK + veredicto.
  const nonOk = {};
  for (const [p, ss] of Object.entries(ev.apiResponses)) {
    const bad = [...ss].filter(s => s >= 400);
    if (bad.length) nonOk[p] = [...ss].sort();
    ev.apiResponses[p] = [...ss].sort();
  }
  ev.nonOkEndpoints = nonOk;
  const mutOk = ev.mutations.every(m => m.status === 403);
  ev.result = (ev.pageerrors.length === 0 && ev.bannerMisses.length === 0 && mutOk &&
    ev.renewals[0].tokenRotated && ev.renewals[0].uiAuthedAfter &&
    Object.values(ev.routes).every(r => r.ok && r.authed)) ? "PASS" : "FAIL";
  ev.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, "fase3_local_view_evidence.json"), JSON.stringify(ev, null, 2));
  console.log("FASE3_LOCAL_VIEW " + ev.result,
    `routes_ok=${Object.values(ev.routes).filter(r => r.ok).length}/13 bannerMisses=${ev.bannerMisses.length}`,
    `pageerrors=${ev.pageerrors.length} mut403=${ev.mutations.filter(m => m.status === 403).length}/${ev.mutations.length}`,
    `renewed_authed=${ev.renewals[0].uiAuthedAfter} nonOk=${Object.keys(nonOk).length}`);
}

main().catch(e => { ev.error = String(e); fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, "fase3_local_view_evidence.json"), JSON.stringify(ev, null, 2));
  console.error("FASE3_LOCAL_VIEW FAIL", e); process.exit(1); });

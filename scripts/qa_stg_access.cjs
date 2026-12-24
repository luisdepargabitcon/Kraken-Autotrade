#!/usr/bin/env node
// Acceso persistente a STAGING :3020 sin consola (orden 7995319023 §4).
//
// Modo VPS (por defecto):
//   1) Abre túnel  ssh -N -L 127.0.0.1:13020:127.0.0.1:3020 -i <key> deploy@<host>
//      (ExitOnForwardFailure + ServerAliveInterval; NO toca sshd/firewall).
//   2) Lee por ssh el fichero de sesión QA $HOME/nexa-3020-run/qa/session.json
//      ({token,csrf,expiresAt,roles} — modo 600, creado en la ventana; /run no
//      es escribible por `deploy` sin sudo → estado en $HOME). El
//      token vive SOLO en memoria del helper: nunca en argv, URL, logs ni disco.
//   3) Sirve un proxy HTTP en 127.0.0.1:3020 → 127.0.0.1:13020 que reenvía
//      TODO (incl. WebSocket upgrade). En respuestas text/html inyecta tras
//      <head> un <script> que siembra sessionStorage('nexa.authv2.session')
//      SOLO si no hay sesión previa o la guardada ya expiró — y SOLO mientras
//      Date.now() < expiresAt del fichero: al caducar de verdad el helper deja
//      de inyectar y el usuario ve el gate de caducidad REAL. Nunca añade
//      Authorization (eso lo hace el interceptor authV2Fetch del bundle).
//   4) --status imprime estado (sin token); Ctrl+C cierra túnel+proxy; al
//      llegar expiresAt imprime aviso.
//
// Modo laboratorio (sin SSH): --upstream http://127.0.0.1:PORT --session-file <ruta>
//   el proxy apunta directo al lab y lee la sesión de un fichero local.
"use strict";
const http = require("http");
const net = require("net");
const fs = require("fs");
const { spawn, execFileSync } = require("child_process");

// ─── CLI ────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const hasFlag = f => args.includes(f);

const SSH_KEY = opt("--key", `${process.env.USERPROFILE || process.env.HOME}/.ssh/cascade_vps`);
const SSH_HOST = opt("--host", "deploy@nexa-5-250-184-18.nip.io");
// Ruta HOST-side del session.json. ssh concatena los argv en UN comando remoto
// ejecutado por el shell remoto → "$HOME" se expande allí (deploy sin sudo:
// /run no es escribible → estado bajo $HOME/nexa-3020-run, runbook §B.0).
const REMOTE_SESSION = opt("--remote-session", "$HOME/nexa-3020-run/qa/session.json");
const LOCAL_SESSION = opt("--session-file", "");
const UPSTREAM_ARG = opt("--upstream", ""); // modo laboratorio: sin túnel
const LISTEN_PORT = parseInt(opt("--listen", "3020"), 10);
const TUNNEL_PORT = parseInt(opt("--tunnel-port", "13020"), 10);
const REMOTE_TARGET = opt("--remote-target", "10.203.77.3:5000"); // IP fija del candidato en la red --internal (sin publicación en el host)
const SSH_BIN = opt("--ssh", "ssh");

const log = (...a) => console.log(`[qa-access ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ─── Sesión QA (token jamás a argv/logs/disco) ──────────────────────
let session = null; // {token,csrf,expiresAt,roles}
function loadSessionFromJson(raw) {
  const j = JSON.parse(raw);
  if (!j.token || !j.csrf || !Number.isFinite(j.expiresAt)) throw new Error("session.json inválido (token/csrf/expiresAt)");
  session = { token: j.token, csrf: j.csrf, expiresAt: j.expiresAt, roles: Array.isArray(j.roles) ? j.roles : [] };
  return session;
}
function readSessionViaSsh() {
  const out = execFileSync(SSH_BIN, [
    "-i", SSH_KEY, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
    SSH_HOST, "cat", REMOTE_SESSION,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return loadSessionFromJson(out);
}
function readSessionLocal() {
  return loadSessionFromJson(fs.readFileSync(LOCAL_SESSION, "utf8"));
}

// Recarga barata por petición (modo laboratorio): si el lanzador reescribió
// session.json (renovación automática), el proxy debe inyectar la sesión
// nueva sin reiniciarse. Solo statSync + parse si cambió el mtime.
let sessionMtime = 0;
function maybeReloadSessionFile() {
  if (!LOCAL_SESSION) return;
  try {
    const m = fs.statSync(LOCAL_SESSION).mtimeMs;
    if (m !== sessionMtime) { readSessionLocal(); sessionMtime = m; }
  } catch { /* fichero ausente transitoriamente: conserva la sesión en memoria */ }
}
function sessionValidNow() {
  return !!session && Date.now() < session.expiresAt;
}
function sessionSummary() {
  if (!session) return { seeded: false };
  return { seeded: true, roles: session.roles, expiresAt: new Date(session.expiresAt).toISOString(), validNow: sessionValidNow(), token: "[REDACTED]", csrf: "[REDACTED]" };
}

// ─── Túnel SSH ──────────────────────────────────────────────────────
let tunnel = null;
function startTunnel() {
  // ssh -N -L 127.0.0.1:TUNNEL:127.0.0.1:3020 -i key deploy@host
  // Destino = IP fija del candidato en la red interna (nada publicado en el host).
  tunnel = spawn(SSH_BIN, [
    "-N",
    "-L", `127.0.0.1:${TUNNEL_PORT}:${REMOTE_TARGET}`,
    "-i", SSH_KEY,
    "-o", "BatchMode=yes",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=3",
    "-o", "StrictHostKeyChecking=accept-new",
    SSH_HOST,
  ], { stdio: ["ignore", "ignore", "inherit"] });
  tunnel.on("exit", (code, sig) => {
    log(`túnel SSH terminó (code=${code} sig=${sig})`);
    tunnel = null;
  });
}

// ─── Proxy HTTP + WebSocket ─────────────────────────────────────────
let upstreamHost = "127.0.0.1", upstreamPort = TUNNEL_PORT;
function parseUpstream() {
  if (UPSTREAM_ARG) {
    const u = new URL(UPSTREAM_ARG);
    upstreamHost = u.hostname; upstreamPort = parseInt(u.port || "80", 10);
  }
}

function injectScript() {
  const json = JSON.stringify({ token: session.token, csrf: session.csrf, expiresAt: session.expiresAt, roles: session.roles })
    .replace(/</g, "\\u003c");
  return `<script>(function(){try{var s=${json};var cur=null;` +
    `try{cur=JSON.parse(sessionStorage.getItem('nexa.authv2.session')||'null')}catch(e){}` +
    `if(!cur||!Number.isFinite(cur.expiresAt)||cur.expiresAt<=Date.now()){sessionStorage.setItem('nexa.authv2.session',JSON.stringify(s))}` +
    `}catch(e){}})();</script>`;
}

const server = http.createServer((req, res) => {
  // Endpoint local de estado (loopback): nunca expone el token.
  if (req.url === "/__qa_access_status") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ listening: `127.0.0.1:${LISTEN_PORT}`, upstream: `${upstreamHost}:${upstreamPort}`, tunnel: UPSTREAM_ARG ? "disabled(direct-upstream)" : (tunnel ? "up" : "down"), session: sessionSummary() }));
    return;
  }
  const proxyReq = http.request({
    host: upstreamHost, port: upstreamPort,
    method: req.method, path: req.url,
    headers: { ...req.headers, host: `${upstreamHost}:${upstreamPort}` },
  }, (proxyRes) => {
    const ctype = String(proxyRes.headers["content-type"] || "");
    const wantsHtml = ctype.includes("text/html") && (req.method === "GET" || req.method === "HEAD");
    if (!wantsHtml) {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
      return;
    }
    const chunks = [];
    proxyRes.on("data", c => chunks.push(c));
    proxyRes.on("end", () => {
      let body = Buffer.concat(chunks).toString("utf8");
      let injected = false;
      maybeReloadSessionFile();
      if (sessionValidNow()) {
        const headClose = body.match(/<head[^>]*>/i);
        if (headClose) {
          const at = headClose.index + headClose[0].length;
          body = body.slice(0, at) + injectScript() + body.slice(at);
          injected = true;
        }
      }
      const headers = { ...proxyRes.headers };
      delete headers["content-length"]; // el cuerpo cambia (o no) — recomputa
      headers["content-length"] = Buffer.byteLength(body);
      res.writeHead(proxyRes.statusCode, headers);
      res.end(req.method === "HEAD" ? undefined : body);
      if (injected) log(`inyección de sesión en HTML (expiresAt=${new Date(session.expiresAt).toISOString()})`);
    });
    proxyRes.on("error", () => { try { res.destroy(); } catch {} });
  });
  proxyReq.on("error", (e) => {
    res.writeHead(502, { "content-type": "text/plain" });
    res.end(`qa_stg_access: upstream ${upstreamHost}:${upstreamPort} inalcanzable (${e.code || e.message})`);
  });
  req.pipe(proxyReq);
});

// WebSocket upgrade: túnel TCP crudo bidireccional.
server.on("upgrade", (req, socket, head) => {
  const up = net.connect(upstreamPort, upstreamHost, () => {
    const headers = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (const [k, v] of Object.entries(req.headers)) headers.push(`${k}: ${v}`);
    up.write(headers.join("\r\n") + "\r\n\r\n");
    if (head && head.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on("error", () => { try { socket.destroy(); } catch {} });
  socket.on("error", () => { try { up.destroy(); } catch {} });
});

// ─── --status / main ────────────────────────────────────────────────
async function probeStatus() {
  try {
    const r = await fetch(`http://127.0.0.1:${LISTEN_PORT}/__qa_access_status`, { signal: AbortSignal.timeout(3000) });
    const j = await r.json();
    console.log(JSON.stringify({ running: true, ...j }, null, 2));
  } catch {
    console.log(JSON.stringify({ running: false, listen: `127.0.0.1:${LISTEN_PORT}`, session: sessionSummary() }, null, 2));
  }
}

async function main() {
  if (hasFlag("--status")) {
    if (LOCAL_SESSION) { try { readSessionLocal(); } catch (e) { console.error("session-file:", e.message); } }
    else if (!UPSTREAM_ARG) { try { readSessionViaSsh(); } catch (e) { console.error("ssh session read:", e.message); } }
    await probeStatus();
    return;
  }

  parseUpstream();

  // 1) Sesión primero (sin sesión el proxy no inyecta nada — arranca igual).
  try {
    if (LOCAL_SESSION) readSessionLocal();
    else readSessionViaSsh();
    log(`sesión QA cargada roles=${JSON.stringify(session.roles)} expiresAt=${new Date(session.expiresAt).toISOString()} (token en memoria, no se imprime)`);
  } catch (e) {
    log(`AVISO: sin sesión QA (${e.message}) — el proxy no inyectará nada`);
  }

  // 2) Túnel SSH salvo modo laboratorio directo.
  if (!UPSTREAM_ARG) {
    startTunnel();
    await sleep(1500); // ExitOnForwardFailure hace fallar rápido si no puede ligar
    if (!tunnel) { log("ERROR: túnel SSH no arrancó"); process.exit(1); }
    log(`túnel SSH up: 127.0.0.1:${TUNNEL_PORT} → ${SSH_HOST}→${REMOTE_TARGET}`);
  } else {
    log(`modo laboratorio: upstream directo ${upstreamHost}:${upstreamPort} (sin SSH)`);
  }

  // 3) Proxy.
  server.listen(LISTEN_PORT, "127.0.0.1", () => {
    log(`proxy up: http://127.0.0.1:${LISTEN_PORT} → ${upstreamHost}:${upstreamPort} (loopback only)`);
    log("abre http://127.0.0.1:" + LISTEN_PORT + " en el navegador — la sesión se inyecta sola mientras sea válida");
  });

  // 4) Aviso de caducidad real.
  if (session) {
    const ms = session.expiresAt - Date.now();
    if (ms > 0) setTimeout(() => log(`AVISO: la sesión QA expiró (${new Date(session.expiresAt).toISOString()}) — ya no se inyecta; el gate de caducidad real se muestra`), ms).unref();
    else log("AVISO: la sesión QA ya está expirada — no se inyectará");
  }

  const shutdown = () => {
    log("cerrando proxy + túnel…");
    try { server.close(); } catch {}
    try { tunnel && tunnel.kill(); } catch {}
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch(e => { console.error("qa_stg_access:", e.message); process.exit(1); });

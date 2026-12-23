// FASE1 netblock — aislamiento de red deny-by-default para procesos hijos.
// Uso: NODE_OPTIONS="--require <abs>/fase1_netblock.cjs"
// Bloquea net.connect / tls.connect / dns.lookup a cualquier destino no
// loopback. Cada intento bloqueado se apunta a FASE1_NETBLOCK_FILE (una
// línea por intento) — contador real, no inferido por logs.
// No modifica código runtime: es un preload de Node, env-level.
const net = require("net");
const tls = require("tls");
const dns = require("dns");
const fs = require("fs");

const COUNT_FILE = process.env.FASE1_NETBLOCK_FILE;
// Instrumentación verificable: el fichero se crea al cargar el preload —
// su existencia acredita que la medición está activa (ausencia de intentos
// = fichero vacío de marcas, no "no medido").
try { if (COUNT_FILE) fs.appendFileSync(COUNT_FILE, `${Date.now()} armed netblock-preload\n`); } catch { }
// Allowlist adicional explícita (mínima): FASE1_NETBLOCK_ALLOW="host1,host2".
// Necesaria p.ej. cuando la DB del ensayo no es loopback (CI con PG externo).
const EXTRA_ALLOW = new Set((process.env.FASE1_NETBLOCK_ALLOW || "")
  .split(",").map(s => s.trim()).filter(Boolean));
const allow = h => !h || h === "localhost" || h === "127.0.0.1" || h === "::1" ||
  h === "0.0.0.0" || h === "::" || String(h).endsWith(".localhost") || EXTRA_ALLOW.has(h);

function blocked(kind, target) {
  try { if (COUNT_FILE) fs.appendFileSync(COUNT_FILE, `${Date.now()} ${kind} ${target}\n`); } catch { }
  const e = new Error(`NETBLOCK deny-by-default: ${kind} ${target}`);
  e.code = "ECONNREFUSED";
  return e;
}

const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let host, port, pipePath;
  let o = args[0];
  if (Array.isArray(o)) o = o[0]; // normalized-args array path (net.connect)
  if (o !== null && typeof o === "object") { host = o.host || o.servername; port = o.port; pipePath = o.path; }
  else { port = args[0]; host = typeof args[1] === "string" ? args[1] : undefined; }
  if (pipePath || allow(host)) return origConnect.apply(this, args); // pipes IPC + loopback
  const err = blocked("connect", `${host}:${port}`);
  // destroy(err) — equivale a un rechazo a nivel socket: el cliente/request
  // recibe 'error' por su ruta normal y lo maneja (emit('error') directo en
  // nextTick llegaba ANTES de que el agente http adjuntara listeners →
  // crash "unhandled 'error' event", defecto evidenciado en la ventana).
  setImmediate(() => this.destroy(err));
  return this;
};

const origLookup = dns.lookup;
dns.lookup = function (hostname, options, callback) {
  if (typeof options === "function") { callback = options; options = {}; }
  if (allow(hostname)) return origLookup.call(dns, hostname, options, callback);
  const cb = typeof callback === "function" ? callback : (() => { });
  process.nextTick(() => cb(blocked("dns", hostname)));
};

// tls.connect hereda el patch de Socket.prototype.connect (TLSSocket extiende Socket).
module.exports = {};

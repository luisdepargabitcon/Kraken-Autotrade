// staging_egress_guard.mjs — fail-closed entrypoint guard (orden 7951148759 §F).
// Antes de arrancar la app STAGING, verifica que el egress externo está CERRADO.
// Si cualquier canario responde a nivel TCP (connect o ECONNREFUSED = ruta
// transitable), el egress está abierto => exit 1 y la app NUNCA arranca.
// Solo continúa si todos los canarios dan timeout/unreachable/dns-fail.
//
// Uso:  node scripts/staging_egress_guard.mjs [-- sh -c 'cmd a ejecutar']
// Env:  NEXA_EGRESS_CANARIES="host:puerto,host:puerto" (defecto abajo)
//       NEXA_EGRESS_GUARD_TIMEOUT_MS (defecto 3000)
import net from "node:net";
import { spawn } from "node:child_process";

const DEFAULT_CANARIES = ["revx.revolut.com:443", "1.1.1.1:443"];
const canaries = (process.env.NEXA_EGRESS_CANARIES || "").split(",").map(s => s.trim()).filter(Boolean);
const targets = (canaries.length ? canaries : DEFAULT_CANARIES).map(s => {
  const [host, port] = s.split(":");
  return { host, port: Number(port) || 443 };
});
const TIMEOUT = Number(process.env.NEXA_EGRESS_GUARD_TIMEOUT_MS || 3000);

function probe({ host, port }) {
  return new Promise(resolve => {
    const sock = new net.Socket();
    let done = false;
    const fin = v => { if (!done) { done = true; sock.destroy(); resolve(v); } };
    sock.setTimeout(TIMEOUT);
    sock.once("connect", () => fin({ host, port, open: true, how: "connect" }));
    sock.once("timeout", () => fin({ host, port, open: false, how: "timeout" }));
    sock.once("error", e => {
      // Solo timeout/DNS-fail/unreachable cuentan como "bloqueado".
      // ECONNREFUSED => el host respondió => ruta de egress transitable => ABIERTO.
      // Cualquier otro error => conservador: ABIERTO (fail-closed).
      const code = e && e.code;
      const blocked = ["ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"].includes(code);
      fin({ host, port, open: !blocked, how: code || "error" });
    });
    try { sock.connect(port, host); } catch (e) { fin({ host, port, open: false, how: "throw:" + (e.code || e.message) }); }
  });
}

const results = await Promise.all(targets.map(probe));
const open = results.filter(r => r.open);
console.log(`[EGRESS_GUARD] canaries=${JSON.stringify(results)}`);
if (open.length > 0) {
  console.error(`[EGRESS_GUARD] FAIL-CLOSED: egress ABIERTO hacia ${open.map(r => `${r.host}:${r.port}(${r.how})`).join(",")} — arranque denegado`);
  process.exit(1);
}
console.log(`[EGRESS_GUARD] egress cerrado (todos los canarios bloqueados) — arranque permitido`);

// Encadenar el comando real si se pasó tras '--'
const idx = process.argv.indexOf("--");
if (idx >= 0 && process.argv.length > idx + 1) {
  const [cmd, ...args] = process.argv.slice(idx + 1);
  const child = spawn(cmd, args, { stdio: "inherit", shell: false });
  child.on("exit", c => process.exit(c ?? 0));
  child.on("error", e => { console.error("[EGRESS_GUARD] spawn error", e); process.exit(1); });
} else {
  process.exit(0);
}

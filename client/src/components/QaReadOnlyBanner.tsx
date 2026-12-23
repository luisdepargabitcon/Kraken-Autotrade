import { useEffect, useState } from "react";

interface HealthInfo {
  profile?: string;
  degraded?: boolean;
  trading?: string;
  env?: string;
  build?: string;
}

/**
 * Banner persistente STAGING / SOLO LECTURA (perfil qa_readonly).
 *
 * Lee el endpoint público GET /api/health (no requiere sesión ni dispara
 * pairing): si `profile === "qa_readonly"` muestra una barra fija superior en
 * TODAS las rutas — incluida la pantalla de vinculación (se monta fuera de
 * AuthGate). Muestra la etiqueta de entorno (`env`, p.ej. VPS/STG) y el build
 * corto (`build` = packageVersion-COMMIT expuesto por /api/health).
 */
export function QaReadOnlyBanner() {
  const [info, setInfo] = useState<HealthInfo | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/health", { headers: { accept: "application/json" } })
      .then(r => (r.ok ? r.json() : null))
      .then((d: HealthInfo | null) => {
        if (alive && d && d.profile === "qa_readonly") setInfo(d);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!info) return;
    const prev = document.body.style.paddingTop;
    document.body.style.paddingTop = "30px";
    return () => { document.body.style.paddingTop = prev; };
  }, [info]);

  if (!info) return null;
  const versionTail = (info.build || "").split("-");
  const shortBuild = versionTail.length > 1 ? versionTail[versionTail.length - 1] : info.build;

  return (
    <div
      role="status"
      data-testid="qa-readonly-banner"
      className="fixed top-0 inset-x-0 z-[9999] flex h-[30px] items-center justify-center gap-2 bg-amber-400 px-3 text-[12px] font-semibold tracking-wide text-black shadow-md"
    >
      <span>STAGING · SOLO LECTURA</span>
      <span className="hidden sm:inline">· datos sintéticos</span>
      <span className="hidden md:inline">· las acciones de escritura están bloqueadas</span>
      {info.env ? <span className="rounded bg-black/15 px-1.5 py-0.5">{info.env}</span> : null}
      {shortBuild ? <span className="rounded bg-black/15 px-1.5 py-0.5 font-mono">{shortBuild}</span> : null}
    </div>
  );
}

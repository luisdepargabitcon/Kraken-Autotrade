// Acceso persistente sin consola (orden 7995319023): interceptor fetch que
// adjunta el Bearer de la sesión authV2 a las lecturas same-origin /api/* que
// aún lo necesitan. Varias páginas del bundle hacen fetch crudo sin
// Authorization; sin este interceptor caducan a 401 y la sesión "muere" al
// recargar. Instalado una vez en main.tsx antes de montar React.
//
// Reglas estrictas:
//   - SOLO same-origin: new URL(url, location.origin); si el origen difiere,
//     la petición pasa intacta — el token NUNCA sale a otros orígenes.
//   - SOLO rutas que empiecen por /api/.
//   - SOLO GET/HEAD/OPTIONS: las mutaciones ya usan authV2Headers/apiRequest
//     (con CSRF); aquí no se tocan.
//   - SOLO si falta la cabecera Authorization: un Authorization explícito del
//     caller siempre se respeta.
//   - Sesión SÍNCRONA vía getAuthV2Session(): jamás ensureAuthV2Session — este
//     interceptor no dispara POST challenge ni renovaciones; sin sesión válida
//     no añade nada (el servidor responde 401 y el gate se muestra).
import { getAuthV2Session } from "./authV2";

const INSTALLED_FLAG = "__authV2FetchInstalled";

export function installAuthV2FetchInterceptor(): void {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return;
  if ((window as any)[INSTALLED_FLAG]) return;
  (window as any)[INSTALLED_FLAG] = true;
  const original = window.fetch.bind(window);
  window.fetch = (async (input: any, init?: any) => {
    try {
      const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        return original(input, init);
      }
      const rawUrl = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const url = new URL(rawUrl, window.location.origin);
      if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) {
        return original(input, init);
      }
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (headers.has("authorization")) return original(input, init);
      const session = getAuthV2Session();
      if (!session) return original(input, init);
      headers.set("authorization", `Bearer ${session.token}`);
      return original(input, { ...init, headers });
    } catch {
      // Fall through to the original call untouched on any introspection error.
      return original(input, init);
    }
  }) as typeof window.fetch;
}

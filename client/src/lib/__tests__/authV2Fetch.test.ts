import { describe, it, expect, beforeEach, vi } from "vitest";
import { installAuthV2FetchInterceptor } from "../authV2Fetch";

// Interceptor authV2 fetch (orden 7995319023): Bearer solo a GET/HEAD/OPTIONS
// same-origin /api/* sin Authorization previa y con sesión válida en
// sessionStorage. Jamás cross-origin, jamás mutaciones, jamás dispara
// challenge/renovación (usa getAuthV2Session síncrono).

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
}

const ORIGIN = "http://qa.local";
const SESSION = { token: "f".repeat(64), csrf: "c".repeat(32), roles: ["read"], expiresAt: Date.now() + 60000 };

function makeWindow() {
  const calls: Array<{ input: any; init: any }> = [];
  const underlying = vi.fn(async (input: any, init?: any) => {
    calls.push({ input, init });
    return new Response("{}", { status: 200 });
  });
  const w: any = {
    fetch: underlying,
    location: { origin: ORIGIN },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  return { w, underlying, calls };
}

function seed(session: object | null) {
  if (session) sessionStorage.setItem("nexa.authv2.session", JSON.stringify(session));
  else sessionStorage.removeItem("nexa.authv2.session");
}

function authHeaderOf(calls: Array<{ init: any }>): string | null {
  const init = calls[0]?.init;
  if (!init?.headers) return null;
  return new Headers(init.headers).get("authorization");
}

describe("installAuthV2FetchInterceptor", () => {
  beforeEach(() => {
    Object.assign(globalThis, { sessionStorage: new MemoryStorage(), localStorage: new MemoryStorage() });
    (globalThis as any).window = makeWindow().w;
  });

  function install() {
    const { w, underlying, calls } = makeWindow();
    (globalThis as any).window = w;
    installAuthV2FetchInterceptor();
    return { w, underlying, calls };
  }

  it("añade Bearer a GET same-origin /api/* con sesión válida", async () => {
    seed(SESSION);
    const { w, calls } = install();
    await w.fetch("/api/dashboard");
    expect(authHeaderOf(calls)).toBe(`Bearer ${SESSION.token}`);
    await w.fetch(`${ORIGIN}/api/prices`);
    expect(authHeaderOf(calls)).toBe(`Bearer ${SESSION.token}`);
  });

  it("NO añade token a orígenes distintos aunque la ruta sea /api/*", async () => {
    seed(SESSION);
    const { w, calls, underlying } = install();
    await w.fetch("https://evil.example/api/dashboard");
    expect(authHeaderOf(calls)).toBeNull();
    expect(underlying).toHaveBeenCalledWith("https://evil.example/api/dashboard", undefined);
  });

  it("NO toca POST/PUT/DELETE ni rutas fuera de /api/", async () => {
    seed(SESSION);
    const { w, calls } = install();
    await w.fetch("/api/config", { method: "POST", body: "{}" });
    expect(authHeaderOf(calls)).toBeNull();
    await w.fetch("/api/config", { method: "DELETE" });
    expect(authHeaderOf(calls)).toBeNull();
    await w.fetch("/assets/logo.png");
    expect(authHeaderOf(calls)).toBeNull();
    await w.fetch("/api"); // sin slash tras /api no aplica
    expect(authHeaderOf(calls)).toBeNull();
  });

  it("sin sesión no añade nada (el servidor responde 401)", async () => {
    seed(null);
    const { w, calls } = install();
    await w.fetch("/api/dashboard");
    expect(authHeaderOf(calls)).toBeNull();
  });

  it("sesión caducada no añade nada y NO dispara renovación", async () => {
    seed({ ...SESSION, expiresAt: Date.now() - 1 });
    const { w, calls, underlying } = install();
    await w.fetch("/api/dashboard");
    expect(authHeaderOf(calls)).toBeNull();
    expect(underlying).toHaveBeenCalledTimes(1); // solo la llamada original — cero challenge
  });

  it("respeta un Authorization explícito del caller", async () => {
    seed(SESSION);
    const { w, calls } = install();
    await w.fetch("/api/dashboard", { headers: { authorization: "Bearer explicit-token" } });
    expect(authHeaderOf(calls)).toBe("Bearer explicit-token");
  });

  it("es idempotente: segunda instalación no reenvuelve", async () => {
    const { w } = install();
    const wrapped = w.fetch;
    installAuthV2FetchInterceptor();
    expect(w.fetch).toBe(wrapped);
  });
});

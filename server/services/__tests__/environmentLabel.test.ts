// NEXA_ENV_LABEL (orden 8013600848 §E1.7): etiqueta opcional honrada SOLO
// bajo isSafeProfile() y limitada a lista blanca — la vista QA local no debe
// mostrar "NAS/PROD". Sin la variable nada cambia.
import { describe, it, expect, afterEach, vi } from "vitest";

const KEYS = ["NEXA_ENV_LABEL", "NEXA_SAFE_PROFILE", "VPS_DEPLOY", "REPLIT_DEPLOYMENT", "REPL_ID"] as const;
const saved: Record<string, string | undefined> = {};

async function freshEnvironment(over: Partial<Record<(typeof KEYS)[number], string | undefined>>) {
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  vi.resetModules();
  const m = await import("../environment");
  return m.environment;
}

describe("NEXA_ENV_LABEL", () => {
  for (const k of KEYS) saved[k] = process.env[k];
  afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  it("safe profile + LOCAL/QA → envTag LOCAL/QA en getInfo y envTag", async () => {
    const env = await freshEnvironment({ NEXA_SAFE_PROFILE: "qa_readonly", NEXA_ENV_LABEL: "LOCAL/QA" });
    expect(env.envTag).toBe("LOCAL/QA");
    expect(env.getInfo().env).toBe("LOCAL/QA");
  });

  it("safe profile + VPS/STG → envTag VPS/STG", async () => {
    const env = await freshEnvironment({ NEXA_SAFE_PROFILE: "qa_readonly", NEXA_ENV_LABEL: "VPS/STG" });
    expect(env.envTag).toBe("VPS/STG");
  });

  it("SIN perfil seguro: LOCAL/QA se ignora → NAS/PROD", async () => {
    const env = await freshEnvironment({ NEXA_ENV_LABEL: "LOCAL/QA" });
    expect(env.envTag).toBe("NAS/PROD");
  });

  it("valor fuera de lista blanca + safe profile → ignorado", async () => {
    const env = await freshEnvironment({ NEXA_SAFE_PROFILE: "qa_readonly", NEXA_ENV_LABEL: "PROD/REAL" });
    expect(env.envTag).toBe("NAS/PROD");
  });

  it("sin la variable: comportamiento intacto (VPS_DEPLOY → VPS/STG)", async () => {
    const env = await freshEnvironment({ NEXA_SAFE_PROFILE: "qa_readonly", VPS_DEPLOY: "1" });
    expect(env.envTag).toBe("VPS/STG");
  });
});

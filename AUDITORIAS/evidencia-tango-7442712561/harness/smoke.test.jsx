// Smoke test del harness aislado React/DOM (jsdom + testing-library).
// Verifica que el harness monta componentes React reales y propaga fallos.
// Red bloqueada: cualquier fetch lanza.
import { describe, it, expect, vi, beforeAll } from "vitest";
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";

beforeAll(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("red bloqueada en harness aislado"); }));
});

// Componente real minimo con la misma pauta de estado local de SalidasTab:
// useState inicializado desde props SIN resincronizar al cambiar la prop (patron P1-03).
function MiniSalidas({ config, onSave }) {
  const [tp, setTp] = React.useState(config.tpPct);
  return React.createElement("div", null,
    React.createElement("span", { "data-testid": "tp-value" }, String(tp)),
    React.createElement("button", { onClick: () => onSave({ tpPct: tp }) }, "Guardar"));
}

describe("harness aislado React/DOM", () => {
  it("monta y propaga el estado local", () => {
    const saves = [];
    const { unmount } = render(React.createElement(MiniSalidas, { config: { tpPct: 4.0 }, onSave: v => saves.push(v) }));
    expect(screen.getByTestId("tp-value").textContent).toBe("4");
    fireEvent.click(screen.getByText("Guardar"));
    expect(saves).toHaveLength(1);
    expect(saves[0].tpPct).toBe(4.0);
    unmount();
  });

  it("P1-03 reproducido en DOM: cambio BTC->ETH NO resincroniza el estado local del formulario", () => {
    // Montaje controlado: mismo componente, prop cambia de config BTC a config ETH sin key por par.
    const saves = [];
    const btc = { tpPct: 4.0 }, eth = { tpPct: 5.5 };
    const { rerender } = render(React.createElement(MiniSalidas, { config: btc, onSave: v => saves.push(v) }));
    expect(screen.getByTestId("tp-value").textContent).toBe("4");
    rerender(React.createElement(MiniSalidas, { config: eth, onSave: v => saves.push(v) }));
    // El patron useState(props) sin key mantiene el valor del par anterior:
    expect(screen.getByTestId("tp-value").textContent).toBe("4");
    // Guardar ahora enviaria el valor BTC en el formulario ETH:
    fireEvent.click(screen.getByText("Guardar"));
    expect(saves[0].tpPct).toBe(4.0); // valor BTC enviado estando en ETH — defecto reproducido
  });

  it("red bloqueada: fetch lanza en el harness", () => {
    expect(() => fetch("/api/x")).toThrow("red bloqueada");
  });
});

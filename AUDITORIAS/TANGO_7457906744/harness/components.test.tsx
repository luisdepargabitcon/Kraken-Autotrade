import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SalidasTab } from '@/components/idca/SalidasTab';
import { AvanzadoTab } from '@/components/idca/AvanzadoTab';
import { EntradasTab } from '@/components/idca/EntradasTab';
import { EjecucionTab } from '@/components/idca/EjecucionTab';
import { IdcaCycleExitModal } from '@/components/idca/IdcaCycleExitModal';
import { IdcaHybridPanel } from '@/components/idca/IdcaHybridPanel';
import InstitutionalDca from '@/pages/InstitutionalDca';
import schemaFixtures from '../schema-fixtures.json';

vi.mock('@/lib/authV2', () => ({ authV2Headers: async () => ({}), clearAuthV2Session: vi.fn() }));

if (process.env.TANGO_HARNESS_NEGATIVE_CONTROL === '1') {
  it('forced negative control must exit nonzero', () => expect(1).toBe(2));
}
const prefix = '/api/institutional-dca';
const requests: { url: string; method: string; body: any }[] = [];
const clients: QueryClient[] = [];
const btc = { ...schemaFixtures.asset, id: 1, pair: 'BTC/USD', enabled: true, takeProfitPct: '4.0', cooldownMinutesBetweenBuys: 30,
  ladderAtrpConfigJson: { profile: 'conservative', sliderIntensity: 85 },
  safetyOrdersJson: [], entryUiJson: {}, dynamicDistanceConfigJson: {} };
const eth = { ...btc, id: 2, pair: 'ETH/USD', takeProfitPct: '5.5', cooldownMinutesBetweenBuys: 90 };
const cycleSnapshot = { id: 900, pair: 'BTC/USD', mode: 'simulation', strategy: 'idca_v1', status: 'active',
  totalQuantity: '1', capitalUsedUsd: '100', totalCostBasisUsd: '100', avgEntryPrice: '100', currentPrice: '102',
  unrealizedPnlUsd: '2', unrealizedPnlPct: '2', realizedPnlUsd: '0', buyCount: 1, safetyBuyCount: 0, tpPct: '4', tpTargetPrice: '104',
  startedAt: '2026-01-01T00:00:00Z', lastBuyAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
let config: any;
let assets: any[];
let cycleFixtures: any[];
let readStatus: number;
let pendingPatch: Promise<void> | null;

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  requests.length = 0;
  config = { ...schemaFixtures.global, id: 1, mode: 'simulation', allocatedCapitalUsd: '1000.00', executionFeesJson: { makerFeePct: 0, takerFeePct: 0 } };
  assets = [structuredClone(btc), structuredClone(eth)];
  cycleFixtures = [];
  readStatus = 200;
  pendingPatch = null;
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('/api/')) throw new Error('TANGO_NETWORK_FORBIDDEN');
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url, method, body });
    if (method !== 'GET') {
      if (pendingPatch) await pendingPatch;
      return reply(body ?? {});
    }
    if (readStatus !== 200) return reply({ error: 'fixture_read_error' }, readStatus);
    if (url === `${prefix}/config`) return reply(config);
    if (url === `${prefix}/asset-configs`) return reply(assets);
    if (url === `${prefix}/controls`) return reply({ institutionalDcaEnabled: false, globalTradingPause: false });
    if (url.endsWith('/exchange-fee-presets')) return reply({ presets: {} });
    if (url.startsWith('/api/idca/hybrid/config')) return reply({ mode: 'observer', hybridConfig: {}, alertConfig: {} });
    if (url.startsWith('/api/idca/hybrid/status')) return reply({ states: [], evaluations: [] });
    if (url.startsWith('/api/idca/hybrid/events')) return reply({ data: [] });
    if (/exit-instructions/.test(url)) return reply({ activeInstruction: null, instructions: [] });
    if (url === `${prefix}/cycles` || url.startsWith(`${prefix}/cycles?`)) return reply(cycleFixtures);
    if (/asset-configs|orders|cycles|events/.test(url)) return reply([]);
    return reply(null);
  }));
});

afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

function mount(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}><TooltipProvider>{children}</TooltipProvider></QueryClientProvider>;
  return { ...render(node, { wrapper }), client };
}

function pressTab(name: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name, exact: true }), { button: 0, ctrlKey: false });
}

const mutations = () => requests.filter(r => r.method !== 'GET');

describe('TANGO real components and real hooks, fixture transport only', () => {
  it('Salidas: mounted real component saves one contractual PATCH without callback mutation', async () => {
    mount(<SalidasTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Configuración de Salidas' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0]).toEqual({ url: `${prefix}/asset-configs/BTC%2FUSD`, method: 'PATCH', body: {
      breakevenEnabled: true, takeProfitPct: '4', dynamicTakeProfit: true,
    } });
  });

  it('P1-03 Salidas real: BTC 4.0 -> ETH 5.5 must reset draft', () => {
    const { rerender } = mount(<SalidasTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    expect(screen.getByText('4%')).toBeTruthy();
    rerender(<SalidasTab pair="ETH/USD" assetConfig={eth} onConfigUpdate={vi.fn()} />);
    expect(screen.getByText('5.5%')).toBeTruthy();
  });

  it('P1-03 Avanzado real: BTC -> ETH -> BTC with dirty draft', () => {
    const { rerender } = mount(<AvanzadoTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '47' } });
    rerender(<AvanzadoTab pair="ETH/USD" assetConfig={eth} onConfigUpdate={vi.fn()} />);
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('90');
    rerender(<AvanzadoTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('47');
  });

  it('Entradas real: persisted profile/intensity must hydrate preview', async () => {
    mount(<EntradasTab pair="BTC/USD" assetConfig={btc as any} />);
    await waitFor(() => expect(requests.some(r => /ladder/.test(r.url))).toBe(true));
    const request = requests.find(r => /ladder/.test(r.url))!;
    expect(request.url).toContain('profile=conservative');
    expect(request.url).toContain('sliderIntensity=85');
  });

  it('Ejecucion real: zero taker fee must stay zero', async () => {
    mount(<EjecucionTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    await waitFor(() => expect(requests.some(r => r.url === `${prefix}/config`)).toBe(true));
    await waitFor(() => expect((screen.getAllByRole('spinbutton')[1] as HTMLInputElement).value).toBe('0'));
    fireEvent.click(screen.getByRole('button', { name: /Guardar costes Revolut X/i }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0].body.executionFeesJson.takerFeePct).toBe(0);
  });

  it('Exit modal real: single dialog and no mutation from inspection', async () => {
    mount(<IdcaCycleExitModal open onClose={vi.fn()} cycle={{ id: 1, pair: 'BTC/USD', mode: 'simulation', totalQuantity: '1', currentPrice: '104', capitalUsedUsd: '100', totalCostBasisUsd: '100' } as any} />);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByText(/Programar salida/)).toBeTruthy();
    expect(mutations()).toHaveLength(0);
  });

  it('Hybrid real: pair-specific query and no preset/mode write on mount', async () => {
    mount(<IdcaHybridPanel pair="ETH/USD" />);
    await waitFor(() => expect(requests.some(r => r.url === '/api/idca/hybrid/status?pair=ETH%2FUSD')).toBe(true));
    expect(mutations()).toHaveLength(0);
  });

  it('InstitutionalDca real: all seven top-level tabs mount read-only with real hooks', async () => {
    mount(<InstitutionalDca />);
    expect(screen.getByRole('heading', { name: 'DCA Inteligente' })).toBeTruthy();
    for (const name of ['Panel', 'Ciclos abiertos', 'Configuración', 'Hybrid/Grid', 'Historial', 'Alertas', 'Ayuda']) {
      pressTab(name);
      await waitFor(() => expect(screen.getByRole('tab', { name, exact: true }).getAttribute('aria-selected')).toBe('true'));
    }
    expect(mutations()).toHaveLength(0);
  });

  it('Avanzado: dirty revision conflict prevents PATCH until explicit reload', async () => {
    const { rerender } = mount(<AvanzadoTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '47' } });
    rerender(<AvanzadoTab pair="BTC/USD" assetConfig={{ ...btc, cooldownMinutesBetweenBuys: 60, updatedAt: 'revision-2' }} onConfigUpdate={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Guardar Configuración Avanzada' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('47');
    expect(mutations()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Descartar borrador y recargar' }));
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('60');
    fireEvent.click(save);
    await waitFor(() => expect(mutations()).toHaveLength(1));
    expect(mutations()[0].body).toEqual({ cooldownMinutesBetweenBuys: 60 });
  });

  it('Salidas: deferred save cannot duplicate or change its captured pair', async () => {
    let release!: () => void;
    pendingPatch = new Promise<void>(resolve => { release = resolve; });
    const saved = vi.fn();
    const { rerender } = mount(<SalidasTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={saved} />);
    const save = screen.getByRole('button', { name: 'Guardar Configuración de Salidas' });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(mutations()).toHaveLength(1));
    rerender(<SalidasTab pair="ETH/USD" assetConfig={eth} onConfigUpdate={saved} />);
    try {
      expect((screen.getByRole('button', { name: 'Guardando...' }) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText('5.5%')).toBeTruthy();
      expect(mutations()[0].url).toBe(`${prefix}/asset-configs/BTC%2FUSD`);
      expect(mutations()[0].body.takeProfitPct).toBe('4');
    } finally {
      release();
      pendingPatch = null;
    }
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(saved.mock.calls[0][0].pair).toBe('BTC/USD');
    expect(mutations()).toHaveLength(1);
    expect(screen.getByText('5.5%')).toBeTruthy();
  });

  it('Entradas: keyboard preview and pair round trip preserve isolated dirty drafts without PATCH', async () => {
    const { rerender } = mount(<EntradasTab pair="BTC/USD" assetConfig={btc as any} />);
    const slider = screen.getAllByRole('slider')[0];
    fireEvent.keyDown(slider, { key: 'ArrowLeft', code: 'ArrowLeft' });
    await waitFor(() => expect(requests.some(r => /sliderIntensity=84/.test(r.url))).toBe(true));
    const other = { ...eth, ladderAtrpConfigJson: { profile: 'balanced', sliderIntensity: 10 } };
    rerender(<EntradasTab pair="ETH/USD" assetConfig={other as any} />);
    await waitFor(() => expect(requests.some(r => /profile=balanced/.test(r.url) && /sliderIntensity=10/.test(r.url) && /ETH/.test(r.url))).toBe(true));
    rerender(<EntradasTab pair="BTC/USD" assetConfig={btc as any} />);
    expect(screen.getAllByRole('slider')[0].getAttribute('aria-valuenow')).toBe('84');
    expect(mutations()).toHaveLength(0);
  });

  it('Avanzado: invalid value and unavailable source never send defaults', async () => {
    const { rerender } = mount(<AvanzadoTab pair="BTC/USD" assetConfig={btc} onConfigUpdate={vi.fn()} />);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } });
    expect((screen.getByRole('button', { name: 'Guardar Configuración Avanzada' }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<AvanzadoTab pair="ETH/USD" assetConfig={undefined} onConfigUpdate={vi.fn()} />);
    expect(screen.getByText(/No se enviarán valores por defecto/)).toBeTruthy();
    expect(mutations()).toHaveLength(0);
  });

  it('InstitutionalDca real: five configuration sections and seven purchase subsections navigate without writes', async () => {
    mount(<InstitutionalDca />);
    pressTab('Configuración');
    await waitFor(() => expect(screen.getByText('Dinero y límites')).toBeTruthy());
    const sections = [
      [/Compras$/, 'Modo de Entrada Activo por Par'], [/Plus \/ Recovery$/, 'Compras extra y Ciclo Plus'],
      [/Distancia Dinámica$/, 'Distancia Dinámica entre Compras'], [/Ancla \/ VWAP$/, 'VWAP Anchored & Rebound'], [/General$/, 'Dinero y límites'],
    ] as const;
    for (const [name, title] of sections) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(screen.getByText(title, { exact: true })).toBeTruthy();
      expect(mutations()).toHaveLength(0);
    }
    fireEvent.click(screen.getByRole('button', { name: /Compras$/ }));
    const purchases = [
      ['Resumen / Modo', /Modo de Entrada Activo por Par/], ['Asistida', /ENTRADA ASISTIDA$/],
      ['Dinámica', /Parámetros configurados — no activos mientras el modo sea Asistida/],
      ['Confluencia', /MOTOR DE CONFLUENCIA$/], ['Trailing Buy', /TRAILING BUY$/],
      ['Safety Buys', /Máx. safety orders/], ['Diagnóstico', /DIAGNÓSTICO \/ RESULTADO EFECTIVO$/],
    ] as const;
    for (const [name, title] of purchases) {
      fireEvent.click(screen.getByRole('button', { name, exact: true }));
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
      expect(mutations()).toHaveLength(0);
    }
  });

  it('InstitutionalDca real cycle: exit dialog is unique and closes without an instruction', async () => {
    cycleFixtures = [cycleSnapshot];
    mount(<InstitutionalDca />);
    pressTab('Ciclos abiertos');
    await waitFor(() => expect(screen.getByText('BTC/USD', { exact: true, selector: 'span.text-sm' })).toBeTruthy());
    fireEvent.click(screen.getByText('BTC/USD', { exact: true, selector: 'span.text-sm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Programar salida', exact: true }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(mutations()).toHaveLength(0);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
    expect(mutations()).toHaveLength(0);
  });

  it('InstitutionalDca legacy: cycle jump reaches all four actual adaptive tabs without writes', async () => {
    cycleFixtures = [cycleSnapshot];
    mount(<InstitutionalDca />);
    pressTab('Ciclos abiertos');
    const cycleLabel = await screen.findByText('BTC/USD', { exact: true, selector: 'span.text-sm' });
    fireEvent.click(cycleLabel);
    fireEvent.click(screen.getByRole('button', { name: 'Editar Take Profit', exact: true }));
    await waitFor(() => expect(screen.getByTestId('subtab-salidas').getAttribute('data-state')).toBe('active'));
    for (const id of ['entradas', 'salidas', 'ejecucion', 'avanzado']) {
      const tab = screen.getByTestId(`subtab-${id}`);
      fireEvent.mouseDown(tab, { button: 0, ctrlKey: false });
      expect(tab.getAttribute('data-state')).toBe('active');
      expect(mutations()).toHaveLength(0);
    }
  });

  it.each([
    ['Cerrar posición', 'Cerrar posición manualmente'],
    ['Desactivar duración', 'Desactivar cierre por duración'],
  ])('CycleDetailRow %s: confirmation must be unique and cancellation must not write', async (trigger, title) => {
    cycleFixtures = [cycleSnapshot];
    mount(<InstitutionalDca />);
    pressTab('Ciclos abiertos');
    fireEvent.click(await screen.findByText('BTC/USD', { exact: true, selector: 'span.text-sm' }));
    fireEvent.click(screen.getByRole('button', { name: trigger, exact: true }));
    expect(screen.getAllByRole('heading', { name: title, exact: true })).toHaveLength(1);
    expect(mutations()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar', exact: true }));
    expect(screen.queryAllByRole('heading', { name: title, exact: true })).toHaveLength(0);
    expect(mutations()).toHaveLength(0);
  });

  it('Transport refuses every non-fixture origin', async () => {
    await expect(fetch('https://invalid.example/')).rejects.toThrow('TANGO_NETWORK_FORBIDDEN');
  });
});

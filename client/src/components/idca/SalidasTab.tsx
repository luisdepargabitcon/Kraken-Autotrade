import React, { useRef, useState } from 'react';
import { useIdcaPairDraft } from '@/hooks/useIdcaPairDraft';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Shield, Target, TrendingUp, AlertTriangle, Info } from 'lucide-react';
import { useIdcaConfig, useUpdateAssetConfig, useUpdateIdcaConfig, useIdcaEffectiveEntryConfig } from '@/hooks/useInstitutionalDca';

interface SalidasTabProps {
  pair: string;
  assetConfig: any;
  onConfigUpdate: (updates: any) => void;
}

export const SalidasTab: React.FC<SalidasTabProps> = ({ pair, assetConfig, onConfigUpdate }) => {
  const source = {
    breakEvenEnabled: assetConfig?.breakevenEnabled ?? true,
    takeProfitPct: parseFloat(assetConfig?.takeProfitPct ?? ""),
    dynamicTpEnabled: assetConfig?.dynamicTakeProfit ?? true,
  };
  const { value: localConfig, setValue: setLocalConfig, reset, conflict } = useIdcaPairDraft(
    pair, source, JSON.stringify([assetConfig?.updatedAt ?? null, source])
  );
  const [isLoading, setIsLoading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saving = useRef(false);
  const updateConfig = useUpdateAssetConfig();
  const { data: globalConfig } = useIdcaConfig();
  const updateGlobalConfig = useUpdateIdcaConfig();
  const exitPolicy = ((globalConfig?.entryUiJson as any)?.exitPolicy ?? {}) as Record<string, unknown>;
  const candidateEnabled = exitPolicy.enabled === true && exitPolicy.version === 'idca_exit_v4_candidate';
  const [policyEnabled, setPolicyEnabled] = useState(candidateEnabled);
  const [smartEnabled, setSmartEnabled] = useState(exitPolicy.smartExitEnabled === true);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const sx = (exitPolicy.smartExit ?? {}) as Record<string, unknown>;
  const ep = (k: string, d: string) => String(exitPolicy[k] ?? d);
  const [form, setForm] = useState({
    adaptiveTrailingEnabled: exitPolicy.adaptiveTrailingEnabled === true,
    trailingAtrMinPct: ep('trailingAtrMinPct', ''),
    trailingAtrMaxPct: ep('trailingAtrMaxPct', ''),
    chandelierEnabled: exitPolicy.chandelierEnabled === true,
    chandelierLookback: ep('chandelierLookback', ''),
    chandelierAtrMult: ep('chandelierAtrMult', ''),
    profitLockEnabled: exitPolicy.profitLockEnabled === true,
    profitLockStartPct: ep('profitLockStartPct', ''),
    profitLockLockPct: ep('profitLockLockPct', ''),
    momentumExitEnabled: exitPolicy.momentumExitEnabled === true,
    momentumLookback: ep('momentumLookback', ''),
    marketStructureExitEnabled: exitPolicy.marketStructureExitEnabled === true,
    structureLookback: ep('structureLookback', ''),
    exitScoreThresholdBase: String(sx.exitScoreThresholdBase ?? ''),
    confirmationCycles: String(sx.confirmationCycles ?? ''),
    feeBandPct: String(sx.feeBandPct ?? ''),
  });
  const globalMode = (globalConfig as any)?.mode ?? 'disabled';
  // Draft (local toggles) vs persisted+engine-effective (server readback).
  const draftEffective = policyEnabled && globalMode === 'simulation' ? 'candidate (simulation only)' : 'legacy';
  const { data: effectiveCfg } = useIdcaEffectiveEntryConfig();
  const exitReadback = effectiveCfg?.pairs?.find(p => p.pair === pair)?.exitPolicy;
  const sxDiag = (exitReadback?.diagnostics ?? null) as any;
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm(f => ({ ...f, [k]: e.target.value }));
  const paramRow = (label: string, key: keyof typeof form) => (
    <div className="flex items-center justify-between" key={key}>
      <label className="text-sm text-gray-400">{label}</label>
      <input type="number" step="any" className="w-24 rounded border border-gray-700 bg-transparent px-2 py-1 text-sm font-mono"
        value={form[key] as string} onChange={set(key)} disabled={isLoading} />
    </div>
  );

  const handleSave = async () => {
    if (saving.current || conflict || !assetConfig || !Number.isFinite(localConfig.takeProfitPct)) return;
    saving.current = true;
    setSaveError(null);
    setIsLoading(true);
    try {
      await updateConfig.mutateAsync({
        pair,
        breakevenEnabled: localConfig.breakEvenEnabled,
        takeProfitPct: String(localConfig.takeProfitPct),
        dynamicTakeProfit: localConfig.dynamicTpEnabled,
      });
      reset(pair);
      onConfigUpdate({ pair, breakevenEnabled: localConfig.breakEvenEnabled, takeProfitPct: String(localConfig.takeProfitPct), dynamicTakeProfit: localConfig.dynamicTpEnabled });
    } catch (error) {
      console.error('Error saving exit config:', error);
      setSaveError('No se pudo guardar. El borrador se conserva para revisar o reintentar.');
    } finally {
      saving.current = false;
      setIsLoading(false);
    }
  };

  if (!assetConfig || !Number.isFinite(source.takeProfitPct)) return <Alert><AlertDescription>Configuración de salidas no disponible. No se enviarán valores por defecto.</AlertDescription></Alert>;

  return (
    <div className="space-y-6">
      {conflict && <Alert variant="destructive"><AlertDescription>La configuración del servidor cambió. Revisa los valores antes de guardar.<Button variant="outline" onClick={() => reset()}>Descartar borrador y recargar</Button></AlertDescription></Alert>}
      {saveError && <Alert variant="destructive"><AlertDescription>{saveError}</AlertDescription></Alert>}
      {/* Estado real: redirigir a Ciclos abiertos */}
      <Alert>
        <Info className="h-4 w-4" />
        <AlertDescription>
          El estado activo de protecciones (BE armado, trailing activo, precio TP) se muestra en{' '}
          <strong>Ciclos abiertos</strong> para cada ciclo en tiempo real.
        </AlertDescription>
      </Alert>

      {/* Fail-Safe — siempre activo, no configurable desde UI */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            Fail-Safe (Protección extrema)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-2.5 h-2.5 rounded-full bg-green-500 flex-shrink-0" />
            <div>
              <div className="font-medium text-sm">Siempre activado por seguridad</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                El Fail-Safe del motor IDCA está siempre activo. Los umbrales exactos están 
                en backend y requieren migración DB para ser configurables desde UI.
              </div>
            </div>
          </div>
          <Alert className="border-amber-500/30 bg-amber-500/5 py-2">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            <AlertDescription className="text-xs text-amber-300">
              Pendiente de implementación backend. No configurable actualmente desde esta pantalla.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      {/* Break-Even — breakevenEnabled persiste en backend */}
      <Card id="idca-config-break-even">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-blue-500" />
            Break-Even (Proteger capital)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">Break-Even Activado</div>
              <div className="text-sm text-gray-500">Protege el capital invertido</div>
            </div>
            <Switch
              disabled={isLoading}
              checked={localConfig.breakEvenEnabled}
              onCheckedChange={(checked) => setLocalConfig(prev => ({ ...prev, breakEvenEnabled: checked }))}
            />
          </div>
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>
              Activación de protección y buffer BE neto se configuran en{' '}
              <strong>Configuración → Cuándo vender</strong>.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      {/* Trailing — informativo, valor configurado en Configuración */}
      <Card id="idca-config-trailing-margin">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-green-500" />
            Trailing (Seguir ganancias)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>
              Margen del trailing y activación del trailing se configuran en{' '}
              <strong>Configuración → Cuándo vender</strong>. El trailing se activa automáticamente 
              cuando el ciclo supera el umbral de activación configurado.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      {/* Take Profit — takeProfitPct y dynamicTakeProfit persisten en backend */}
      <Card id="idca-config-take-profit">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Target className="h-5 w-5 text-purple-500" />
            Take Profit
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <div className="flex justify-between items-center mb-2">
              <label className="text-sm font-medium">Take Profit Base</label>
              <span className="text-sm font-mono">{localConfig.takeProfitPct}%</span>
            </div>
            <Slider
              disabled={isLoading}
              value={[localConfig.takeProfitPct]}
              onValueChange={([value]) => setLocalConfig(prev => ({ ...prev, takeProfitPct: value }))}
              min={1}
              max={15}
              step={0.5}
              className="w-full"
            />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">TP Dinámico</div>
              <div className="text-sm text-gray-500">Ajusta TP según volatilidad y compras realizadas</div>
            </div>
            <Switch
              disabled={isLoading}
              checked={localConfig.dynamicTpEnabled}
              onCheckedChange={(checked) => setLocalConfig(prev => ({ ...prev, dynamicTpEnabled: checked }))}
            />
          </div>
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>
              Guardrails del TP dinámico (min/max por par y ciclo) se configuran en{' '}
              <strong>Configuración → Cuándo vender → Ajustes finos TP dinámico</strong>.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      {/* SMART EXIT (experimental) — persisted via entryUiJson.exitPolicy; effective only in simulation */}
      <Card id="idca-config-smart-exit">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-orange-500" />
            SMART EXIT (experimental — candidate only)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert className="border-amber-500/30 bg-amber-500/5 py-2">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            <AlertDescription className="text-xs text-amber-300">
              Experimental candidate policy — effective ONLY in simulation mode. REAL/live stays on legacy exits.
              Order Flow is gated off (no reliable source).
            </AlertDescription>
          </Alert>
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">Candidate exit policy</div>
              <div className="text-sm text-gray-500">Adaptive trailing / ATR-Chandelier / profit lock</div>
            </div>
            <Switch
              disabled={isLoading}
              checked={policyEnabled}
              onCheckedChange={setPolicyEnabled}
            />
          </div>
          <div className="flex items-center justify-between">
            <div>
              <div className="font-medium">SMART EXIT</div>
              <div className="text-sm text-gray-500">Score + regime thresholds + confirmations + fee-band</div>
            </div>
            <Switch
              disabled={isLoading || !policyEnabled}
              checked={smartEnabled}
              onCheckedChange={setSmartEnabled}
            />
          </div>
          <div className="text-xs space-y-1">
            <div>
              <span className="text-muted-foreground">Draft policy: </span>
              <span className="font-mono">{draftEffective}</span>
              {policyEnabled && globalMode !== 'simulation' && (
                <span className="text-amber-300"> — blocked in {globalMode}: candidate runs only in simulation; REAL stays legacy.</span>
              )}
            </div>
            <div>
              <span className="text-muted-foreground">Engine effective (readback): </span>
              {exitReadback ? (
                <span className="font-mono">{exitReadback.effective} ({exitReadback.version})</span>
              ) : (
                <span className="text-muted-foreground">unavailable — engine readback not reported</span>
              )}
            </div>
            {exitReadback?.reasons?.length ? (
              <div className="text-muted-foreground">Reasons: <span className="font-mono">{exitReadback.reasons.join(', ')}</span></div>
            ) : null}
            {exitReadback?.diagnosticsAvailable && sxDiag ? (
              <div className="text-muted-foreground font-mono text-[11px]">
                floor={sxDiag.effectiveProtectiveFloor != null ? String(sxDiag.effectiveProtectiveFloor) : '—'}
                {' · '}pnl={typeof sxDiag.pnlPct === 'number' ? sxDiag.pnlPct.toFixed(2) + '%' : '—'}
                {' · '}data={typeof sxDiag.dataQuality === 'object' && sxDiag.dataQuality ? String((sxDiag.dataQuality as any).reason ?? 'ok') : '—'}
                {sxDiag.smartExit ? ` · score=${String(sxDiag.smartExit.score)}/${String(sxDiag.smartExit.threshold)} ${String(sxDiag.smartExit.regime)} conf=${String(sxDiag.smartExit.confirmationProgress)}/${String(sxDiag.smartExit.confirmationRequired)}` : ''}
                {sxDiag.durableFloor ? ` · durable=${String((sxDiag.durableFloor as any).reason)}` : ''}
              </div>
            ) : (
              <div className="text-muted-foreground">Engine diagnostics: unavailable (no candidate evaluation yet in this process)</div>
            )}
            {exitReadback && <div className="text-muted-foreground">asOf: <span className="font-mono">{exitReadback.asOf}</span></div>}
          </div>
          <div className="space-y-2 rounded border border-gray-800 p-3">
            <div className="text-xs font-medium text-muted-foreground">Candidate protective variants — executable only with explicit parameters (otherwise advisory)</div>
            <div className="flex items-center justify-between">
              <div className="text-sm">Adaptive trailing (ATR)</div>
              <Switch disabled={isLoading || !policyEnabled} checked={form.adaptiveTrailingEnabled} onCheckedChange={v => setForm(f => ({ ...f, adaptiveTrailingEnabled: v }))} />
            </div>
            {form.adaptiveTrailingEnabled && <>{paramRow('Trailing min % (ATR floor)', 'trailingAtrMinPct')}{paramRow('Trailing max % (ATR cap)', 'trailingAtrMaxPct')}</>}
            <div className="flex items-center justify-between">
              <div className="text-sm">Chandelier Exit</div>
              <Switch disabled={isLoading || !policyEnabled} checked={form.chandelierEnabled} onCheckedChange={v => setForm(f => ({ ...f, chandelierEnabled: v }))} />
            </div>
            {form.chandelierEnabled && <>{paramRow('Lookback (candles)', 'chandelierLookback')}{paramRow('ATR multiplier', 'chandelierAtrMult')}</>}
            <div className="flex items-center justify-between">
              <div className="text-sm">Profit Lock (progressive)</div>
              <Switch disabled={isLoading || !policyEnabled} checked={form.profitLockEnabled} onCheckedChange={v => setForm(f => ({ ...f, profitLockEnabled: v }))} />
            </div>
            {form.profitLockEnabled && <>{paramRow('Activation peak %', 'profitLockStartPct')}{paramRow('Locked share of peak %', 'profitLockLockPct')}</>}
            <div className="flex items-center justify-between">
              <div className="text-sm">Momentum evidence (advisory)</div>
              <Switch disabled={isLoading || !policyEnabled} checked={form.momentumExitEnabled} onCheckedChange={v => setForm(f => ({ ...f, momentumExitEnabled: v }))} />
            </div>
            {form.momentumExitEnabled && paramRow('Lookback (candles)', 'momentumLookback')}
            <div className="flex items-center justify-between">
              <div className="text-sm">Market structure evidence (advisory)</div>
              <Switch disabled={isLoading || !policyEnabled} checked={form.marketStructureExitEnabled} onCheckedChange={v => setForm(f => ({ ...f, marketStructureExitEnabled: v }))} />
            </div>
            {form.marketStructureExitEnabled && paramRow('Lookback (candles)', 'structureLookback')}
          </div>
          {smartEnabled && (
            <div className="space-y-2 rounded border border-gray-800 p-3">
              <div className="text-xs font-medium text-muted-foreground">SMART EXIT engine parameters — required for execution (missing → advisory only)</div>
              {paramRow('Exit score threshold (base)', 'exitScoreThresholdBase')}
              {paramRow('Confirmation cycles', 'confirmationCycles')}
              {paramRow('Fee band %', 'feeBandPct')}
            </div>
          )}
          {policyError && <Alert variant="destructive"><AlertDescription>{policyError}</AlertDescription></Alert>}
          <Button
            variant="outline"
            disabled={isLoading}
            onClick={async () => {
              setPolicyError(null);
              try {
                const existing = ((globalConfig?.entryUiJson as any) ?? {});
                await updateGlobalConfig.mutateAsync({
                  entryUiJson: {
                    ...existing,
                    exitPolicy: {
                      ...(existing.exitPolicy ?? {}),
                      enabled: policyEnabled,
                      version: policyEnabled ? 'idca_exit_v4_candidate' : 'legacy',
                      smartExitEnabled: smartEnabled,
                      smartExit: {
                        ...(existing.exitPolicy?.smartExit ?? {}),
                        exitScoreThresholdBase: num(form.exitScoreThresholdBase),
                        confirmationCycles: num(form.confirmationCycles),
                        feeBandPct: num(form.feeBandPct),
                      },
                      adaptiveTrailingEnabled: form.adaptiveTrailingEnabled,
                      trailingAtrMinPct: num(form.trailingAtrMinPct),
                      trailingAtrMaxPct: num(form.trailingAtrMaxPct),
                      chandelierEnabled: form.chandelierEnabled,
                      chandelierLookback: num(form.chandelierLookback),
                      chandelierAtrMult: num(form.chandelierAtrMult),
                      profitLockEnabled: form.profitLockEnabled,
                      profitLockStartPct: num(form.profitLockStartPct),
                      profitLockLockPct: num(form.profitLockLockPct),
                      momentumExitEnabled: form.momentumExitEnabled,
                      momentumLookback: num(form.momentumLookback),
                      marketStructureExitEnabled: form.marketStructureExitEnabled,
                      structureLookback: num(form.structureLookback),
                      orderFlowExitEnabled: false,
                    },
                  },
                });
              } catch (e) {
                setPolicyError('Failed to save exit policy. Draft preserved.');
              }
            }}
          >
            Save SMART EXIT policy
          </Button>
        </CardContent>
      </Card>

      {/* OCO — pendiente backend, no funcional */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-indigo-500" />
            OCO Lógico (One-Cancels-Other)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription className="text-xs">
              OCO arbitration is active in the unified exit manager: when several exit
              signals coincide, only the highest-priority one executes (fail-safe &gt;
              trailing &gt; TP/BE &gt; SMART). One exit decision per cycle evaluation.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      {/* Botones de acción */}
      <div className="flex gap-4">
        <Button onClick={handleSave} disabled={isLoading || conflict} className="flex-1">
          {isLoading ? 'Guardando...' : 'Guardar Configuración de Salidas'}
        </Button>
      </div>
    </div>
  );
};

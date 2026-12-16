/**
 * EntradasTab — Pestaña de configuración de entradas con ladder ATRP
 * 
 * Características:
 * - Preview real de ladder ATRP inteligente
 * - Perfiles predefinidos (Agresiva / Equilibrada / Conservadora / Custom)
 * - Slider maestro de intensidad (0-100)
 * - Visualización de niveles con precios y %
 * - Configuración de trailing buy nivel 1
 */
import React, { useRef } from "react";
import { useIdcaPairDraft } from "@/hooks/useIdcaPairDraft";
import { buildLadderAtrpPatchBody, buildTrailingBuyPatchBody } from "./entradasPatch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertCircle, Settings, Play, Pause } from "lucide-react";
import { 
  useIdcaConfig,
  useUpdateIdcaConfig,
  useIdcaEffectiveEntryConfig,
  useLadderPreview, 
  useMarketContextPreview,
  useUpdateLadderAtrpConfig,
  useUpdateTrailingBuyLevel1Config,
  type LadderPreview,
  type MarketContextPreview,
  type IdcaAssetConfig 
} from "@/hooks/useInstitutionalDca";

type LadderProfile = "aggressive" | "balanced" | "conservative" | "custom";

interface EntradasTabProps {
  assetConfig: IdcaAssetConfig;
  pair: string;
}

export function EntradasTab({ assetConfig, pair }: EntradasTabProps) {

  const persisted = assetConfig.ladderAtrpConfigJson;
  const source = {
    profile: (persisted?.profile ?? "balanced") as LadderProfile,
    sliderIntensity: persisted?.sliderIntensity ?? 50,
    ladderEnabled: assetConfig.ladderAtrpEnabled ?? false,
    depthMode: (persisted?.depthMode ?? "normal") as "normal" | "deep" | "manual",
    targetCoveragePct: persisted?.targetCoveragePct ?? 8,
    // Coeficientes manuales por nivel
    manualLevelEnabled: persisted?.manualLevelEnabled ?? false,
    manualMultipliers: persisted?.manualMultipliers ?? [0.8, 1.2, 1.6, 2.0, 2.4],
    manualSizeDistribution: persisted?.manualSizeDistribution ?? [25, 25, 20, 15, 15],
  };
  const ladderDraft = useIdcaPairDraft(pair, source, JSON.stringify([assetConfig.updatedAt ?? null, source]));
  const { profile, sliderIntensity, ladderEnabled, depthMode, targetCoveragePct, manualLevelEnabled, manualMultipliers, manualSizeDistribution } = ladderDraft.value;
  const setProfile = ladderDraft.field("profile"), setSliderIntensity = ladderDraft.field("sliderIntensity");
  const setLadderEnabled = ladderDraft.field("ladderEnabled"), setDepthMode = ladderDraft.field("depthMode");
  const setTargetCoveragePct = ladderDraft.field("targetCoveragePct"), setManualLevelEnabled = ladderDraft.field("manualLevelEnabled");
  const setManualMultipliers = ladderDraft.field("manualMultipliers"), setManualSizeDistribution = ladderDraft.field("manualSizeDistribution");
  const savingLadder = useRef(false), savingTrailing = useRef(false);
  
  // Queries
  const ladderPreview = useLadderPreview(pair, profile, sliderIntensity, depthMode, targetCoveragePct, manualLevelEnabled, manualLevelEnabled ? manualMultipliers : undefined, manualLevelEnabled ? manualSizeDistribution : undefined);
  const marketContext = useMarketContextPreview(pair);
  const updateLadderConfig = useUpdateLadderAtrpConfig();
  const updateTrailingBuyConfig = useUpdateTrailingBuyLevel1Config();

  // Trailing buy state
  const trailingBuyConfig = assetConfig.trailingBuyLevel1ConfigJson;
  const trailingSource = {
    trailingBuyEnabled: trailingBuyConfig?.enabled ?? false,
    triggerLevel: trailingBuyConfig?.triggerLevel ?? 0,
    trailingMode: (trailingBuyConfig?.trailingMode ?? "rebound_pct") as "rebound_pct" | "atrp_fraction",
    trailingValue: trailingBuyConfig?.trailingValue ?? 0.3,
    maxWaitMinutes: trailingBuyConfig?.maxWaitMinutes ?? 60,
    cancelOnRecovery: trailingBuyConfig?.cancelOnRecovery ?? true,
  };
  const trailingDraft = useIdcaPairDraft(pair, trailingSource, JSON.stringify([assetConfig.updatedAt ?? null, trailingSource]));
  const { trailingBuyEnabled, triggerLevel, trailingMode, trailingValue, maxWaitMinutes, cancelOnRecovery } = trailingDraft.value;
  const setTrailingBuyEnabled = trailingDraft.field("trailingBuyEnabled"), setTriggerLevel = trailingDraft.field("triggerLevel");
  const setTrailingMode = trailingDraft.field("trailingMode"), setTrailingValue = trailingDraft.field("trailingValue");
  const setMaxWaitMinutes = trailingDraft.field("maxWaitMinutes"), setCancelOnRecovery = trailingDraft.field("cancelOnRecovery");

  // Get profile color
  const getProfileColor = (p: LadderProfile) => {
    switch (p) {
      case "aggressive": return "text-red-600 bg-red-50 border-red-200";
      case "balanced": return "text-blue-600 bg-blue-50 border-blue-200";
      case "conservative": return "text-green-600 bg-green-50 border-green-200";
      case "custom": return "text-purple-600 bg-purple-50 border-purple-200";
    }
  };

  // Handle ladder config update
  const handleSaveLadderConfig = () => {
    if (savingLadder.current || ladderDraft.conflict || ladderPreview.isFetching || !ladderPreview.data) return;
    // Validar suma de tamaños si manualLevelEnabled=true
    if (manualLevelEnabled) {
      const sizeSum = manualSizeDistribution.reduce((a, b) => a + b, 0);
      if (Math.abs(sizeSum - 100) > 0.1) {
        alert(`La suma de tamaños debe ser 100%. Actual: ${sizeSum}%`);
        return;
      }
      
      // Validar multiplicadores positivos
      if (manualMultipliers.some(m => m <= 0 || isNaN(m))) {
        alert("Todos los multiplicadores ATRP deben ser positivos");
        return;
      }
    }
    
    // Validar effectiveMultipliers con fallback seguro
    const previewMultipliers = ladderPreview.data?.levels?.map(l => l.atrpMultiplier);
    const hasValidMultipliers = previewMultipliers && 
      previewMultipliers.length > 0 && 
      previewMultipliers.every(m => m != null && !isNaN(m) && m > 0);
    
    const effectiveMultipliers = hasValidMultipliers 
      ? previewMultipliers 
      : [0.8, 1.2, 1.6, 2.0, 2.4];

    // PATCH reemplaza el objeto JSON completo: conservar los campos que la UI
    // no edita (p.ej. baseMultiplier, sizeDistribution, minDipPct...) para no
    // sobrescribirlos silenciosamente con defaults al guardar.
    const config = buildLadderAtrpPatchBody({
      persisted, ladderEnabled, profile, sliderIntensity, depthMode, targetCoveragePct,
      manualLevelEnabled, manualMultipliers, manualSizeDistribution, effectiveMultipliers,
    });

    savingLadder.current = true;
    updateLadderConfig.mutate({ pair, config }, {
      onSuccess: () => ladderDraft.reset(pair, ladderDraft.value),
      onSettled: () => { savingLadder.current = false; },
    });
  };

  // Handle trailing buy config update
  const handleSaveTrailingBuyConfig = () => {
    if (savingTrailing.current || trailingDraft.conflict) return;
    // PATCH reemplaza el objeto JSON completo: conservar los campos que la UI
    // no edita (triggerMode, minVolumeCheck, confirmWithVwap y cualquier clave
    // futura) para no sobrescribirlos silenciosamente con defaults.
    const config = buildTrailingBuyPatchBody({
      persisted: trailingBuyConfig ?? null,
      enabled: trailingBuyEnabled,
      triggerLevel,
      trailingMode,
      trailingValue,
      maxWaitMinutes,
      cancelOnRecovery,
    });

    savingTrailing.current = true;
    updateTrailingBuyConfig.mutate({ pair, config }, {
      onSuccess: () => trailingDraft.reset(pair, trailingDraft.value),
      onSettled: () => { savingTrailing.current = false; },
    });
  };

  return (
    <div className="space-y-6">
      <EntryPolicyControls pair={pair} />
      {ladderDraft.conflict && <div role="alert">La configuración ladder cambió en el servidor.<Button variant="outline" onClick={() => ladderDraft.reset()}>Descartar borrador ladder y recargar</Button></div>}
      {trailingDraft.conflict && <div role="alert">La configuración Trailing Buy cambió en el servidor.<Button variant="outline" onClick={() => trailingDraft.reset()}>Descartar borrador Trailing Buy y recargar</Button></div>}
      {/* Contexto de Mercado — movido a pestaña Resumen */}
      {marketContext.data && (
        <div className="flex items-center gap-2 px-1 py-2 text-xs text-muted-foreground border border-border/30 rounded-md bg-muted/10">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
          <span>
            Referencia{" "}
            <span className="font-mono font-semibold text-foreground">
              ${marketContext.data.anchorPrice.toLocaleString("en-US", { maximumFractionDigits: 0 })}
            </span>
            {" · "}drawdown{" "}
            <span className="font-mono font-semibold text-foreground">
              {(marketContext.data.drawdownPct ?? 0).toFixed(2)}%
            </span>
            {" · "}ATRP{" "}
            <span className="font-mono font-semibold text-foreground">
              {marketContext.data.atrPct !== undefined ? `${marketContext.data.atrPct.toFixed(2)}%` : "—"}
            </span>
            {" — "}
            <span className="text-muted-foreground/70">Detalle completo en pestaña <strong>Resumen</strong></span>
          </span>
        </div>
      )}

      {/* Ladder Configuration */}
      <Card id="idca-config-safety-ladder">
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Settings className="h-5 w-5" />
              Ladder ATRP Inteligente
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="ladder-enabled">Activar</Label>
              <Switch
                id="ladder-enabled"
                checked={ladderEnabled}
                onCheckedChange={setLadderEnabled}
              />
            </div>
          </CardTitle>
          <CardDescription>
            Sistema de entradas adaptativo basado en volatilidad ATRP
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Profile Selection */}
          <div className="space-y-2">
            <Label>Perfil de Riesgo</Label>
            <Select value={profile} onValueChange={(value: LadderProfile) => setProfile(value)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="aggressive">
                  <div className="flex items-center gap-2">
                    <Badge className="text-red-600 bg-red-50 border-red-200">Agresiva</Badge>
                    <span className="text-sm">Niveles más cercanos, mayor tamaño inicial</span>
                  </div>
                </SelectItem>
                <SelectItem value="balanced">
                  <div className="flex items-center gap-2">
                    <Badge className="text-blue-600 bg-blue-50 border-blue-200">Equilibrada</Badge>
                    <span className="text-sm">Balance entre riesgo y recompensa</span>
                  </div>
                </SelectItem>
                <SelectItem value="conservative">
                  <div className="flex items-center gap-2">
                    <Badge className="text-green-600 bg-green-50 border-green-200">Conservadora</Badge>
                    <span className="text-sm">Niveles más separados, distribución uniforme</span>
                  </div>
                </SelectItem>
                <SelectItem value="custom">
                  <div className="flex items-center gap-2">
                    <Badge className="text-purple-600 bg-purple-50 border-purple-200">Personalizada</Badge>
                    <span className="text-sm">Configuración manual avanzada</span>
                  </div>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Intensity Slider */}
          <div className="space-y-2">
            <div className="flex justify-between">
              <Label>Intensidad</Label>
              <span className="text-sm text-muted-foreground">{sliderIntensity}%</span>
            </div>
            <Slider
              value={[sliderIntensity]}
              onValueChange={(value) => setSliderIntensity(value[0])}
              max={100}
              min={0}
              step={1}
              className="w-full"
            />
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Ultra Conservador</span>
              <span>Ultra Agresivo</span>
            </div>
          </div>

          {/* Depth Mode Selector */}
          <div className="space-y-2">
            <Label>Modo de Profundidad</Label>
            <Select value={depthMode} onValueChange={(value: "normal" | "deep" | "manual") => setDepthMode(value)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="normal">
                  <div className="flex items-center gap-2">
                    <Badge className="text-blue-600 bg-blue-50 border-blue-200">Normal</Badge>
                    <span className="text-sm">Cobertura estándar según perfil</span>
                  </div>
                </SelectItem>
                <SelectItem value="deep">
                  <div className="flex items-center gap-2">
                    <Badge className="text-purple-600 bg-purple-50 border-purple-200">Profundo</Badge>
                    <span className="text-sm">Cobertura extendida hasta objetivo</span>
                  </div>
                </SelectItem>
                <SelectItem value="manual">
                  <div className="flex items-center gap-2">
                    <Badge className="text-orange-600 bg-orange-50 border-orange-200">Manual</Badge>
                    <span className="text-sm">Cobertura personalizada</span>
                  </div>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Coeficientes ATRP Manuales */}
          <div className="space-y-3 p-4 border rounded-lg bg-muted/50">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Switch
                  checked={manualLevelEnabled}
                  onCheckedChange={setManualLevelEnabled}
                />
                <Label className="font-semibold">Personalizar niveles manualmente</Label>
              </div>
              <Badge variant={manualLevelEnabled ? "default" : "secondary"}>
                {manualLevelEnabled ? "Activo" : "Automático"}
              </Badge>
            </div>
            
            {manualLevelEnabled && (
              <div className="space-y-3 pt-3 border-t">
                <div className="text-sm text-muted-foreground">
                  Configura multiplicadores ATRP y tamaños por nivel
                </div>
                <div className="space-y-2">
                  {manualMultipliers.map((mult, idx) => (
                    <div key={idx} className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center">
                      <div className="text-sm font-medium">Nivel {idx}</div>
                      <div className="space-y-1">
                        <Label className="text-xs">ATRP ×</Label>
                        <input
                          type="number"
                          step="0.1"
                          min="0.1"
                          value={mult}
                          onChange={(e) => {
                            const newMultipliers = [...manualMultipliers];
                            newMultipliers[idx] = parseFloat(e.target.value) || 0;
                            setManualMultipliers(newMultipliers);
                          }}
                          className="w-full px-2 py-1 text-sm border rounded"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Tamaño %</Label>
                        <input
                          type="number"
                          step="1"
                          min="0"
                          max="100"
                          value={manualSizeDistribution[idx]}
                          onChange={(e) => {
                            const newSizes = [...manualSizeDistribution];
                            newSizes[idx] = parseFloat(e.target.value) || 0;
                            setManualSizeDistribution(newSizes);
                          }}
                          className="w-full px-2 py-1 text-sm border rounded"
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="text-xs space-y-1">
                  <div className="flex justify-between">
                    <span>Suma tamaños:</span>
                    <span className={manualSizeDistribution.reduce((a, b) => a + b, 0) === 100 ? "text-green-600" : "text-yellow-600"}>
                      {manualSizeDistribution.reduce((a, b) => a + b, 0)}%
                    </span>
                  </div>
                  {manualSizeDistribution.reduce((a, b) => a + b, 0) !== 100 && (
                    <div className="text-yellow-600">
                      ⚠️ La suma debe ser 100%
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Target Coverage Slider (solo si depthMode es deep o manual) */}
          {(depthMode === "deep" || depthMode === "manual") && (
            <div className="space-y-2">
              <div className="flex justify-between">
                <Label>Cobertura Deseada</Label>
                <span className="text-sm text-muted-foreground">{targetCoveragePct}%</span>
              </div>
              <Slider
                value={[targetCoveragePct]}
                onValueChange={(value) => setTargetCoveragePct(value[0])}
                max={25}
                min={3}
                step={0.5}
                className="w-full"
              />
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>3%</span>
                <span>25%</span>
              </div>
            </div>
          )}

          {/* Ladder Preview */}
          {ladderPreview.isLoading ? (
            <div className="text-center py-4">Calculando ladder...</div>
          ) : ladderPreview.error ? (
            <div className="flex items-center gap-2 text-red-600">
              <AlertCircle className="h-4 w-4" />
              Error: {ladderPreview.error.message}
            </div>
          ) : ladderPreview.data ? (
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <Label>Vista Previa del Ladder</Label>
                <Badge className={getProfileColor(ladderPreview.data.profile)}>
                  {ladderPreview.data.profile} ({ladderPreview.data.sliderIntensity}%)
                </Badge>
              </div>
              
              <div className="space-y-2">
                {ladderPreview.data.levels.map((level) => (
                  <div
                    key={level.level}
                    className={`p-3 rounded-lg border ${
                      level.isActive 
                        ? 'bg-yellow-500/10 border-yellow-500/30' 
                        : 'bg-slate-800/40 border-slate-700/40'
                    }`}
                  >
                    <div className="flex justify-between items-center">
                      <div className="flex items-center gap-3">
                        <Badge variant={level.isActive ? "default" : "secondary"}>
                          Nivel {level.level}
                        </Badge>
                        <div>
                          <div className="font-semibold">
                            {level.dipPct.toFixed(2)}% dip → ${level.triggerPrice.toFixed(2)}
                          </div>
                          <div className="text-sm text-muted-foreground">
                            {level.sizePct}% del presupuesto • ATRP ×{level.atrpMultiplier != null ? level.atrpMultiplier.toFixed(2) : "—"}
                          </div>
                        </div>
                      </div>
                      {level.isActive && (
                        <Badge className="bg-yellow-500/15 text-yellow-400">
                          ACTIVO
                        </Badge>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-4 pt-4 border-t">
                <div>
                  <Label className="text-xs text-muted-foreground">Cobertura Actual</Label>
                  <div className="font-semibold text-amber-600">{ladderPreview.data.maxDrawdown.toFixed(2)}%</div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Tamaño Total</Label>
                  <div className="font-semibold text-blue-600">
                    {ladderPreview.data.totalSize}% del presupuesto
                  </div>
                </div>
              </div>

              {/* Información de profundidad */}
              {(depthMode === "deep" || depthMode === "manual") && (
                <div className="pt-2 border-t">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Label className="text-xs text-muted-foreground">Cobertura Deseada</Label>
                      <div className="font-semibold text-purple-600">{targetCoveragePct}%</div>
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">Niveles Generados</Label>
                      <div className="font-semibold">{ladderPreview.data.totalLevels}</div>
                    </div>
                  </div>
                  {ladderPreview.data.isLimitedByMaxLevels && (
                    <div className="mt-2 text-xs text-orange-600 bg-orange-50 p-2 rounded">
                      ⚠️ Cobertura limitada por número máximo de niveles
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {/* Save Button */}
          <div className="flex justify-end">
            <Button 
              onClick={handleSaveLadderConfig}
              disabled={updateLadderConfig.isPending || ladderDraft.conflict || ladderPreview.isFetching || !ladderPreview.data}
            >
              {updateLadderConfig.isPending ? "Guardando..." : "Guardar Configuración"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Trailing Buy Level 1 */}
      <Card id="idca-config-entry-patience">
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Play className="h-5 w-5" />
              Trailing Buy Nivel 1
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="trailing-enabled">Activar</Label>
              <Switch
                id="trailing-enabled"
                checked={trailingBuyEnabled}
                onCheckedChange={setTrailingBuyEnabled}
              />
            </div>
          </CardTitle>
          <CardDescription>
            Trailing buy para primera banda/primera entrada
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <Tabs defaultValue="basic" className="w-full">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="basic">Básico</TabsTrigger>
              <TabsTrigger value="advanced">Avanzado</TabsTrigger>
            </TabsList>
            
            <TabsContent value="basic" className="space-y-4">
              <div className="space-y-2">
                <Label>Nivel que activa trailing</Label>
                <Select value={triggerLevel.toString()} onValueChange={(value) => setTriggerLevel(parseInt(value))}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">Base (primera compra)</SelectItem>
                    <SelectItem value="1">Safety Order 1</SelectItem>
                    <SelectItem value="2">Safety Order 2</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Modo de Trailing</Label>
                <Select value={trailingMode} onValueChange={(value: "rebound_pct" | "atrp_fraction") => setTrailingMode(value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="rebound_pct">
                      <div className="flex flex-col">
                        <span>Rebote %</span>
                        <span className="text-sm text-muted-foreground">Disparar cuando precio rebote X%</span>
                      </div>
                    </SelectItem>
                    <SelectItem value="atrp_fraction">
                      <div className="flex flex-col">
                        <span>Fracción ATRP</span>
                        <span className="text-sm text-muted-foreground">Disparar cuando rebote fracción de ATRP</span>
                      </div>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between">
                  <Label>
                    {trailingMode === "rebound_pct" ? "Rebound %" : "Fracción ATRP"}
                  </Label>
                  <span className="text-sm text-muted-foreground">{trailingValue}</span>
                </div>
                <Slider
                  value={[trailingValue]}
                  onValueChange={(value) => setTrailingValue(value[0])}
                  max={trailingMode === "rebound_pct" ? 2.0 : 1.0}
                  min={0.1}
                  step={0.1}
                  className="w-full"
                />
              </div>
            </TabsContent>

            <TabsContent value="advanced" className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Timeout (minutos)</Label>
                  <Select value={maxWaitMinutes.toString()} onValueChange={(value) => setMaxWaitMinutes(parseInt(value))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">30 min</SelectItem>
                      <SelectItem value="60">60 min</SelectItem>
                      <SelectItem value="120">120 min</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Cancelar si recupera</Label>
                  <Switch checked={cancelOnRecovery} onCheckedChange={setCancelOnRecovery} />
                </div>
              </div>
            </TabsContent>
          </Tabs>

          {/* Save Button */}
          <div className="flex justify-end">
            <Button 
              onClick={handleSaveTrailingBuyConfig}
              disabled={updateTrailingBuyConfig.isPending || trailingDraft.conflict}
            >
              {updateTrailingBuyConfig.isPending ? "Guardando..." : "Guardar Trailing Buy"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function EntryPolicyControls({ pair }: { pair: string }) {
  const config = useIdcaConfig(), effective = useIdcaEffectiveEntryConfig(), update = useUpdateIdcaConfig();
  const raw = config.data?.entryUiJson?.entryPolicy;
  const source = { version: raw?.enabled === false ? "legacy" : raw?.version ?? "legacy", reboundVariant: raw?.reboundVariant ?? "legacy", confluenceEnforcement: raw?.confluenceEnforcement ?? "diagnostic" };
  const key = "global-entry-policy";
  const draft = useIdcaPairDraft(key, source, JSON.stringify([config.data?.updatedAt, source]));
  const p = effective.data?.pairs.find(item => item.pair === pair)?.entryPolicy;
  const locked = config.data?.mode !== "simulation" || update.isPending;
  const save = async () => {
    if (locked || draft.conflict) return;
    const submitted = { ...draft.value };
    await update.mutateAsync({ entryUiJson: { entryPolicy: { ...submitted, enabled: submitted.version === "v2_candidate" } } });
    draft.reset(key, submitted);
  };
  return <Card>
    <CardHeader><CardTitle>Entradas V2 candidatas</CardTitle><CardDescription>Configuración global aplicada por par y ruta. Solo simulación; REAL mantiene legacy.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <Label htmlFor={`idca-policy-version-${pair}`}>Política solicitada</Label>
      <Select value={draft.value.version} onValueChange={draft.field("version")} disabled={locked}>
        <SelectTrigger id={`idca-policy-version-${pair}`} aria-label="Política de entrada"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="legacy">Legacy</SelectItem><SelectItem value="v2_candidate">V2 candidata</SelectItem></SelectContent>
      </Select>
      <Label htmlFor={`idca-policy-rebound-${pair}`}>Variante de rebote solicitada</Label>
      <Select value={draft.value.reboundVariant} onValueChange={draft.field("reboundVariant")} disabled={locked || draft.value.version !== "v2_candidate"}>
        <SelectTrigger id={`idca-policy-rebound-${pair}`} aria-label="Variante de rebote"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="legacy">Legacy</SelectItem><SelectItem value="a1a_wick_geometry">A1a: geometría de mecha</SelectItem><SelectItem value="a1b_slowing_real_fall">A1b: frenado de caída real</SelectItem><SelectItem value="a1c_combined">A1c: combinada</SelectItem></SelectContent>
      </Select>
      <Label htmlFor={`idca-policy-confluence-${pair}`}>Aplicación de confluencia</Label>
      <Select value={draft.value.confluenceEnforcement} onValueChange={draft.field("confluenceEnforcement")} disabled={locked || draft.value.version !== "v2_candidate"}>
        <SelectTrigger id={`idca-policy-confluence-${pair}`} aria-label="Aplicación de confluencia"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="diagnostic">Solo diagnóstico</SelectItem><SelectItem value="enforced">Aplicada en candidata</SelectItem></SelectContent>
      </Select>
      {draft.conflict && <div role="alert">La política cambió en el servidor.<Button variant="outline" onClick={() => draft.reset()}>Recargar política</Button></div>}
      <Button disabled={locked || !draft.dirty || draft.conflict} onClick={() => { void save().catch(() => {}); }}>Guardar política candidata</Button>
      {update.error && <div role="alert">No se guardó la política: {update.error.message}</div>}
      <div role="status">{pair} · modo {config.data?.mode ?? "no disponible"} · ruta {p?.route ?? "no disponible"}<br />Solicitada: {p?.requested.version ?? "sin readback"} / {p?.requested.reboundVariant ?? "sin readback"}<br />Efectiva: {p?.effective.version ?? "sin readback"} / {p?.effective.reboundVariant ?? "sin readback"} / {p?.effective.confluenceEnforcement ?? "sin readback"}<br />Motivo: {p?.reason ?? "estado efectivo no disponible"}; señal: {p?.signal.status ?? "no disponible"} ({p?.signal.reason ?? "sin readback"})</div>
      {(config.isError || effective.isError) && <div role="alert">No se pudo verificar la configuración efectiva.</div>}
    </CardContent>
  </Card>;
}

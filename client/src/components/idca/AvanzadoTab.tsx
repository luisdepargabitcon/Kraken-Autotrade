import React, { useRef, useState } from 'react';
import { useIdcaPairDraft } from '@/hooks/useIdcaPairDraft';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Settings, AlertTriangle, Info } from 'lucide-react';
import { useUpdateAssetConfig } from '@/hooks/useInstitutionalDca';

interface AvanzadoTabProps {
  pair: string;
  assetConfig: any;
  onConfigUpdate: (updates: any) => void;
}

export const AvanzadoTab: React.FC<AvanzadoTabProps> = ({ pair, assetConfig, onConfigUpdate }) => {
  const source = parseInt(String(assetConfig?.cooldownMinutesBetweenBuys ?? ""), 10);
  const { value: cooldownMinutes, setValue: setCooldownMinutes, reset, conflict } = useIdcaPairDraft(
    pair, source, JSON.stringify([assetConfig?.updatedAt ?? null, source])
  );
  const [isLoading, setIsLoading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saving = useRef(false);
  const updateConfig = useUpdateAssetConfig();
  const valid = Number.isInteger(cooldownMinutes) && cooldownMinutes >= 1 && cooldownMinutes <= 1440;

  const handleSave = async () => {
    if (saving.current || conflict || !assetConfig || !valid) return;
    saving.current = true;
    setSaveError(null);
    setIsLoading(true);
    try {
      await updateConfig.mutateAsync({
        pair,
        cooldownMinutesBetweenBuys: cooldownMinutes,
      });
      reset(pair);
      onConfigUpdate({ pair, cooldownMinutesBetweenBuys: cooldownMinutes });
    } catch (error) {
      console.error('Error saving advanced config:', error);
      setSaveError('No se pudo guardar. El borrador se conserva para revisar o reintentar.');
    } finally {
      saving.current = false;
      setIsLoading(false);
    }
  };

  if (!assetConfig || !Number.isFinite(source)) return <Alert><AlertDescription>Configuración avanzada no disponible. No se enviarán valores por defecto.</AlertDescription></Alert>;

  return (
    <div className="space-y-6">
      {conflict && <Alert variant="destructive"><AlertDescription>La configuración del servidor cambió. Revisa los valores antes de guardar.<Button variant="outline" onClick={() => reset()}>Descartar borrador y recargar</Button></AlertDescription></Alert>}
      {saveError && <Alert variant="destructive"><AlertDescription>{saveError}</AlertDescription></Alert>}
      {/* Cooldown — persiste en backend */}
      <Card id="idca-config-cooldown">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5" />
            Cooldown entre Compras
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label className="text-sm font-medium">Cooldown (minutos)</Label>
            <Input
              type="number"
              disabled={isLoading}
              value={cooldownMinutes}
              onChange={(e) => setCooldownMinutes(parseInt(e.target.value) || 0)}
              min={1}
              max={1440}
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Tiempo mínimo entre compras consecutivas para este par.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Redirects */}
      <Alert>
        <Info className="h-4 w-4" />
        <AlertDescription>
          Máximo Safety Orders, Confirmar rebote y Rebote mínimo se configuran en{' '}
          <strong>Configuración → Cuándo comprar</strong>.
        </AlertDescription>
      </Alert>

      <Alert>
        <Info className="h-4 w-4" />
        <AlertDescription>
          VWAP Anchored y Safety Orders dinámicas se configuran en{' '}
          <strong>Configuración → VWAP &amp; Rebound</strong>.
        </AlertDescription>
      </Alert>

      <Alert>
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>
          <strong>Nota:</strong> Modificar la configuración avanzada afecta el comportamiento del sistema.
          Verifica el impacto antes de activar trading real.
        </AlertDescription>
      </Alert>

      <div className="flex gap-4">
        <Button onClick={handleSave} disabled={isLoading || conflict || !valid} className="flex-1">
          {isLoading ? 'Guardando...' : 'Guardar Configuración Avanzada'}
        </Button>
      </div>
    </div>
  );
};

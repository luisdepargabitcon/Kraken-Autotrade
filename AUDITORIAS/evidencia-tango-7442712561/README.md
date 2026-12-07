# Evidencia TANGO 7442712561 — 2026-12-05

## Contenido
- `idca-cycles.json` / `idca-orders.json` / `idca-metrics.json`: exportacion read-only
  de staging (psql, base krakenbot_staging) ~19:30 CET. Cohorte fijada: 47 ciclos
  cerrados live. Saneada: sin raw_exchange_response_json ni notas libres.
- `reconcile-cycles.mts`: replica exacta de la logica del endpoint /performance
  (routes L1200-1241 baseline) sobre las ordenes completas. exit=0, ASSERTS-OK.
- `reconciliacion-output.txt` / `reconciliacion-por-ciclo.json`: salida completa
  47 filas + agregados.
- `repro-runner.mts`: 9 aserciones con node:assert/strict (propagan exit!=0).
  `repro-runner-output.txt`: 9 PASS exit=0.
- `control-negativo-exit.txt`: exit=1 con --negative-control (demuestra propagacion).
- `src/`: funciones verbatim del baseline 3ae18319b8c0b68c9374241db65f8ef9bdd39a57
  extraidas por git show; sha256 en `entorno.txt`.
- Entorno: Node v24.12.0.

## Resultados clave
- expectancy replica -21.2940 vs endpoint -21.2942; winRate 85.1; canonicalSum=-1000.82;
  storedSum=+1870.27; delta=-2871.09 descompuesto ciclo a ciclo (ver informe seccion 4.3).
- Distancia dinamica con config completa via parser real: applied/proposed/effective
  finitos, raw y applied 2.6/3.1/2.1 para score 50/30/70.

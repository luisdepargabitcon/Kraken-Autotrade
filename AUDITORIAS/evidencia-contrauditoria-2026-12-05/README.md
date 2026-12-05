# Evidencia contraauditoria 2026-12-05

Scripts de reproduccion aislada. Los archivos fuente verbatim se extraen del baseline con:

```
git show 3ae18319b8c0b68c9374241db65f8ef9bdd39a57:shared/idcaCyclePnl.ts
git show 3ae18319b8c0b68c9374241db65f8ef9bdd39a57:server/services/institutionalDca/IdcaConfluenceEngine.ts
git show 3ae18319b8c0b68c9374241db65f8ef9bdd39a57:server/services/institutionalDca/IdcaDynamicDistanceService.ts
```

Ejecucion: node repro-pnl.mts / repro-conf-dist.mts / repro-dist2.mts (Node 24, type-stripping).
Resultados: 4/4, 2/2, 3/3 PASS. Datos sinteticos, sin DB ni exchange.

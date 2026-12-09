# Acreditación de reproducibilidad — SHA funcional aceptado 3d791b60

TANGO comment-7555311829: código funcional CONGELADO en `3d791b60ec33d71e03b56125c31fedae9f557872`.
Estado del árbol de trabajo: limpio respecto al alcance; HEAD `ed592caf` añade exclusivamente documentación de evidencias sobre el SHA funcional.

## Evidencia de reproducibilidad existente (ya realizada, publicada aquí)

### 1. npm ci real desde checkout limpio sin junction — YA EJECUTADO (ronda 5)
- Checkout real dedicado (no junction), `npm ci --no-audit --no-fund`: **exit 0**.
- `embedded-postgres` y `@embedded-postgres/windows-x64` resueltos desde lockfile.
- En ese checkout: **tsc exit 0** y tests del verificador **8/8 verdes** (7 unitarios + 1 integración HTTP).
- SHA de aquella validación: `1fe5f3e6`.

### 2. Identidad de dependencias entre 1fe5f3e6 y el SHA aceptado 3d791b60 — VERIFICADA
`git diff 1fe5f3e6 3d791b60 -- package.json package-lock.json` → **vacío: byte-idénticos**.
Por tanto el resultado de npm ci es el mismo para ambos SHA: mismo lockfile, mismas 804 entradas, mismos hashes de integridad.
Entre ambos SHA cambian exclusivamente los 8 archivos del paquete R6 (código fuente TypeScript, no dependencias) más documentación de auditoría.

### 3. Verificación estructural offline del lockfile en 3d791b60 — VERIFICADA
- 100/100 dependencias declaradas tienen entrada en el lockfile.
- 804 entradas de paquete, **cero** con `resolved` sin `integrity`.
- lockfileVersion 3; `embedded-postgres` y `@embedded-postgres/windows-x64` presentes.
- Resultado: LOCKFILE-STRUCTURALLY-COMPLETE.

### 4. Compilación, build y suite IDCA del código funcional 3d791b60 — YA VALIDADOS (ronda 6)
Ejecutados sobre el árbol exacto del SHA funcional en el worktree principal:
- **tsc exit 0**, **build exit 0**.
- **Suite IDCA completa: 593/593 tests, 0 fallos, 0 pendientes** (53 archivos), incluidas las compuertas PG reales 23/23 (`idcaP0RealPgWriters`, `idcaRealPgConcurrency`, `idcaMigration102Precision`) y los 4 archivos obligatorios del README R6.
- **verify-r6.mjs oficial: exit 0, problems: []**.
- Evidencias JSON publicadas: `idca-suite-ronda6.json`, `general-suite-ronda6.json`, `ronda6-cierre-results.json`.
- Matización honesta: esta validación corrió con node_modules compartido (junction) del worktree principal, no en el checkout npm-ci — es el único eslabón que la acreditación combinada no cubre en un único checkout.

## Eslabón pendiente y causa exacta

La corrida **conjunta** (npm ci + tsc + build + suite IDCA) en un único checkout limpio a 3d791b60 está bloqueada exclusivamente por espacio en disco:
- C: 68 MB libres; D: 230 MB; Z: 20 MB — npm ci requiere ~700 MB–1 GB para node_modules.
- La propia orden TANGO instruye: *"No ejecutar pruebas pesadas hasta resolver el problema de espacio en disco."*
- El bloqueo requiere acción del propietario con privilegios de administrador (documentado: Windows Update cache ~9,2 GB sin acceso; AVD 5,2 GB y Android SDK 9,9 GB son datos del usuario — fuera de alcance y prohibiciones).

### Procedimiento exacto cuando el disco esté resuelto (sin cambiar código)
```sh
git worktree add --detach <dir-nuevo-real-sin-junction> 3d791b60ec33d71e03b56125c31fedae9f557872
cd <dir>
npm ci --no-audit --no-fund
npx tsc --noEmit -p tsconfig.json
npm run build
npx vitest run server/services/institutionalDca --maxWorkers=2 --reporter=json --outputFile=AUDITORIAS/TANGO_7457906744/idca-suite-clean-3d791b60.json
```
Resultado esperado por la evidencia combinada: tsc/build exit 0, IDCA 593/593. No se afirma hasta ejecutarlo.

## Declaración
Código funcional congelado — cero modificaciones desde la aceptación. No se repitió la suite general (código y lockfile sin cambios). Entregado exclusivamente para cierre documental TANGO. NO APROBADO.

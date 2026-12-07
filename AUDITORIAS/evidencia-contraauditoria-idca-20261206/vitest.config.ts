import {defineConfig} from "vitest/config";
import {fileURLToPath} from "node:url";
const local=(p:string)=>fileURLToPath(new URL(p,import.meta.url));
export default defineConfig({
 resolve:{alias:[
  {find:/^@\/components\/ui\/.+$/,replacement:local("./support/ui.tsx")},
  {find:"@/hooks/useInstitutionalDca",replacement:local("./support/hooks.ts")},
  {find:"lucide-react",replacement:local("./support/icons.tsx")},
  ...["SalidasTab","AvanzadoTab","EntradasTab","EjecucionTab"].map(name=>({find:"@/components/idca/"+name,replacement:local("./source/"+name+".tsx")})),
  {find:/^@\/.*$/,replacement:local("./support/page-boundaries.tsx")},
  {find:"@shared/idcaCyclePnl",replacement:local("./support/page-boundaries.tsx")},
  {find:"wouter",replacement:local("./support/page-boundaries.tsx")}
 ]},
 test:{environment:"jsdom",include:["tests/*.test.tsx"],setupFiles:["./support/setup.ts"],fileParallelism:false},
 esbuild:{jsx:"automatic"}
});

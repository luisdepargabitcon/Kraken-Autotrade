import {readFileSync,writeFileSync} from "node:fs";
const original=readFileSync(new URL("./source/InstitutionalDca.original.tsx",import.meta.url),"utf8");
writeFileSync(new URL("./source/InstitutionalDca.test-export.tsx",import.meta.url),original+"\nexport {AdaptiveTab,CycleDetailRow,ConfigTab,DynamicDistancePanel};\n");

import {beforeEach,afterEach,vi,expect} from "vitest";
import {cleanup} from "@testing-library/react";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
const manifest=JSON.parse(readFileSync(resolve(process.cwd(),"provenance.json"),"utf8"));
for(const entry of manifest.files){
 const bytes=readFileSync(resolve(process.cwd(),entry.file));
 const blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
 if(blob!==entry.gitBlobSha)throw new Error("Unverified source snapshot: "+entry.file);
}
let networkAttempts=0;
beforeEach(()=>{
 networkAttempts=0;
 vi.stubGlobal("fetch",vi.fn(()=>{networkAttempts++;throw new Error("network blocked in audit");}));
 vi.spyOn(XMLHttpRequest.prototype,"open").mockImplementation(()=>{networkAttempts++;throw new Error("XHR blocked in audit");});
 vi.stubGlobal("WebSocket",class{constructor(){networkAttempts++;throw new Error("WebSocket blocked in audit");}});
 vi.stubGlobal("EventSource",class{constructor(){networkAttempts++;throw new Error("EventSource blocked in audit");}});
});
afterEach(()=>{cleanup();expect(networkAttempts).toBe(0);vi.restoreAllMocks();vi.unstubAllGlobals();});

expect(readFileSync(resolve(process.cwd(),"source/InstitutionalDca.test-export.tsx"),"utf8")).toBe(readFileSync(resolve(process.cwd(),"source/InstitutionalDca.original.tsx"),"utf8")+"\nexport {AdaptiveTab,CycleDetailRow,ConfigTab,DynamicDistancePanel};\n");

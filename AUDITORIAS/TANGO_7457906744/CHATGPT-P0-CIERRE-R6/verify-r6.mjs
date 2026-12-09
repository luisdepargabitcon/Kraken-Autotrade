import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
const root=execFileSync("git",["rev-parse","--show-toplevel"],{encoding:"utf8"}).trim();
const [generalFile,idcaFile]=process.argv.slice(2);
if(!generalFile||!idcaFile)throw Error("Usage: node verify-r6.mjs GENERAL.json IDCA.json");
const read=p=>JSON.parse(fs.readFileSync(p,"utf8"));
const baseline=read(path.join(root,"AUDITORIAS/TANGO_7457906744/general-suite-limited-c9f4bdf8.json"));
const oldIdca=read(path.join(root,"AUDITORIAS/TANGO_7457906744/idca-suite-ronda5.json"));
const general=read(generalFile),idca=read(idcaFile);
const norm=p=>{
 const s=p.replace(/\\/g,"/");
 const m=s.match(/\/(server|client|shared|tests|scripts|script)\//);
 if(!m)throw Error("Unrecognized test path: "+p);
 return s.slice(m.index+1);
};
const map=j=>new Map(j.testResults.map(r=>[norm(r.name),r]));
const fail=j=>[...map(j)].filter(([,r])=>r.status==="failed").map(([name,r])=>[name,r.assertionResults.filter(a=>a.status==="failed").map(a=>a.fullName).sort()]).sort((a,b)=>a[0].localeCompare(b[0]));
const missing=(a,b)=>[...map(a).keys()].filter(k=>!map(b).has(k));
const absentGeneral=missing(baseline,general),absentIdca=missing(oldIdca,idca);
const wrongFailures=JSON.stringify(fail(baseline))!==JSON.stringify(fail(general));
const problems=[];
if(absentGeneral.length)problems.push("Missing general files: "+absentGeneral.join(", "));
if(absentIdca.length)problems.push("Missing IDCA files: "+absentIdca.join(", "));
if(wrongFailures||general.numFailedTests!==43)problems.push("Historical failure set changed");
if(general.numPendingTests!==baseline.numPendingTests)problems.push("General pending count changed");
if(general.numTotalTests<baseline.numTotalTests)problems.push("General assertion count shrank");
if(idca.numFailedTests!==0||idca.numPendingTests!==0||idca.testResults.some(r=>r.status!=="passed")||idca.numPassedTests!==idca.numTotalTests||idca.numTotalTests<oldIdca.numTotalTests)problems.push("IDCA incomplete or failed");
const pg=idca.testResults.filter(r=>/idcaP0RealPgWriters|idcaRealPgConcurrency|idcaMigration102Precision/.test(r.name));
if(pg.length!==3||pg.reduce((n,r)=>n+r.assertionResults.filter(a=>a.status==="passed").length,0)<23)problems.push("Real PostgreSQL gates incomplete");
for(const name of ["idcaP0ManualEvidence.test.ts","idcaP0ManualBuyVerification.test.ts","idcaP0ManualVerifyHttp.test.ts","idcaP0RealEngineBuyPathE2E.test.ts"]){
 const r=idca.testResults.find(r=>r.name.endsWith(name));if(!r||r.status!=="passed"||!r.assertionResults.length)problems.push("Missing/failed required test: "+name);
}
console.log(JSON.stringify({general:{total:general.numTotalTests,passed:general.numPassedTests,failed:general.numFailedTests,pending:general.numPendingTests,files:general.testResults.length},idca:{total:idca.numTotalTests,passed:idca.numPassedTests,files:idca.testResults.length},missingGeneralFiles:absentGeneral,missingIdcaFiles:absentIdca,sameHistoricalFailures:!wrongFailures,problems},null,2));
if(problems.length)process.exitCode=1;

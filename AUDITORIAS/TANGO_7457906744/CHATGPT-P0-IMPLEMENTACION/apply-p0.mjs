import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const BASE = "bdc7f651f8b31bf416f6c570b5b507ba7be58d3b";
const BRANCH = "candidate/idca-accounting-p0-20261207";
const DIR = "AUDITORIAS/TANGO_7457906744/CHATGPT-P0-IMPLEMENTACION/";
const PLANS = ["01-core.json","02-fill-identity.json","03-revisions-and-child-cycles.json","04-exact-evidence-and-http.json"];
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {encoding:"utf8"}).trim();
const git = (args) => execFileSync("git", args, {cwd:root, encoding:"utf8", maxBuffer:64*1024*1024});
const args = process.argv.slice(2);
if (args.length > 1 || (args.length && !["--check","--apply"].includes(args[0]))) throw Error("Usage: node apply-p0.mjs [--check|--apply]");
const apply = args[0] === "--apply";
const normalized = s => s.replace(/\r\n/g,"\n");
const pkg = path.dirname(fileURLToPath(import.meta.url));
if (git(["branch","--show-current"]).trim() !== BRANCH) throw Error("Wrong branch; use " + BRANCH);
git(["merge-base","--is-ancestor",BASE,"HEAD"]);
if (git(["status","--porcelain","--untracked-files=normal"]).trim()) throw Error("Worktree not clean. Preserve work and use an isolated clean checkout.");
const drift = git(["diff","--name-only",BASE,"HEAD"]).trim().split(/\r?\n/).filter(Boolean);
if (drift.some(p => !p.startsWith(DIR))) throw Error("Functional tree has changed since base; stop for explicit rebase review.");
if (fs.realpathSync(pkg) !== fs.realpathSync(path.join(root,DIR))) throw Error("Unexpected package directory");
const changes = new Map(), added = new Map();
let groups = 0;
function safe(p) {
  if (typeof p !== "string" || p.includes("\\") || p.split("/").includes("..") || path.isAbsolute(p)
    || !(p.startsWith("server/services/institutionalDca/") || p === "server/routes/institutionalDca.routes.ts")
    || !p.endsWith(".ts")) throw Error("Forbidden path: " + p);
  const target = path.join(root,p);
  const parent = fs.realpathSync(path.dirname(target));
  const rel = path.relative(fs.realpathSync(root),parent);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw Error("Path outside checkout: " + p);
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw Error("Symlink: " + p);
  return target;
}
for (const n of PLANS) {
  const plan = JSON.parse(fs.readFileSync(path.join(pkg,n),"utf8"));
  if (plan.format !== 1 || plan.base !== BASE) throw Error("Invalid plan: " + n);
  for (const f of plan.files) {
    const target = safe(f.path);
    if (git(["rev-parse",BASE+":"+f.path]).trim() !== f.blob) throw Error("Base blob mismatch: " + f.path);
    let entry = changes.get(f.path);
    if (!entry) {
      const raw = fs.readFileSync(target);
      const old = normalized(raw.toString("utf8"));
      if (old !== normalized(git(["show",BASE+":"+f.path]))) throw Error("Working file mismatch: " + f.path);
      entry = {target,raw,next:old,crlf:raw.toString("utf8").includes("\r\n")};
      changes.set(f.path,entry);
    }
    for (const e of f.edits) {
      if (typeof e.before !== "string" || !e.before.length || typeof e.after !== "string" || !Number.isInteger(e.count) || e.count < 1) throw Error("Bad edit: " + f.path);
      const parts = entry.next.split(e.before);
      if (parts.length-1 !== e.count) throw Error("Anchor mismatch in "+n+": "+f.path+" expected "+e.count+" got "+(parts.length-1));
      entry.next = parts.join(e.after);
      groups++;
    }
  }
  for (const f of plan.newFiles) {
    const target = safe(f.path);
    if (fs.existsSync(target) || changes.has(f.path) || added.has(f.path) || typeof f.content !== "string") throw Error("New file conflict: "+f.path);
    added.set(f.path,{target,next:f.content});
  }
}
console.log("Preflight OK: "+groups+" edit groups; "+changes.size+" modified; "+added.size+" new.");
for (const [p,e] of [...changes,...added]) console.log(p+" sha256="+createHash("sha256").update(e.next).digest("hex"));
if (!apply) { console.log("CHECK ONLY: no files written."); process.exit(0); }
const written = [];
try {
  for (const [p,e] of changes) {
    written.push(e);
    fs.writeFileSync(e.target,e.crlf?e.next.replace(/\n/g,"\r\n"):e.next,"utf8");
  }
  for (const [p,e] of added) {
    fs.writeFileSync(e.target,e.next,{encoding:"utf8",flag:"wx"});
    written.push(e);
  }
} catch(err) {
  for (const e of written.reverse()) {
    if (e.raw) fs.writeFileSync(e.target,e.raw);
    else fs.unlinkSync(e.target);
  }
  throw err;
}
console.log("Applied locally. No commit, push, database action or deployment performed. Review diff and run all gates.");

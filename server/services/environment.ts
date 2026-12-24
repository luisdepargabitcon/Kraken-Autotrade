import { randomUUID } from "crypto";
import { hostname } from "os";
import { readFileSync } from "fs";
import { join } from "path";
import { spawnSync } from "child_process";
import { isSafeProfile } from "../config/safeProfile";

type EnvTag = "REPLIT/DEV" | "VPS/STG" | "NAS/PROD" | "LOCAL/QA";

// NEXA_ENV_LABEL (orden 8013600848): etiqueta opcional honrada SOLO bajo
// perfil seguro (isSafeProfile) y limitada a una lista blanca — la vista QA
// local no debe mostrar "NAS/PROD". Sin la variable nada cambia.
const ENV_LABEL_WHITELIST = new Set<EnvTag>(["LOCAL/QA", "VPS/STG"]);

function getPackageVersion(): string {
  try {
    const pkgPath = join(process.cwd(), "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    return pkg.version || "1.0.0";
  } catch {
    return "1.0.0";
  }
}

function getGitCommit(): string {
  // First try to read from VERSION file (created during Docker build)
  try {
    const versionPath = join(process.cwd(), "VERSION");
    const version = readFileSync(versionPath, "utf-8").trim();
    if (version && version !== "unknown") {
      return version;
    }
  } catch {
    // VERSION file doesn't exist, try git directly
  }
  
  try {
    const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8" });
    if (result.status === 0 && result.stdout) {
      return result.stdout.trim();
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

class EnvironmentService {
  private _envTag: EnvTag;
  private _instanceId: string;
  private _version: string;
  private _isReplit: boolean;
  private _isVPS: boolean;
  private _isNAS: boolean;
  private _panelUrl: string;
  private _botDisplayName: string;

  constructor() {
    this._version = `${getPackageVersion()}-${getGitCommit()}`;
    this._isReplit = !!(process.env.REPLIT_DEPLOYMENT || process.env.REPL_ID);
    this._isVPS = !!process.env.VPS_DEPLOY;
    this._isNAS = !this._isReplit && !this._isVPS;
    
    if (this._isReplit) {
      this._envTag = "REPLIT/DEV";
    } else if (this._isVPS) {
      this._envTag = "VPS/STG";
    } else {
      this._envTag = "NAS/PROD";
    }

    const envLabel = (process.env.NEXA_ENV_LABEL ?? "").trim() as EnvTag;
    if (isSafeProfile() && ENV_LABEL_WHITELIST.has(envLabel)) {
      this._envTag = envLabel;
    }
    
    this._instanceId = `${hostname().slice(0, 12)}-${process.pid}`;
    this._panelUrl = process.env.PANEL_URL || 
      (this._isReplit ? `https://${process.env.REPLIT_DEV_DOMAIN || 'panel.replit.app'}` : 
       this._isVPS ? process.env.VPS_PANEL_URL || "http://localhost:3020" :
       process.env.NAS_PANEL_URL || "http://localhost:5000");
    this._botDisplayName = process.env.BOT_DISPLAY_NAME || "WINDSURF CHESTER BOT";
  }

  get envTag(): EnvTag {
    return this._envTag;
  }

  get instanceId(): string {
    return this._instanceId;
  }

  get version(): string {
    return this._version;
  }

  get isReplit(): boolean {
    return this._isReplit;
  }

  get isVPS(): boolean {
    return this._isVPS;
  }

  get isNAS(): boolean {
    return this._isNAS;
  }

  get panelUrl(): string {
    return this._panelUrl;
  }

  get botDisplayName(): string {
    return this._botDisplayName;
  }

  getMessagePrefix(dryRun: boolean): string {
    if (this._isReplit || dryRun) {
      return `[${this._envTag}][DRY_RUN] `;
    }
    return `[${this._envTag}] `;
  }

  getInfo(): { env: EnvTag; instanceId: string; version: string; isReplit: boolean; isVPS: boolean; isNAS: boolean; panelUrl: string } {
    return {
      env: this._envTag,
      instanceId: this._instanceId,
      version: this._version,
      isReplit: this._isReplit,
      isVPS: this._isVPS,
      isNAS: this._isNAS,
      panelUrl: this._panelUrl,
    };
  }
}

export const environment = new EnvironmentService();

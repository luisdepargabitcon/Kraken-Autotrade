import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { TrailingBuyManagerClass, type TrailingBuyState } from "./TrailingBuyManager";

export interface EntrySignalScope { engine: string; pair: string; mode: string; route: string; configHash: string; effectiveConfig?: Record<string, unknown>; }
export interface EntrySignalSnapshot { version: 1; scope: EntrySignalScope; signalId: string; pending: boolean; state: TrailingBuyState | null; }
export interface EntrySignalRecord { revision: number; snapshot: EntrySignalSnapshot | null; }
export interface EntrySignalStore {
  read(key: string): Promise<EntrySignalRecord | null>;
  append(scope: EntrySignalScope, key: string, revision: number, snapshot: EntrySignalSnapshot | null): Promise<number | null>;
  reconcile(scope: EntrySignalScope, signalId: string): Promise<"filled" | "terminal_no_fill" | "unknown">;
}
function stable(value: any): any {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, stable(value[k])]));
  return value;
}
export function entrySignalConfigHash(config: unknown, asset: unknown): string {
  const parameters = (value: unknown) => value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "id" && key !== "updatedAt")) : value;
  return createHash("sha256").update(JSON.stringify(stable({ config: parameters(config), asset: parameters(asset) }))).digest("hex");
}
const entrySignalSession = new AsyncLocalStorage<symbol>();
export class EntrySignalController {
  readonly manager = new TrailingBuyManagerClass();
  readonly key: string;
  private revision = 0;
  private snapshot: EntrySignalSnapshot | null = null;
  private activeToken?: symbol;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(readonly scope: EntrySignalScope, private store: EntrySignalStore) {
    if (!scope.effectiveConfig || typeof scope.effectiveConfig !== "object" || Array.isArray(scope.effectiveConfig)) throw new Error("entry_signal_missing_effective_config");
    this.scope = JSON.parse(JSON.stringify(scope));
    this.key = JSON.stringify([scope.engine, scope.pair, scope.mode]);
  }
  get isActive() { return this.activeToken !== undefined && entrySignalSession.getStore() === this.activeToken; }
  async inspect(): Promise<{ status: string; reason: string }> {
    const record = await this.store.read(this.key);
    const s = record?.snapshot;
    if (!s) return { status: "absent", reason: "no_durable_signal" };
    if (s.version !== 1 || !s.scope?.effectiveConfig || typeof s.scope.effectiveConfig !== "object" || Array.isArray(s.scope.effectiveConfig) || !s.scope || !s.signalId || s.scope.engine !== this.scope.engine || s.scope.pair !== this.scope.pair || s.scope.mode !== this.scope.mode) return { status: "invalid", reason: "entry_signal_identity_invalid" };
    if (s.pending) return { status: "pending", reason: "authoritative_reconciliation_required" };
    if (s.scope.route !== this.scope.route || s.scope.configHash !== this.scope.configHash) return { status: "incompatible", reason: "scope_or_config_changed" };
    if (s.state && !new TrailingBuyManagerClass().restoreState(this.scope.pair, { ...s.state, pendingTrigger: true })) return { status: "invalid", reason: "entry_signal_state_corrupt" };
    if (s.state && !new TrailingBuyManagerClass().restoreState(this.scope.pair, s.state)) return { status: "expired", reason: "entry_signal_expired" };
    return { status: s.state ? "armed" : "idle", reason: "validated_signal_only" };
  }
  get signalId() { return this.snapshot?.signalId; }
  private async save(snapshot: EntrySignalSnapshot | null) {
    const revision = await this.store.append(this.scope, this.key, this.revision, snapshot);
    if (revision === null) throw new Error("entry_signal_concurrent_change");
    this.revision = revision;
    this.snapshot = snapshot;
  }
  private fresh(state: TrailingBuyState | null): EntrySignalSnapshot {
    return { version: 1, scope: JSON.parse(JSON.stringify(this.scope)), signalId: randomUUID(), pending: false, state };
  }
  async claim(): Promise<boolean> {
    if (!this.isActive || this.snapshot?.pending) return false;
    const snapshot = this.snapshot ?? this.fresh(this.manager.serializeState(this.scope.pair) ?? null);
    await this.save({ ...snapshot, pending: true, state: this.manager.serializeState(this.scope.pair) ?? null });
    return true;
  }
  async complete(): Promise<void> {
    if (!this.snapshot?.pending || await this.store.reconcile(this.scope, this.snapshot.signalId) !== "filled") return;
    await this.save(null);
    this.manager.disarm(this.scope.pair);
  }
  async run(action: () => Promise<void>): Promise<boolean> {
    const task = this.tail.then(() => this.session(action));
    this.tail = task.catch(() => {});
    return task;
  }
  private async session(action: () => Promise<void>): Promise<boolean> {
    const record = await this.store.read(this.key);
    if (record && (!Number.isSafeInteger(record.revision) || record.revision < 1)) throw new Error("entry_signal_invalid_revision");
    this.revision = record?.revision ?? 0;
    this.snapshot = record?.snapshot ?? null;
    this.manager.clearAll();
    const snapshot = this.snapshot;
    if (snapshot) {
      if (!Object.hasOwn(snapshot, "state") || !snapshot.scope?.effectiveConfig || typeof snapshot.scope.effectiveConfig !== "object" || Array.isArray(snapshot.scope.effectiveConfig) || !snapshot.scope || typeof snapshot.scope.route !== "string" || !snapshot.scope.route || typeof snapshot.scope.configHash !== "string" || !snapshot.scope.configHash || snapshot.version !== 1 || typeof snapshot.signalId !== "string" || !snapshot.signalId || typeof snapshot.pending !== "boolean" || !snapshot.scope || snapshot.scope.engine !== this.scope.engine || snapshot.scope.pair !== this.scope.pair || snapshot.scope.mode !== this.scope.mode) throw new Error("entry_signal_identity_invalid");
      if (snapshot.pending) {
        const authority = await this.store.reconcile(this.scope, snapshot.signalId);
        if (authority === "filled") { await this.save(null); return false; }
        if (authority !== "terminal_no_fill") return false;
        await this.save({ ...snapshot, pending: false, state: snapshot.state ? { ...snapshot.state, pendingTrigger: false } : null });
        return false;
      }
      if (snapshot.scope.configHash !== this.scope.configHash || snapshot.scope.route !== this.scope.route) { await this.save(null); return false; }
      if (snapshot.state) {
        if (snapshot.state.pair !== this.scope.pair || snapshot.state.pendingTrigger) throw new Error("entry_signal_state_invalid");
        if (!new TrailingBuyManagerClass().restoreState(this.scope.pair, { ...snapshot.state, pendingTrigger: true })) throw new Error("entry_signal_state_corrupt");
        if (!this.manager.restoreState(this.scope.pair, snapshot.state)) { await this.save(null); return false; }
      }
    }
    const token = Symbol("entry_signal_session");
    this.activeToken = token;
    try { await entrySignalSession.run(token, action); return true; }
    finally {
      this.activeToken = undefined;
      const state = this.manager.serializeState(this.scope.pair) ?? null;
      if (this.snapshot?.pending) {
        await this.save({ ...this.snapshot, state });
      } else if (state) {
        const previous = this.snapshot?.state;
        const rearmed = previous && (previous.armedAt !== state.armedAt || previous.referencePrice !== state.referencePrice || JSON.stringify(previous.canonicalParams) !== JSON.stringify(state.canonicalParams));
        await this.save({ ...(!this.snapshot || rearmed ? this.fresh(state) : this.snapshot), state });
      } else if (this.snapshot) await this.save(null);
    }
  }
}
const controllers = new Map<string, EntrySignalController>();
export function getEntrySignalController(scope: EntrySignalScope, store: EntrySignalStore): EntrySignalController {
  const key = JSON.stringify([scope.engine, scope.pair, scope.mode, scope.route, scope.configHash]);
  let controller = controllers.get(key);
  if (!controller) { controller = new EntrySignalController(scope, store); controllers.set(key, controller); }
  return controller;
}
export function clearEntrySignalControllersForTest() { controllers.clear(); }

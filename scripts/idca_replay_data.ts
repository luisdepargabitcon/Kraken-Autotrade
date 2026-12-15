import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export const HOUR = 3_600_000;
export const PUBLIC_ROOT = "AUDITORIAS/NEXA_INTEGRAL_2026-11-27";
export type ReplayCandle = { time: number; open: number; high: number; low: number; close: number; volume: number };
export const digest = (value: string | Buffer) => crypto.createHash("sha256").update(value).digest("hex");
export const stableDigest = (value: unknown) => digest(JSON.stringify(value));

export function validateCandles(input: ReplayCandle[], cutoff: number) {
  if (!Array.isArray(input) || !Number.isFinite(cutoff)) throw new Error("invalid_dataset_or_cutoff");
  let previous = -Infinity;
  let excludedOpen = 0;
  const closed: ReplayCandle[] = [];
  const gaps: { after: number; before: number; missingHours: number }[] = [];
  for (const c of input) {
    if (![c.time, c.open, c.high, c.low, c.close, c.volume].every(v => typeof v === "number" && Number.isFinite(v))) throw new Error("nonfinite_or_nonnumeric_candle");
    if (!Number.isInteger(c.time) || c.time < Date.UTC(2009, 0, 1) || c.time % HOUR !== 0) throw new Error("timestamp_must_be_utc_open_milliseconds_hour_aligned");
    if (c.time <= previous) throw new Error("duplicate_or_unsorted_timestamp");
    if (Math.min(c.open, c.high, c.low, c.close) <= 0 || c.volume < 0 || c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close) || c.low > c.high) throw new Error("invalid_ohlcv");
    previous = c.time;
    if (c.time + HOUR > cutoff) { excludedOpen++; continue; }
    const p = closed.at(-1);
    if (p && c.time !== p.time + HOUR) gaps.push({ after: p.time, before: c.time, missingHours: (c.time - p.time) / HOUR - 1 });
    closed.push({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
  }
  return { closed, excludedOpen, gaps };
}

export function auditPublicFile(entry: { path: string; sha256: string }) {
  const root = fs.realpathSync(path.join(PUBLIC_ROOT, "data_public"));
  const file = fs.realpathSync(entry.path);
  if (!file.startsWith(root + path.sep)) throw new Error("public_input_path_required");
  const bytes = fs.readFileSync(file);
  if (digest(bytes) !== entry.sha256) throw new Error("public_fixture_bytes_changed:" + entry.path);
  const snapshot = JSON.parse(bytes.toString("utf8"));
  const normalizedHash = stableDigest(snapshot.candles);
  if (normalizedHash !== snapshot.sha256) throw new Error("unresolved_producer_candle_hash:" + entry.path);
  const fetchedAt = Date.parse(snapshot.fetchedAt);
  if (!String(snapshot.fetchedAt).endsWith("Z") || !Number.isFinite(fetchedAt)) throw new Error("missing_utc_availability");
  const result = validateCandles(snapshot.candles, fetchedAt);
  if (snapshot.count !== snapshot.candles.length) throw new Error("count_metadata_conflict");
  if (snapshot.first !== new Date(snapshot.candles[0].time).toISOString() || snapshot.last !== new Date(snapshot.candles.at(-1).time).toISOString()) throw new Error("range_metadata_conflict");
  const source = entry.path.includes("bitstamp") ? "bitstamp" : "kraken";
  if (!(source === "bitstamp" ? snapshot.url.startsWith("https://www.bitstamp.net/api/v2/ohlc/") : snapshot.url.startsWith("https://api.kraken.com/0/public/OHLC?"))) throw new Error("source_url_conflict");
  return { ...result, metadata: { path: entry.path, source, quote: "USD", asset: entry.path.includes("ETH") ? "ETH" : "BTC", timeframeMs: HOUR, timeUnit: "UTC epoch milliseconds at open", availableAt: "open + timeframe; exclude after fetchedAt", volumeUnit: "base asset per public producer", bytes: bytes.length, byteSha256: digest(bytes), producerCandleSha256: normalizedHash, closedCandleSha256: stableDigest(result.closed), declaredProducerHashMatches: true, cutoff: snapshot.fetchedAt, originalCount: snapshot.count, closedCount: result.closed.length, excludedOpen: result.excludedOpen, gaps: result.gaps, first: new Date(result.closed[0].time).toISOString(), last: new Date(result.closed.at(-1)!.time).toISOString(), provenance: "public snapshot plus producer code; raw HTTP receipts not retained historically", originalUrl: snapshot.url } };
}

export function auditP1Inputs() {
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_ROOT, "REPLAY_CAUSAL_MANIFEST_P1.json"), "utf8"));
  return manifest.publicInputs.map(auditPublicFile) as ReturnType<typeof auditPublicFile>[];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const inputs = auditP1Inputs();
  const report = { kind: "PUBLIC_DATA_AUDIT_NOT_ECONOMIC_REPLAY", base: "5de659fd4c3c2a19ffad6b285bf675ca5c0ed1b6", producerHashSemantics: "SHA256(JSON.stringify(candles)); not wrapper bytes nor JSON.stringify(wrapper). Originals remain unchanged.", producer: "scripts/idca_signal_replay.ts sha(candles), frozen baseline", inputs: inputs.map(i => i.metadata), A0_REAL: "BLOQUEADO_DATOS" };
  const text = JSON.stringify(report);
  console.log("P2_DATA_AUDIT_SHA256=" + digest(text));
  console.log("P2_DATA_AUDIT=" + text);
}

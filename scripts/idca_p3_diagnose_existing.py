import base64
import collections
import gzip
import hashlib
import json
import math
from pathlib import Path

ROOT = Path("AUDITORIAS/TANGO_7457906744")
INPUT = ROOT / "P2_REMOTE_RUNS/49540563305/public-proxy-report.json.gz"
EXPECTED_GZIP = "414c8cbdba4ccccdacbedb2d7b0fe22e04f2ea760807a163e82fa0bafc107114"
EXPECTED_RAW = "158d6208657b277ab821daf82115921f113058b424904d563bb704d430728baa"
TOLERANCE = 1e-8

def close(actual, expected):
    assert math.isfinite(actual) and math.isfinite(expected)
    residual = actual - expected
    assert abs(residual) <= TOLERANCE, (actual, expected, residual)
    return residual

def attribute(case):
    summary = case["summary"]
    cycles = case["cycles"]
    orders = {order["id"]: order for order in case["orders"]}
    assert len(orders) == len(case["orders"])
    cycle_ids = {cycle["id"] for cycle in cycles}
    assert len(cycle_ids) == len(cycles)
    fills = [event for event in case["fillsAndDecisions"] if event["type"] == "fill"]
    assert len({fill["fillId"] for fill in fills}) == len(fills)
    exits = collections.defaultdict(set)
    buy_roles = collections.Counter()
    for fill in fills:
        order = orders[fill["orderId"]]
        assert order["pair"] == fill["pair"] and order["side"] == fill["side"]
        assert order["cycleId"] == fill["cycleId"] and fill["cycleId"] in cycle_ids
        assert fill["qty"] > 0 and fill["fee"] >= 0 and fill["feeCurrency"] == "USD"
        if fill["side"] == "SELL":
            exits[fill["cycleId"]].add(fill.get("reason") or "unknown")
        else:
            buy_roles["initial" if order["level"] == 0 else "safety"] += 1
    grouped = {}
    open_realized = []
    for cycle in cycles:
        if cycle["exitTime"] is None:
            open_realized.append(cycle["realized"])
            continue
        reasons = exits[cycle["id"]]
        reason = next(iter(reasons)) if len(reasons) == 1 else "mixed_or_unattributable"
        if len(reasons) == 1:
            assert reason == cycle["exitReason"]
        group = grouped.setdefault(reason, {"net": [], "fees": [], "hours": [], "levels": collections.Counter(), "losses": [], "wins": []})
        group["net"].append(cycle["realized"])
        group["fees"].append(cycle["fees"])
        group["hours"].append(cycle["holdingHours"])
        group["levels"][str(cycle["levelsUsed"])] += 1
        group["losses" if cycle["realized"] < 0 else "wins"].append(cycle["realized"])
    reason_rows = {reason: {"cycles":len(g["net"]), "realizedNetUsd":math.fsum(g["net"]), "cycleFeesUsd":math.fsum(g["fees"]), "grossNegativeNetUsd":math.fsum(g["losses"]), "positiveNetUsd":math.fsum(g["wins"]), "meanHours":math.fsum(g["hours"])/len(g["hours"]), "levelsUsed":dict(g["levels"])} for reason,g in grouped.items()}
    realized_closed = math.fsum(g["realizedNetUsd"] for g in reason_rows.values())
    realized_open = math.fsum(open_realized)
    residuals = {
        "realized":close(realized_closed+realized_open, summary["realizedPnlUsd"]),
        "total":close(realized_closed+realized_open+summary["unrealizedPnlUsd"],summary["totalPnlUsd"]),
        "fillFees":close(math.fsum(f["fee"] for f in fills),summary["feesPaidUsd"]),
        "cycleFees":close(math.fsum(c["fees"] for c in cycles),summary["feesPaidUsd"]),
        "equity":close(summary["equityAtEndUsd"]-len(case["pairs"])*summary["config"]["capitalPerCycleUsd"],summary["totalPnlUsd"])
    }
    negative_total = -math.fsum(g["grossNegativeNetUsd"] for g in reason_rows.values())
    for row in reason_rows.values():
        row["shareOfClosedNegativeNet"] = -row["grossNegativeNetUsd"]/negative_total if negative_total else 0
    return {"arm":case["arm"],"sourceId":case["sourceId"],"pairs":case["pairs"],"cost":case["cost"],"path":case["path"],"byExitReason":reason_rows,"openRealizedUsd":realized_open,"openUnrealizedNetUsd":summary["unrealizedPnlUsd"],"closedRealizedUsd":realized_closed,"netUsd":summary["totalPnlUsd"],"fillRoles":dict(buy_roles),"fills":len(fills),"maxDrawdownPct":summary["maxDrawdownPct"],"feesPaidUsd":summary["feesPaidUsd"],"avgCapitalImmobilizedUsd":summary["avgCapitalImmobilizedUsd"],"avgCostExposureUsd":summary["avgCostExposureUsd"],"avgHoldingHours":summary["avgHoldingHours"],"meanMaePct":summary["meanMaePct"],"meanMfePct":summary["meanMfePct"],"levelsUsed":dict(collections.Counter(str(c["levelsUsed"]) for c in cycles)),"blocked":summary["blocked"],"signalComparison":case["signalComparison"],"chronological":case["chronological"],"residuals":residuals}

def self_test():
    summary = {"config":{"capitalPerCycleUsd":100},"realizedPnlUsd":-4,"unrealizedPnlUsd":-1,"totalPnlUsd":-5,"feesPaidUsd":0.3,"equityAtEndUsd":95,"maxDrawdownPct":10,"avgCapitalImmobilizedUsd":30,"avgCostExposureUsd":25,"avgHoldingHours":2,"meanMaePct":-8,"meanMfePct":4,"blocked":{}}
    orders = [{"id":1,"cycleId":1,"pair":"BTC/USD","side":"BUY","level":0},{"id":2,"cycleId":1,"pair":"BTC/USD","side":"SELL"},{"id":3,"cycleId":2,"pair":"BTC/USD","side":"BUY","level":1}]
    fills = [{"type":"fill","fillId":str(o["id"]),"orderId":o["id"],"cycleId":o["cycleId"],"pair":o["pair"],"side":o["side"],"qty":1,"fee":0.1,"feeCurrency":"USD","reason":"fail_safe"} for o in orders]
    cycles = [{"id":1,"exitTime":2,"realized":-4,"fees":0.2,"holdingHours":2,"levelsUsed":2,"exitReason":"fail_safe"},{"id":2,"exitTime":None,"realized":0,"fees":0.1,"levelsUsed":2}]
    case = {"summary":summary,"orders":orders,"cycles":cycles,"fillsAndDecisions":fills,"arm":"self","sourceId":"self","pairs":["BTC/USD"],"cost":{},"path":"self","signalComparison":{},"chronological":[]}
    result = attribute(case)
    assert result["byExitReason"]["fail_safe"]["realizedNetUsd"] == -4
    assert result["openUnrealizedNetUsd"] == -1 and result["fillRoles"] == {"initial":1,"safety":1}
    bad = json.loads(json.dumps(case)); bad["summary"]["totalPnlUsd"] = -6
    try:
        attribute(bad)
    except AssertionError:
        pass
    else:
        raise AssertionError("unbalanced input was accepted")
    bad = json.loads(json.dumps(case)); bad["fillsAndDecisions"].append(bad["fillsAndDecisions"][0])
    try:
        attribute(bad)
    except AssertionError:
        pass
    else:
        raise AssertionError("duplicate fill was accepted")
    return 3

def main():
    tests = self_test()
    packed = INPUT.read_bytes()
    raw = gzip.decompress(packed)
    assert hashlib.sha256(packed).hexdigest() == EXPECTED_GZIP
    assert hashlib.sha256(raw).hexdigest() == EXPECTED_RAW
    payload = json.loads(raw)
    assert payload["A0_REAL"] == "BLOQUEADO_DATOS" and len(payload["results"]) == 288
    keys = {(x["sourceId"],x["arm"],tuple(x["pairs"]),x["cost"]["name"],x["cost"]["feePct"],x["cost"]["slippageBps"],x["path"]) for x in payload["results"]}
    assert len(keys) == 288
    sources = {dataset["sourceId"]:dataset["source"] for dataset in payload["datasets"]}
    cases = [attribute(case) for case in payload["results"]]
    for case in cases:
        case["source"] = sources[case["sourceId"]]
    principal = [case for case in cases if case["source"] == "bitstamp" and case["cost"]["name"] == "old_cost_optimistic" and case["path"] == "low_high" and len(case["pairs"]) == 2]
    assert len(principal) == 6
    regime_path = ROOT / "P2_REMOTE_RUNS/49544308081/regime-attribution.json.gz"
    regime_bytes = regime_path.read_bytes()
    json.loads(gzip.decompress(regime_bytes))
    report = {"kind":"P3_ATTRIBUTION_OF_UNCHANGED_P2_PUBLIC_RESULTS_NOT_A_NEW_BACKTEST","selfTests":tests,"input":{"path":str(INPUT),"gzipSha256":EXPECTED_GZIP,"rawSha256":EXPECTED_RAW,"protocolSha256":payload["protocolSha256"]},"regimeAttributionReused":{"path":str(regime_path),"gzipSha256":hashlib.sha256(regime_bytes).hexdigest(),"reexecuted":False},"cases":cases,"principalBitstampPortfolio":principal,"reconciliation":{"cases":len(cases),"maximumAbsoluteResidualUsd":max(abs(value) for case in cases for value in case["residuals"].values()),"toleranceUsd":TOLERANCE},"limits":payload["limits"]+["All contributions are public proxy model outcomes, not venue PnL or evaluation of the newly connected runtime.","Cycle fees include BUY and SELL fees attributed to eventual exit category; mixed exit reasons are not assigned a fabricated split.","Raw signal sets and blocked counts do not identify counterfactual avoided losses.","288 sensitivity cases are not independent trials and are never summed as one portfolio.","Kraken and Bitstamp windows differ: no venue-effect inference.","No new parameter search, backtest, strategy selection, private access, granular ticks, or REAL promotion.","BE/dynamic TP/ATRP/hybrid/PLUS/recovery are not fully reproduced by the fixed/reconstructed ExitManager adapter. P4 remains unimplemented."],"A0_REAL":"BLOQUEADO_DATOS","productionApproved":False}
    result = json.dumps(report,ensure_ascii=False,allow_nan=False,indent=2).encode()
    Path("p3-existing-results.json").write_bytes(result)
    digest = hashlib.sha256(result).hexdigest()
    encoded = base64.b64encode(gzip.compress(result,mtime=0)).decode()
    print("P3_EXISTING_REPORT_BEGIN:"+digest)
    for offset in range(0,len(encoded),20000):
        print("P3_EXISTING_REPORT:"+str(offset//20000)+":"+encoded[offset:offset+20000])
    print("P3_EXISTING_REPORT_END")
    print("P3_EXISTING_STATS:"+json.dumps({"selfTests":tests,"cases":len(cases),"maxResidualUsd":report["reconciliation"]["maximumAbsoluteResidualUsd"],"sha256":digest,"principal":[{"arm":case["arm"],"netUsd":case["netUsd"],"byExitReason":case["byExitReason"],"openNetUsd":case["openRealizedUsd"]+case["openUnrealizedNetUsd"]} for case in principal]}))

if __name__ == "__main__":
    main()

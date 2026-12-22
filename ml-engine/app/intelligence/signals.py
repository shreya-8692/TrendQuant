from __future__ import annotations

from .patterns import DIRECTION

PROBABILITY_MARGIN = .12
FEES = .001
SLIPPAGE = .0005


def long_return(raw_return):
    return (1 + raw_return) * (1 - SLIPPAGE) * (1 - FEES) / ((1 + SLIPPAGE) * (1 + FEES)) - 1


def evaluate_signal(forecast, patterns, context, *, held, eligible, stale, minimum, price, volatility):
    """Generate paper-only research signals from independently checked model outputs."""
    if not forecast:
        return {"type": "NO_SIGNAL", "reasons": ["Forecast model or sufficient input history is unavailable."]}
    direction = forecast["direction"]
    possible = context.get("comparison", {})
    signed = 1 if direction == "bullish" else -1 if direction == "bearish" else 0
    reasons = []
    if stale:
        reasons.append("The quote or candle fails freshness checks.")
    if not eligible or not forecast["calibrated"]:
        reasons.append("The timeframe and horizon lack qualifying point-in-time signal validation.")
    if any(row and (signed * row["trend"] < -.004 or signed * row.get("structure", 0) < 0) for row in possible.values()):
        reasons.append("Completed comparison timeframes conflict with the forecast.")
    if forecast["probability"] - sorted(forecast["probabilities"].values())[-2] < PROBABILITY_MARGIN:
        reasons.append("The two leading forecast probabilities are too close.")
    if volatility is None or volatility > .04:
        reasons.append("Volatility is unavailable or exceeds the research risk limit.")
    if direction == "bearish" and not held:
        reasons.append("There is no long position available to reduce.")
    if signed and not any(DIRECTION.get(item["name"]) == signed for item in patterns):
        reasons.append("The recognized patterns do not support the forecast direction.")
    if signed * context.get("regime", 0) < 0 and not any(row and signed * row["trend"] > .004 for row in possible.values()):
        reasons.append("The primary trend regime conflicts with the forecast and no completed comparison supports it.")
    if signed and "confirmations" in context:
        for item in context["confirmations"]:
            if item["status"] != "pass":
                reasons.append(item["evidence"])
    threshold = next((row for row in forecast.get("qualifiedThresholds", [])
                      if minimum <= row["threshold"] <= forecast["probability"]), None)
    if signed and not threshold:
        reasons.append("The separate calibration period found no supported probability and net-return threshold for this setup."
                       if not forecast.get("qualifiedThresholds") else
                       "The calibrated probability does not clear the evaluated threshold and requested floor.")
    if not signed and forecast["probability"] < minimum:
        reasons.append("The sideways probability does not clear the requested floor.")
    projected_return = forecast.get("outcomes", {}).get("expectedReturn")
    if direction == "bullish" and projected_return is not None and long_return(projected_return) <= 0:
        reasons.append("The validated return estimate does not cover estimated fees and slippage.")
    data = {"type": "NO_SIGNAL", "reasons": reasons, "minimumConfidence": minimum,
            "estimatedDownside": threshold["downsideP10"] if threshold else None, "thresholdEvidence": threshold,
            "estimatedTransactionCosts": -long_return(0.)}
    if reasons:
        return data
    if direction == "sideways":
        return {**data, "type": "HOLD", "reasons": ["The validated direction is sideways."]}
    if direction == "bearish":
        urgency = forecast["probability"] >= .85 and threshold["downsideP10"] <= -.04
        return {**data, "type": "EXIT" if urgency else "SELL",
                "levels": {"reference": price}, "reasons": ["Review reduction of the available long position."]}
    risk = max(.005, min(.04, abs(threshold["downsideP10"])))
    return {**data, "type": "BUY", "levels": {"entryLow": price * .997, "entryHigh": price * 1.003,
            "stop": price * (1 - risk), "target": price * (1 + 2 * risk)},
            "reasons": ["Calibrated direction, supportive pattern and cost checks passed."]}


def confirmation_checks(bar, patterns, forecast, similarity):
    comparison = [row for row in bar.get("comparisons", {}).values() if row]
    direction = forecast["direction"]
    signed = {"bullish": 1, "bearish": -1}.get(direction, 0)
    technical = bar["technical"]
    relative_volume = technical.get("relative-volume")
    ema = technical.get("ema")
    histogram = technical.get("macd2")
    supported = [row for row in patterns if DIRECTION.get(row["name"]) == signed and row["evidence"] == "rule_geometry"]
    matches = next((row for row in similarity["observedOutcomes"] if row["horizon"] == forecast["horizon"]), None)
    aligns = any(signed * row["trend"] > .004 or signed * row.get("structure", 0) > 0 for row in comparison)
    disagrees = any(signed * row["trend"] < -.004 or signed * row.get("structure", 0) < 0 for row in comparison)
    return [
        {"key": "volume", "label": "Volume confirmation", "status": "pass" if relative_volume is not None and relative_volume >= 1 else "fail",
         "value": relative_volume, "evidence": "Relative volume must reach the 20-candle average (1.0×)."},
        {"key": "trend", "label": "Technical confirmation", "status": "pass" if signed and ema is not None and histogram is not None
         and signed * (1 - ema) > 0 and signed * histogram > 0 else "fail",
         "evidence": "The close relative to EMA(20) and the MACD histogram must agree with the forecast."},
        {"key": "timeframes", "label": "Multi-timeframe agreement", "status": "pass" if aligns and not disagrees else "fail",
         "value": len(comparison), "evidence": "A completed comparison must support the direction, with no conflicting comparison."},
        {"key": "pattern", "label": "Pattern confirmation", "status": "pass" if supported else "fail",
         "value": max((row["confidence"] for row in supported), default=None),
         "evidence": "A directional CNN classification must clear its weak-label threshold and have confirmable OHLC geometry."},
        {"key": "similarity", "label": "Historical similarity", "status": "pass" if not matches or matches["count"] < 4
         or signed * matches["medianReturn"] >= -.005 else "fail", "value": matches,
         "evidence": "Four or more non-overlapping analogues veto a direction if median observed movement opposes it by over 0.5%."},
    ]

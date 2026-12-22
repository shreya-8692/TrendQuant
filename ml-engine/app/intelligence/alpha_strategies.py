"""Causal daily Alpha V3 candidate strategies on the shared chart observations."""
from dataclasses import dataclass
from math import isfinite

import numpy as np

from .data import KNOWN_SOURCE, iso, missing_in_window

VERSION = "alpha-v3.1"
INTERVAL = "1d"
HORIZON = 5
LOOKBACK = 40
SEQUENCE = 16
STRATEGIES = ("Trend reversal", "Breakout", "Trend continuation")
REGIMES = ("Uptrend", "Downtrend", "Sideways", "High volatility")
COMPARISONS = ("1w", "1mo")
OBSERVATIONS = ("signedBody", "upperWick", "lowerWick", "atr", "adx", "rsi", "macd", "emaSpread",
                "supertrendSpread", "relativeVolume", "volatility", "momentum", "fromSupport", "fromResistance",
                "weeklyTrend", "weeklyStructure", "weeklyKnown", "monthlyTrend", "monthlyStructure", "monthlyKnown",
                "vwapSpread", "vwapKnown", "missingSessions")
FIELDS = (*OBSERVATIONS, "direction", "risk", "reward", *STRATEGIES, *REGIMES)
SEQUENCE_FIELDS = ("return", "signedBody", "upperWick", "lowerWick", "relativeVolume", "atr", "adx", "rsi", "macd", "ema")


@dataclass(frozen=True)
class Candidate:
    symbol: str
    strategy: str
    regime: str
    direction: int
    chart_time: int
    candle_time: float
    context_start: float
    decision: float
    stored_cutoff: float
    entry: float
    risk: float
    reward: float
    evidence: dict
    source: str
    adjustment: str

    @property
    def target(self):
        return self.entry * (1 + self.direction * self.reward)

    @property
    def stop(self):
        return self.entry * (1 - self.direction * self.risk)

    def features(self):
        return [*(self.evidence[key] for key in OBSERVATIONS), self.direction, self.risk, self.reward,
                *(float(item == self.strategy) for item in STRATEGIES), *(float(item == self.regime) for item in REGIMES)]

    def public(self):
        return {"symbol": self.symbol, "strategy": self.strategy, "regime": self.regime,
                "direction": "bullish" if self.direction > 0 else "bearish", "interval": INTERVAL, "horizon": HORIZON,
                "chartTime": self.chart_time, "candleTime": iso(self.candle_time), "decisionAt": iso(self.decision),
                "dataCutoff": iso(self.stored_cutoff), "source": self.source, "priceAdjustment": self.adjustment,
                "levels": {"entryLow": self.entry, "entryHigh": self.entry, "stop": self.stop, "target": self.target},
                "evidence": self.evidence}


def regime_for(*, adx, atr, volatility, momentum, ema, tilt, supertrend):
    if atr >= .055 or volatility >= .035:
        return "High volatility"
    if adx >= 18 and abs(momentum) >= volatility:
        if ema > 0 and momentum > 0 and (tilt > 0 or supertrend > 0):
            return "Uptrend"
        if ema < 0 and momentum < 0 and (tilt < 0 or supertrend < 0):
            return "Downtrend"
    return "Sideways"


def trend_reversal(direction, evidence, regime, prior_momentum, prior_rsi, wick):
    opposite = "Downtrend" if direction > 0 else "Uptrend"
    nearby = evidence["fromSupport"] if direction > 0 else -evidence["fromResistance"]
    oversold = prior_rsi <= 46 if direction > 0 else prior_rsi >= 54
    return (regime in (opposite, "Sideways") and oversold and direction * prior_momentum < -evidence["volatility"]
            and direction * (evidence["rsi"] - prior_rsi) >= 2 and direction * evidence["signedBody"] >= .3
            and already_recovered(nearby, wick, evidence["atr"]))


def already_recovered(distance, wick, atr):
    return 0 <= distance <= 2.2 * atr and wick >= .15


def breakout(direction, evidence, regime):
    opposite = "Downtrend" if direction > 0 else "Uptrend"
    penetration = evidence["fromResistance"] if direction > 0 else -evidence["fromSupport"]
    volume_floor = 1.35 if regime == "High volatility" else 1.05
    return (regime != opposite and penetration >= .08 * evidence["atr"] and direction * evidence["signedBody"] >= .25
            and evidence["relativeVolume"] >= volume_floor and direction * evidence["macd"] > 0)


def trend_continuation(direction, evidence, regime, previous_body, previous_momentum):
    trend = "Uptrend" if direction > 0 else "Downtrend"
    return (regime == trend and direction * evidence["macd"] > 0 and direction * evidence["emaSpread"] > 0
            and direction * evidence["supertrendSpread"] > 0 and direction * previous_body < 0
            and direction * previous_momentum > 0 and direction * evidence["signedBody"] >= .25
            and evidence["relativeVolume"] >= .75 and evidence["fromSupport"] > 0 > evidence["fromResistance"])


def candle_shape(bar):
    opening, high, low, close = (bar[key] for key in ("open", "high", "low", "close"))
    span = high - low
    if not span:
        return 0., 0., 0.
    return (close - opening) / span, (high - max(opening, close)) / span, (min(opening, close) - low) / span


def candidate_set(symbol, bars, end):
    """Read only inputs at or before end and report the decision and storage clocks."""
    if end < LOOKBACK - 1:
        return None, []
    start = end - LOOKBACK + 1
    current, previous = bars[end], bars[end - 1]
    if (current["segment"] != bars[start]["segment"] or current["source"] != KNOWN_SOURCE or
            current["priceAdjustment"] != "provider_ohlc" or missing_in_window(bars, start, end) > 1):
        return None, []
    technical = current["technical"]
    required = ("atr", "adx", "rsi", "macd2", "ema", "supertrend", "relative-volume")
    if any(not isfinite(technical.get(key, float("nan"))) for key in required) or not technical["atr"] > 0:
        return None, []

    history = bars[end - 20:end]
    support = min(row["low"] for row in history)
    resistance = max(row["high"] for row in history)
    close = current["close"]
    body, upper_wick, lower_wick = candle_shape(current)
    volatility = float(np.std(np.diff(np.log([row["close"] for row in bars[end - 20:end + 1]]))))
    momentum = close / bars[end - 5]["close"] - 1
    previous_momentum = previous["close"] / bars[end - 6]["close"] - 1
    tilt = sum(technical.get(key, 0) for key in ("higherHigh", "higherLow")) - sum(
        technical.get(key, 0) for key in ("lowerHigh", "lowerLow"))
    regime = regime_for(adx=technical["adx"], atr=technical["atr"], volatility=volatility, momentum=momentum,
                        ema=1 - technical["ema"], tilt=tilt, supertrend=-technical["supertrend"])
    decision = max(current["endTime"], current["featureAvailableAt"])
    stored_cutoff = max(current["endTime"], current["featureStoredAt"])
    evidence = {"signedBody": body, "upperWick": upper_wick, "lowerWick": lower_wick, "atr": technical["atr"],
                "adx": technical["adx"], "rsi": technical["rsi"], "macd": technical["macd2"],
                "emaSpread": 1 - technical["ema"], "supertrendSpread": -technical["supertrend"],
                "relativeVolume": technical["relative-volume"], "volatility": volatility, "momentum": momentum,
                "fromSupport": (close - support) / close, "fromResistance": (close - resistance) / close,
                "vwapKnown": float("vwap" in technical), "vwapSpread": -technical.get("vwap", 0),
                "missingSessions": missing_in_window(bars, start, end), "structureTilt": tilt,
                "support": support, "resistance": resistance}
    for prefix, interval in zip(("weekly", "monthly"), COMPARISONS, strict=True):
        higher = current.get("comparisons", {}).get(interval)
        known = higher is not None and higher["endTime"] <= current["endTime"] and higher["availableAt"] <= decision
        evidence.update({prefix + "Trend": higher["trend"] if known else 0.,
                         prefix + "Structure": higher["structure"] if known else 0., prefix + "Known": float(known)})
        if known:
            stored_cutoff = max(stored_cutoff, higher["storedAt"])
    risk = min(.09, max(.008, 1.25 * technical["atr"]))
    reward = 1.6 * risk
    accepted = []
    for direction, wick in ((1, lower_wick), (-1, upper_wick)):
        rules = (trend_reversal(direction, evidence, regime, previous_momentum, previous["technical"].get("rsi", 50), wick),
                 breakout(direction, evidence, regime),
                 trend_continuation(direction, evidence, regime, candle_shape(previous)[0], previous_momentum))
        for name, selected in zip(STRATEGIES, rules, strict=True):
            if selected:
                accepted.append(Candidate(symbol, name, regime, direction, int(current["time"]), current["endTime"],
                                          bars[start]["openTime"], decision, stored_cutoff, close, risk, reward,
                                          evidence, current["source"], current["priceAdjustment"]))
    return {"regime": regime, "evidence": evidence, "dataCutoff": iso(stored_cutoff)}, accepted


def candidate_sequence(bars, end):
    sequence = []
    for index in range(end - SEQUENCE + 1, end + 1):
        bar, previous, tech = bars[index], bars[index - 1], bars[index]["technical"]
        sequence.append([bar["close"] / previous["close"] - 1, *candle_shape(bar), tech.get("relative-volume", 1.),
                         tech.get("atr", 0.), tech.get("adx", 0.), tech.get("rsi", 50.), tech.get("macd2", 0.),
                         1 - tech.get("ema", 1.)])
    return sequence

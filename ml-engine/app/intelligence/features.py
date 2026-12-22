"""Causal price-scale-independent features, with masks for optional inputs."""
import numpy as np
import pandas as pd

from .data import align_benchmark

FEATURE_VERSION = "alpha-v2.1"
INTRADAY_FEATURE_VERSION = "alpha-v2.1-intraday"
GAP_FEATURE_VERSION = "alpha-v2.2-nse-daily"
TECHNICAL_FEATURE_VERSION = "phase7.2"
LEGACY_FEATURE_VERSION = "phase7.1"
CORE = ("body", "relative_body", "upper_wick", "lower_wick", "upper_to_body", "lower_to_body",
        "range_pct", "direction", "close_position", "gap", "return", "log_return", "volatility",
        "relative_volume", "prior_inside", "prior_outside", "streak_3", "trend_5", "trend_regime")
TECHNICAL = ("ema", "rsi", "atr", "relative-volume", "adx", "macd0", "macd1", "macd2",
             "swing-levels0", "swing-levels1", "higherHigh", "higherLow", "lowerHigh", "lowerLow", "bos",
             "choch", "breakout", "retest", "pullback", "consolidation", "volume_spike", "session_position",
             "opening_range", "nifty_return", "sector_return", "relative_strength", "weekly_trend", "monthly_trend")
OPTIONAL = ("nifty_return", "sector_return", "relative_strength", "weekly_trend", "monthly_trend",
            "session_position", "opening_range", "swing-levels0", "swing-levels1")
LEGACY_FEATURES = (*CORE, *TECHNICAL, *(key + "_known" for key in OPTIONAL))
COMPARISONS = ("comparison_1_return", "comparison_1_structure", "comparison_2_return", "comparison_2_structure")
STUDIES = (
    "sma", "wma", "hma", "dema", "tema", "stochastic0", "stochastic1", "stochrsi0", "stochrsi1", "dmi0", "dmi1",
    "bollinger0", "bollinger1", "bollinger2", "supertrend", "ichimoku0", "ichimoku1", "ichimoku2", "ichimoku3",
    "vwap", "vwma", "obv", "mfi", "cmf", "cci", "roc", "williams", "keltner0", "keltner1", "keltner2",
    "donchian0", "donchian1", "donchian2", "sar", "aroon0", "aroon1", *(f"pivots{i}" for i in range(7)),
    "cpr0", "cpr1", "cpr2", *(f"fib-retracement{i}" for i in range(5)), *(f"fib-extension{i}" for i in range(4)),
)
TECHNICAL_STANDARD = (*LEGACY_FEATURES, "swingHigh", "swingLow", "gap_up", "gap_down", *COMPARISONS,
                     *(key + "_known" for key in COMPARISONS))
TECHNICAL_FEATURES = (*TECHNICAL_STANDARD, *STUDIES, *(key + "_known" for key in STUDIES))
ALPHA = ("open_relative", "high_relative", "low_relative", "body_strength", "bullish_streak", "bearish_streak",
         "ema_spread", "opening_range_break", "fair_value_gap", "order_block", "liquidity_sweep", "supply_demand")
STANDARD_FEATURES = (*TECHNICAL_STANDARD, *ALPHA)
FEATURES = (*TECHNICAL_FEATURES, *ALPHA)
INTRADAY_WARMUP = ("ema", "rsi", "atr", "adx", "macd0", "macd1", "macd2")
INTRADAY_MASKS = tuple(key + "_known" for key in INTRADAY_WARMUP)
INTRADAY_FEATURES = (*FEATURES, *INTRADAY_MASKS)
GAP_FEATURES = ("elapsed_market_sessions", "missing_market_sessions")
FEATURE_SCHEMAS = {LEGACY_FEATURE_VERSION: LEGACY_FEATURES, TECHNICAL_FEATURE_VERSION: TECHNICAL_FEATURES,
                   FEATURE_VERSION: FEATURES, INTRADAY_FEATURE_VERSION: INTRADAY_FEATURES, GAP_FEATURE_VERSION: (*FEATURES, *GAP_FEATURES)}
FEATURE_SETS = {"core": CORE, "standard": (*STANDARD_FEATURES, *INTRADAY_MASKS), "extended": INTRADAY_FEATURES}


def candle_features(frame):
    o, h, low, c = (frame[key] for key in ("open", "high", "low", "close"))
    spread = h - low
    body = (c - o).abs()
    wick_top = h - np.maximum(o, c)
    wick_bottom = np.minimum(o, c) - low
    previous = c.shift()
    return pd.DataFrame({
        "body": body / o,
        "relative_body": body / spread.replace(0, np.nan),
        "upper_wick": wick_top / o, "lower_wick": wick_bottom / o,
        "upper_to_body": (wick_top / np.maximum(body, o * 1e-5)).clip(upper=30),
        "lower_to_body": (wick_bottom / np.maximum(body, o * 1e-5)).clip(upper=30),
        "range_pct": spread / o, "direction": np.sign(c - o),
        "close_position": ((c - low) / spread.replace(0, np.nan)).fillna(.5),
        "gap": o / previous - 1, "return": c / previous - 1, "log_return": np.log(c / previous),
        "prior_inside": (h.lt(h.shift()) & low.gt(low.shift())).astype(float),
        "prior_outside": (h.gt(h.shift()) & low.lt(low.shift())).astype(float),
        "streak_3": np.sign(c - o).rolling(3).sum(),
        "trend_5": c / c.shift(5) - 1,
    }).assign(relative_body=lambda values: values["relative_body"].fillna(0))


def feature_frame(bars, benchmarks=None, sector="", retrospective=False, model_intervals=()):
    if not bars:
        return pd.DataFrame(columns=(*INTRADAY_FEATURES, *GAP_FEATURES), dtype=float)
    data = pd.DataFrame(bars)
    pieces = []
    for _, segment in data.groupby("segment", sort=False):
        values = candle_features(segment)
        if "elapsedMarketSessions" in segment:
            values["elapsed_market_sessions"] = segment.elapsedMarketSessions
            values["missing_market_sessions"] = segment.elapsedMarketSessions - 1
        values["volatility"] = values["log_return"].rolling(20).std(ddof=0)
        values["relative_volume"] = segment.volume / segment.volume.shift().rolling(20).mean().replace(0, np.nan)
        values["trend_regime"] = np.sign(values["trend_5"].where(values["trend_5"].abs() > values.volatility, 0))
        tech = pd.DataFrame.from_records(segment["technical"].tolist(), index=segment.index)
        values = values.join(tech.reindex(columns=(*TECHNICAL[:-10], "swingHigh", "swingLow", *STUDIES)))
        for key in ("swing-levels0", "swing-levels1"):
            values[key] = values[key] - 1
        values["pullback"] = np.where((values["trend_5"] * values["return"] < 0)
                                      & (values["return"].abs() <= 1.5 * values.volatility), 1, 0)
        values["consolidation"] = (values.volatility < values.volatility.rolling(30, min_periods=10).median() * .8).astype(float)
        values["volume_spike"] = (values.relative_volume >= 2).astype(float)
        is_intraday = segment.time.mod(86400).ne(0)
        values["session_position"] = ((segment.endTime.mod(86400) - 13500) / 22500).where(is_intraday)
        opening = segment.time.mod(86400).eq(13500)
        values["opening_range"] = ((segment.high - segment.low) / segment.open).where(opening).groupby(segment.sessionDate).transform("first")
        opening_high = segment.high.where(opening).groupby(segment.sessionDate).ffill()
        opening_low = segment.low.where(opening).groupby(segment.sessionDate).ffill()
        values["opening_range_break"] = np.select(
            [segment.close.gt(opening_high) & segment.close.shift().le(opening_high),
             segment.close.lt(opening_low) & segment.close.shift().ge(opening_low)], [1, -1], 0)
        previous = segment.close.shift()
        for key in ("open", "high", "low"):
            values[key + "_relative"] = segment[key] / previous - 1
        average_body = values.body.shift().rolling(20).mean()
        values["body_strength"] = (values.body / average_body.where(average_body > 0)).fillna(0).clip(upper=30)
        groups = values.direction.ne(values.direction.shift()).cumsum()
        streak = values.groupby(groups).cumcount() + 1
        values["bullish_streak"] = streak.where(values.direction.gt(0), 0)
        values["bearish_streak"] = streak.where(values.direction.lt(0), 0)
        values["ema_spread"] = (segment.close.ewm(span=9, adjust=False).mean() -
                                segment.close.ewm(span=26, adjust=False).mean()) / segment.close
        events = segment.get("alphaStructure", pd.Series([None] * len(segment)))
        structure = pd.DataFrame([row if isinstance(row, dict) else {} for row in events], index=segment.index)
        for key in ("fair_value_gap", "order_block", "liquidity_sweep", "supply_demand"):
            values[key] = structure[key].fillna(0) if key in structure else 0
        session_cutoff = segment.get("featureAvailableAt", segment.availableAt).to_numpy()
        ends = segment.endTime.to_numpy()
        values["nifty_return"] = align_benchmark(session_cutoff, (benchmarks or {}).get("NIFTY50", []), retrospective, ends)
        sector_key = "BANKNIFTY" if "bank" in sector.lower() else ""
        values["sector_return"] = align_benchmark(session_cutoff, (benchmarks or {}).get(sector_key, []), retrospective, ends)
        values["relative_strength"] = values["return"] - values["nifty_return"]
        comparison = segment.get("comparisons", pd.Series([{}] * len(segment), index=segment.index))
        for key, interval in (("weekly_trend", "1w"), ("monthly_trend", "1mo")):
            values[key] = comparison.map(lambda row: ((row or {}).get(interval) or {}).get("trend", np.nan))
        values["gap_up"] = np.maximum(values.gap, 0)
        values["gap_down"] = np.maximum(-values.gap, 0)
        for index in range(2):
            interval = model_intervals[index] if index < len(model_intervals) else None
            for key, field in (("return", "trend"), ("structure", "structure")):
                values[f"comparison_{index + 1}_{key}"] = comparison.map(
                    lambda row: ((row or {}).get(interval) or {}).get(field, np.nan))
        optional = [*OPTIONAL, *COMPARISONS, *STUDIES, *(INTRADAY_WARMUP if is_intraday.all() else ())]
        known = values[optional].notna().astype(float).add_suffix("_known")
        values[optional] = values[optional].fillna(0)
        pieces.append(pd.concat((values, known), axis=1).reindex(columns=(*INTRADAY_FEATURES, *GAP_FEATURES)))
    return pd.concat(pieces).replace([np.inf, -np.inf], np.nan)

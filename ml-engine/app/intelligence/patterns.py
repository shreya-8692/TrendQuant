"""Causal weak labels. The review workflow can independently replace these annotations."""
from __future__ import annotations

import numpy as np

CANDLES = (
    "Hammer", "Inverted Hammer", "Hanging Man", "Shooting Star", "Doji", "Dragonfly Doji",
    "Gravestone Doji", "Long-Legged Doji", "Bullish Engulfing", "Bearish Engulfing",
    "Bullish Harami", "Bearish Harami", "Morning Star", "Evening Star", "Morning Doji Star",
    "Evening Doji Star", "Three White Soldiers", "Three Black Crows", "Piercing Line",
    "Dark Cloud Cover", "Bullish Marubozu", "Bearish Marubozu", "Spinning Top", "Tweezer Top",
    "Tweezer Bottom", "Three Inside Up", "Three Inside Down", "Inside Bar", "Outside Bar",
)
FORMATIONS = (
    "Double Top", "Double Bottom", "Triple Top", "Triple Bottom", "Head and Shoulders",
    "Inverse Head and Shoulders", "Ascending Triangle", "Descending Triangle", "Symmetrical Triangle",
    "Bull Flag", "Bear Flag", "Rising Wedge", "Falling Wedge", "Rectangle", "Cup and Handle",
    "Breakout and Retest", "Rising Trend Channel", "Falling Trend Channel",
)
PATTERNS = (*CANDLES, *FORMATIONS, "No Pattern")
THREE_CANDLE = {"Morning Star", "Evening Star", "Morning Doji Star", "Evening Doji Star", "Three White Soldiers",
                "Three Black Crows", "Three Inside Up", "Three Inside Down"}
TWO_CANDLE = {"Bullish Engulfing", "Bearish Engulfing", "Bullish Harami", "Bearish Harami", "Piercing Line",
              "Dark Cloud Cover", "Tweezer Top", "Tweezer Bottom", "Inside Bar", "Outside Bar"}
DIRECTION = {
    **dict.fromkeys(("Hammer", "Inverted Hammer", "Dragonfly Doji", "Bullish Engulfing", "Bullish Harami",
        "Morning Star", "Morning Doji Star", "Three White Soldiers", "Piercing Line", "Bullish Marubozu",
        "Tweezer Bottom", "Three Inside Up", "Double Bottom", "Triple Bottom", "Inverse Head and Shoulders",
        "Ascending Triangle", "Bull Flag", "Falling Wedge", "Cup and Handle", "Rising Trend Channel"), 1),
    **dict.fromkeys(("Hanging Man", "Shooting Star", "Gravestone Doji", "Bearish Engulfing", "Bearish Harami",
        "Evening Star", "Evening Doji Star", "Three Black Crows", "Dark Cloud Cover", "Bearish Marubozu",
        "Tweezer Top", "Three Inside Down", "Double Top", "Triple Top", "Head and Shoulders",
        "Descending Triangle", "Bear Flag", "Rising Wedge", "Falling Trend Channel"), -1),
}


def primitives(row):
    o, h, low, c = row
    span = max(h - low, o * 1e-8)
    return ((c - o) / span, (h - max(c, o)) / span, (min(c, o) - low) / span, span)


def candle_labels(window):
    if len(window) < 3:
        return set()
    op, hi, lo, close = window[-1]
    p_open, p_hi, p_lo, p_close = window[-2]
    a_open, a_hi, a_lo, a_close = window[-3]
    body, up, down, spread = primitives(window[-1])
    p_body, _, _, p_spread = primitives(window[-2])
    a_body, _, _, _ = primitives(window[-3])
    prev_trend = window[-2, 3] - window[-min(len(window), 6), 3]
    old_trend = window[-3, 3] - window[-min(len(window), 7), 3]
    bullish = body > 0
    doji = abs(body) <= .10
    result = set()

    if doji:
        result.add("Doji")
        if up <= .12 and down >= .65:
            result.add("Dragonfly Doji")
        if down <= .12 and up >= .65:
            result.add("Gravestone Doji")
        if min(up, down) >= .32:
            result.add("Long-Legged Doji")
    if .10 < abs(body) <= .36:
        if down >= 2 * abs(body) and up <= .16 and prev_trend:
            result.add("Hammer" if prev_trend < 0 else "Hanging Man")
        if up >= 2 * abs(body) and down <= .16 and prev_trend:
            result.add("Inverted Hammer" if prev_trend < 0 else "Shooting Star")
        if min(up, down) >= .23:
            result.add("Spinning Top")
    if abs(body) >= .90:
        result.add("Bullish Marubozu" if bullish else "Bearish Marubozu")

    curr_bottom, curr_top = sorted((op, close))
    prev_bottom, prev_top = sorted((p_open, p_close))
    opposite = body * p_body < 0
    if opposite and curr_bottom <= prev_bottom and curr_top >= prev_top:
        result.add("Bullish Engulfing" if bullish else "Bearish Engulfing")
    if opposite and prev_bottom < curr_bottom and curr_top < prev_top and abs(p_body) >= .5:
        result.add("Bullish Harami" if bullish else "Bearish Harami")
    if hi < p_hi and lo > p_lo:
        result.add("Inside Bar")
    if hi > p_hi and lo < p_lo:
        result.add("Outside Bar")
    prior_mid = (p_open + p_close) / 2
    if p_body <= -.5 and bullish and op <= p_close and prior_mid < close < p_open:
        result.add("Piercing Line")
    if p_body >= .5 and body < 0 and op >= p_close and p_open < close < prior_mid:
        result.add("Dark Cloud Cover")
    tolerance = max(spread, p_spread) * .10
    if p_body > .25 and body < -.25 and abs(hi - p_hi) <= tolerance:
        result.add("Tweezer Top")
    if p_body < -.25 and body > .25 and abs(lo - p_lo) <= tolerance:
        result.add("Tweezer Bottom")
    if a_body * p_body < 0 and abs(a_body) >= .50 and min(a_open, a_close) < prev_bottom < prev_top < max(a_open, a_close):
        if a_body < 0 and close > a_open and bullish:
            result.add("Three Inside Up")
        if a_body > 0 and close < a_open and body < 0:
            result.add("Three Inside Down")
    if abs(p_body) <= .30 and abs(a_body) >= .50 and abs(body) >= .45:
        midpoint = (a_open + a_close) / 2
        if a_body < 0 and bullish and close > midpoint and max(p_open, p_close) <= midpoint:
            result.add("Morning Star")
            if abs(p_body) <= .10:
                result.add("Morning Doji Star")
        if a_body > 0 and body < 0 and close < midpoint and min(p_open, p_close) >= midpoint:
            result.add("Evening Star")
            if abs(p_body) <= .10:
                result.add("Evening Doji Star")
    inside_a = min(a_open, a_close) <= p_open <= max(a_open, a_close)
    inside_p = min(p_open, p_close) <= op <= max(p_open, p_close)
    if inside_a and inside_p and min(abs(a_body), abs(p_body), abs(body)) >= .5:
        if old_trend < 0 and min(a_body, p_body, body) > 0 and a_close < p_close < close:
            result.add("Three White Soldiers")
        if old_trend > 0 and max(a_body, p_body, body) < 0 and a_close > p_close > close:
            result.add("Three Black Crows")
    return result


def swing_points(values, high):
    strict = np.greater if high else np.less
    return [i for i in range(2, len(values) - 2)
            if strict(values[i], values[[i - 2, i - 1, i + 1, i + 2]]).all()]


def chart_labels(window, geometry=False):
    """Confirm swings two bars later. Formation breakouts require a closing cross."""
    if len(window) < 20:
        return {}
    op, highs, lows, closes = window.T
    peaks = swing_points(highs[:-1], True)
    troughs = swing_points(lows[:-1], False)
    sensitivity = np.median(highs[-20:] - lows[-20:]) * .65
    if sensitivity <= 0:
        return {}
    close = closes[-1]
    prior = closes[-2]
    results = {}
    last = len(window) - 1

    def add(name, start, level, paths):
        results[name] = (start, level, paths) if geometry else (start, level)

    def point(index, value):
        return int(index), float(value)

    def cross(level, direction):
        return direction * (close - level) > 0 >= direction * (prior - level)

    def topology(pivots, extremes, direction, name, head):
        for count, label in ((3, "Triple " + name), (2, "Double " + name)):
            if len(pivots) < count:
                continue
            group = pivots[-count:]
            if min(np.diff(group)) < 3 or np.ptp(extremes[group]) > sensitivity:
                continue
            opposite = lows if direction < 0 else highs
            extreme = np.argmin if direction < 0 else np.argmax
            turns = [left + 1 + int(extreme(opposite[left+1:right])) for left, right in zip(group, group[1:])]
            neckline = (np.min if direction < 0 else np.max)(opposite[group[0] + 1:group[-1]])
            if cross(neckline, direction):
                zigzag = sorted([point(i, extremes[i]) for i in group] + [point(i, opposite[i]) for i in turns])
                add(label, group[0], neckline, [zigzag, [point(group[0], neckline), point(last, neckline)]])
        if len(pivots) >= 3:
            left, center, right = pivots[-3:]
            if min(center - left, right - center) < 3 or abs(extremes[left] - extremes[right]) > sensitivity:
                return
            shoulders = (extremes[left] + extremes[right]) / 2
            if direction * (shoulders - extremes[center]) < sensitivity:
                return
            opposite = lows if direction < 0 else highs
            extreme = np.argmin if direction < 0 else np.argmax
            a = left + 1 + int(extreme(opposite[left+1:center]))
            b = center + 1 + int(extreme(opposite[center+1:right]))
            neckline = (opposite[a] + opposite[b]) / 2
            if cross(neckline, direction):
                add(head, left, neckline, [[point(i, opposite[i] if i in (a,b) else extremes[i])
                                             for i in (left,a,center,b,right)],
                                            [point(a, opposite[a]), point(b, opposite[b])]])

    topology(peaks, highs, -1, "Top", "Head and Shoulders")
    topology(troughs, lows, 1, "Bottom", "Inverse Head and Shoulders")
    if len(peaks) >= 2 and len(troughs) >= 2:
        p, t = peaks[-2:], troughs[-2:]
        high_slope = (highs[p[1]] - highs[p[0]]) / (p[1] - p[0])
        low_slope = (lows[t[1]] - lows[t[0]]) / (t[1] - t[0])
        start = min(p[0], t[0])
        upper = highs[p[1]] + high_slope * (len(window) - 1 - p[1])
        lower = lows[t[1]] + low_slope * (len(window) - 1 - t[1])
        flat = sensitivity / 10
        boundaries = [[point(p[0], highs[p[0]]), point(p[1], highs[p[1]]), point(last, upper)],
                      [point(t[0], lows[t[0]]), point(t[1], lows[t[1]]), point(last, lower)]]
        if upper - lower > sensitivity:
            if abs(high_slope) < flat and abs(low_slope) < flat and (cross(upper, 1) or cross(lower, -1)):
                add("Rectangle", start, (upper + lower) / 2, boundaries)
            if abs(high_slope) < flat < low_slope and cross(upper, 1):
                add("Ascending Triangle", start, upper, boundaries)
            if high_slope < -flat and abs(low_slope) < flat and cross(lower, -1):
                add("Descending Triangle", start, lower, boundaries)
            if high_slope < -flat and low_slope > flat and (cross(upper, 1) or cross(lower, -1)):
                add("Symmetrical Triangle", start, (upper + lower) / 2, boundaries)
            if low_slope > high_slope > flat and cross(lower, -1):
                add("Rising Wedge", start, lower, boundaries)
            if high_slope < low_slope < -flat and cross(upper, 1):
                add("Falling Wedge", start, upper, boundaries)
            if abs(high_slope - low_slope) <= flat and min(abs(high_slope), abs(low_slope)) > flat and lower <= close <= upper:
                add("Rising Trend Channel" if high_slope > 0 else "Falling Trend Channel", start, (upper + lower) / 2, boundaries)
            if start >= 5:
                pole = closes[start] - closes[start - 5]
                flag = [*boundaries, [point(start-5, closes[start-5]), point(start, closes[start])]]
                if pole > sensitivity * 4 and high_slope < 0 and low_slope <= flat and cross(upper, 1):
                    add("Bull Flag", start - 5, upper, flag)
                if pole < -sensitivity * 4 and low_slope > 0 and high_slope >= -flat and cross(lower, -1):
                    add("Bear Flag", start - 5, lower, flag)
            if p[1] - p[0] >= 12 and abs(highs[p[0]] - highs[p[1]]) <= sensitivity and cross(highs[p[1]], 1):
                bowl = lows[p[0]:p[1]]
                depth = highs[p[1]] - np.min(bowl)
                handle = lows[p[1]:-1]
                centered = len(bowl) * .25 <= np.argmin(bowl) <= len(bowl) * .75
                if centered and 3 <= len(handle) <= 9 and depth > 3 * sensitivity and highs[p[1]] - min(handle) < depth * .45:
                    middle = p[0] + int(np.argmin(bowl))
                    handle_low = p[1] + int(np.argmin(handle))
                    add("Cup and Handle", p[0], highs[p[1]], [[point(p[0], highs[p[0]]), point(middle, lows[middle]),
                        point(p[1], highs[p[1]]), point(handle_low, lows[handle_low]), point(last, close)]])
    for index in range(max(12, len(window) - 6), len(window) - 1):
        resistance = np.max(highs[index - 12:index])
        support = np.min(lows[index - 12:index])
        if closes[index] > resistance and lo_between(lows, index, resistance, close, sensitivity):
            add("Breakout and Retest", index - 12, resistance, [[point(index-12, resistance), point(last, resistance)]])
        if closes[index] < support and hi_between(highs, index, support, close, sensitivity):
            add("Breakout and Retest", index - 12, support, [[point(index-12, support), point(last, support)]])
    return results


def lo_between(lows, index, level, close, tolerance):
    return lows[-1] <= level + tolerance and close >= level and not (lows[index + 1:-1] <= level + tolerance).any()


def hi_between(highs, index, level, close, tolerance):
    return highs[-1] >= level - tolerance and close <= level and not (highs[index + 1:-1] >= level - tolerance).any()


def annotate(window):
    identities = candle_labels(window[-8:])
    formations = chart_labels(window[-32:])
    result = {label: (len(window) - (3 if label in THREE_CANDLE else 2 if label in TWO_CANDLE else 1), None)
              for label in identities}
    for label, (start, level) in formations.items():
        result[label] = (max(len(window) - 32, 0) + start, float(level))
    return result or {"No Pattern": (len(window) - 1, None)}

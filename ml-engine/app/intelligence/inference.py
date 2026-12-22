"""Point-in-time observations, trusted model inference and immutable recordings."""
from __future__ import annotations

import logging
from datetime import date, datetime, time, timedelta, timezone

import numpy as np
from psycopg.types.json import Jsonb

from app.market.freshness import market_freshness
from app.market.sessions import expected_session

from .data import DAILY_GAP_POLICY, DIRECTIONS, HORIZONS, KNOWN_SOURCE, bridge, clock, gap_input, iso, load_inputs, read_rows
from .features import FEATURE_SCHEMAS, FEATURE_VERSION, GAP_FEATURE_VERSION, feature_frame
from .patterns import CANDLES, annotate
from .registry import load_model, models
from .scanning import historical_similarity, infer_batches, input_readiness, scan_chart, window_batches
from .signals import FEES, PROBABILITY_MARGIN, SLIPPAGE, confirmation_checks, evaluate_signal

LOGGER = logging.getLogger("uvicorn.error")


def no_model(reason, status="MODEL_UNAVAILABLE"):
    return {"status": status, "message": reason, "patterns": [], "forecast": None,
            "signal": {"type": "NO_SIGNAL", "reasons": [reason]}}


def window_input(series, feature_table, metadata, start_date, end_date, start_time=None, end_time=None):
    matching = [i for i, bar in enumerate(series) if start_date <= bar["sessionDate"] <= end_date and
                (start_time is None or bar["time"] >= start_time) and (end_time is None or bar["time"] <= end_time)]
    return model_input({"bars": series, "features": feature_table}, metadata, matching[-1] if matching else None)


def forward(metadata, x):
    import torch
    with torch.inference_mode():
        return load_model(metadata)(torch.from_numpy(x[None])).cpu().numpy()[0]


def data_cutoff(window, benchmarks, references):
    final = window[-1]
    used = [max(final["endTime"], final["featureStoredAt"], final["featureAvailableAt"])]
    used.extend(row["storedAt"] for bar in window for row in bar.get("comparisons", {}).values() if row)
    used.extend(row["storedAt"] for rows in benchmarks.values() for row in rows if row["time"] + 36000 <= final["endTime"])
    used.extend(known for day, known in references if day + 36000 <= final["featureAvailableAt"])
    return max(used)


def search_models(db, interval, horizon, *, registry=None):
    selected = {}
    newest = {}
    for item in models(db, interval) if registry is None else registry:
        schema = item.get("featureVersion")
        if schema not in FEATURE_SCHEMAS:
            continue
        task = item["task"]
        validation = item.get("horizonValidation", {}).get(str(horizon), {})
        if task == "forecast" and not validation.get("evaluated"):
            continue
        key = (task, schema)
        dataset = item["datasetVersion"]
        if newest.setdefault(key, dataset) != dataset:
            continue
        score = (validation.get("signalsEligible", False), schema == FEATURE_VERSION,
                 validation.get("validationMacroF1", item["selectionScore"]))
        if task not in selected or score > selected[task][0]:
            selected[task] = score, item
    return {task: item for task, (_, item) in selected.items()}


def pattern_outputs(metadata, tensor, window):
    from scipy.special import expit
    return describe_patterns(metadata, expit(forward(metadata, tensor)), window)


def describe_patterns(metadata, scores, window):
    boundaries = annotate(np.array([[bar[key] for key in ("open", "high", "low", "close")] for bar in window]))
    result = []
    for i, name in enumerate(metadata["labels"]):
        if scores[i] < metadata["thresholds"][i]:
            continue
        bounds = boundaries.get(name)
        result.append({"name": name, "confidence": float(scores[i]), "threshold": metadata["thresholds"][i], "category":
            "candlestick" if name in CANDLES else "none" if name == "No Pattern" else "formation",
            "startTime": iso(window[bounds[0]]["time"]) if bounds else None, "endTime": iso(window[-1]["endTime"]),
            "confirmationTime": iso(window[-1]["endTime"]), "level": bounds[1] if bounds else None,
            "evidence": "rule_geometry" if bounds else "model_only", "calibrated": False})
    if any(row["name"] != "No Pattern" for row in result):
        result = [row for row in result if row["name"] != "No Pattern"]
    return sorted(result, key=lambda row: row["confidence"], reverse=True), float(scores.max())


def forecast_output(metadata, tensor, horizon, *, logits=None):
    from scipy.special import expit, softmax
    head = metadata["labels"].index(horizon)
    temperature = metadata["temperatures"][head]
    scores = (forward(metadata, tensor) if logits is None else logits)[head].astype(np.float64)
    output = softmax(scores[:3] / (temperature or 1))
    probabilities = dict(zip(DIRECTIONS, map(float, output), strict=True))
    direction = max(probabilities, key=probabilities.get)
    margin = probabilities[direction] - sorted(probabilities.values())[-2]
    validation = metadata["horizonValidation"][str(horizon)]
    outcome_checks = metadata.get("outcomeValidation", {}).get(str(horizon), {})
    estimate = {}
    if metadata.get("outcomeHeads"):
        names = ("expectedReturn", "expectedDownside", "futureVolatility", "continuation", "reversal", "breakout")
        candidates = (scores[3] / 100, min(scores[4], 0) / 100, max(scores[5], 0) / 100, *expit(scores[6:9]))
        estimate = {name: float(value) for name, value in zip(names, candidates, strict=True) if outcome_checks.get(name)}
        if outcome_checks.get("barrierTemperature"):
            probabilities_at_barrier = softmax(scores[9:12] / outcome_checks["barrierTemperature"])
            estimate["tripleBarrier"] = dict(zip(("lower", "time", "upper"), map(float, probabilities_at_barrier), strict=True))
    return {"modelId": metadata["id"], "architecture": metadata.get("architecture"), "trainedAt": metadata.get("trainedAt"),
            "direction": direction, "probability": probabilities[direction],
            "probabilities": probabilities, "horizon": horizon, "calibrated": temperature is not None,
            "confidence": {"leadingProbability": probabilities[direction], "margin": margin,
                           "requiredSignalMargin": PROBABILITY_MARGIN, "lowSeparation": margin < PROBABILITY_MARGIN},
            "evaluated": validation["evaluated"],
            "featureVersion": metadata.get("featureVersion"), "datasetVersion": metadata.get("datasetVersion"),
            "signalThreshold": metadata["signalThresholds"][str(horizon)].get(direction),
            "qualifiedThresholds": metadata.get("qualifiedThresholds", {}).get(str(horizon), {}).get(direction, []),
            "validation": validation, "outcomes": estimate,
            "retrospectiveValidation": metadata["retrospective"]}


def record(db, stock_id, interval, pattern_model, forecast_model, response, candle, cutoff, account_id, pattern_top,
           *, duplicate_since=None):
    """Recover prior rows on retry, including their exact original timestamps."""
    pattern_view = response["patterns"]
    forecast = response["forecast"]
    signal = response["signal"]
    with db.transaction():
        if pattern_model:
            params = (pattern_model["id"], stock_id, interval, candle)
            pattern_details = {"patterns": pattern_view, "chartTime": response["chartTime"],
                               "validation": "weak_rule_agreement", "featureVersion": pattern_model.get("featureVersion"),
                               "patternModelId": pattern_model["id"], "patternValidation": response.get("patternValidation"),
                               "data": response["data"]}
            saved = db.execute("""
                INSERT INTO detected_patterns(model_id,stock_id,interval,candle_time,data_cutoff,classification,confidence,details)
                VALUES (%s,%s,%s,to_timestamp(%s),to_timestamp(%s),'multi_label',%s,%s)
                ON CONFLICT DO NOTHING RETURNING confirmed_at,details
            """, (*params, cutoff, pattern_top, Jsonb(pattern_details))).fetchone()
            if saved is None:
                saved = db.execute("""
                    SELECT confirmed_at,details FROM detected_patterns
                    WHERE model_id=%s AND stock_id=%s AND interval=%s AND candle_time=to_timestamp(%s) AND classification='multi_label'
                """, params).fetchone()
            response["patterns"] = saved[1]["patterns"]
            response["patternRecordedAt"] = saved[0].isoformat()
            if saved[1]["patterns"] != pattern_view:
                signal = {"type": "NO_SIGNAL", "reasons": ["The stored pattern snapshot differs from the latest inputs."]}
                response["signal"] = signal
        if forecast_model:
            current_type = signal["type"]
            current_minimum = (signal.get("thresholdEvidence") or {}).get("threshold", signal.get("minimumConfidence", 1))
            key = (forecast_model["id"], stock_id, interval, candle, forecast["horizon"])
            persisted = {key: response[key] for key in ("forecast", "chartTime", "data", "features", "patterns",
                         "patternModelId", "patternValidation", "patternRecordedAt", "uncertainty") if key in response}
            saved = db.execute("""
                INSERT INTO market_predictions(model_id,stock_id,interval,candle_time,horizon,data_cutoff,
                    direction,probability,calibrated,details)
                VALUES (%s,%s,%s,to_timestamp(%s),%s,to_timestamp(%s),%s,%s,%s,%s)
                ON CONFLICT DO NOTHING RETURNING id,generated_at,details
            """, (*key, cutoff, forecast["direction"], forecast["probability"], forecast["calibrated"], Jsonb(persisted))).fetchone()
            if saved is None:
                # A price revision or refreshed ML request cannot create a different
                # candidate from a prediction already recorded for this candle.
                saved = db.execute("""
                    SELECT id,generated_at,details FROM market_predictions
                    WHERE model_id=%s AND stock_id=%s AND interval=%s AND candle_time=to_timestamp(%s) AND horizon=%s
                """, key).fetchone()
                if current_type != "NO_SIGNAL":
                    signal = {"type": "NO_SIGNAL", "reasons": ["This candle already has a recorded prediction."]}
            prediction_id, generated_at, details = saved
            response.update(details)
            response["predictionId"] = prediction_id
            response["generatedAt"] = generated_at.isoformat()
            if account_id is not None and signal["type"] != "NO_SIGNAL":
                account = db.execute("SELECT id FROM paper_accounts WHERE id=%s AND account_key='development' FOR UPDATE",
                                     (account_id,)).fetchone()
                if not account or db.execute("SELECT 1 FROM replay_sessions WHERE stopped_at IS NULL").fetchone():
                    signal = {"type": "NO_SIGNAL", "reasons": ["The current-market paper account is unavailable."]}
                elif signal["type"] in ("SELL", "EXIT") and not db.execute("""
                    SELECT 1 FROM holdings WHERE account_id=%s AND stock_id=%s AND quantity>reserved_quantity
                """, (account_id, stock_id)).fetchone():
                    signal = {"type": "NO_SIGNAL", "reasons": ["There is no available long holding to reduce."]}
                elif signal["type"] in ("BUY", "SELL", "EXIT") and db.execute("""
                    SELECT 1 FROM trading_signals s JOIN market_predictions p ON p.id=s.prediction_id
                    WHERE s.account_id=%s AND p.stock_id=%s AND p.interval=%s AND s.prediction_id<>%s
                      AND s.signal_type IN ('BUY','SELL','EXIT')
                      AND (p.candle_time=to_timestamp(%s) OR (p.candle_time>=to_timestamp(%s)
                      AND (s.signal_type=%s OR (s.signal_type IN ('SELL','EXIT') AND %s IN ('SELL','EXIT')))))
                    LIMIT 1
                """, (account_id, stock_id, interval, prediction_id, candle, duplicate_since, signal["type"], signal["type"])).fetchone():
                    signal = {"type": "NO_SIGNAL", "reasons": ["An archived signal already covers this candle or direction cooldown."]}
            if account_id is not None and signal["type"] != "NO_SIGNAL":
                candidate = dict(signal, **details, symbol=response["symbol"], interval=interval, candleTime=response["candleTime"])
                db.execute("""
                    INSERT INTO trading_signals(prediction_id,account_id,signal_type,details)
                    VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING
                """, (prediction_id, account_id, signal["type"], Jsonb(candidate)))
            if account_id is not None:
                original = db.execute("""
                    SELECT id,generated_at,details FROM trading_signals WHERE prediction_id=%s AND account_id=%s
                """, (prediction_id, account_id)).fetchone()
                if (original is not None and current_type != "NO_SIGNAL" and current_type == original[2].get("type") and
                        original[2]["forecast"]["probability"] >= current_minimum):
                    signal = {**original[2], "id": original[0], "generatedAt": original[1].isoformat()}
            response["signal"] = signal
    return response


def model_input(result, metadata, index):
    bars = result["bars"]
    if index is None:
        return None
    batch = next(window_batches(bars, result["features"], metadata, [index]), None)
    return (bars[index - metadata["sequenceLength"] + 1:index+1], batch[1][0]) if batch else None


def feature_context(result, index, metadata=None):
    bar = result["bars"][index]
    row = result["features"].iloc[index]
    return {"model": {key: float(row[key]) for key in (metadata["features"] if metadata else ()) if np.isfinite(row[key])},
            "selectedIndicators": result["context"] if result["contextTime"] == bar["time"] else [],
            "comparison": bar.get("comparisons", {}), "regime": float(row["trend_regime"]),
            "volatility": float(row["volatility"]) if np.isfinite(row["volatility"]) else None,
            "support": bar["technical"].get("swing-levels0", 0) * bar["close"] or None,
            "resistance": bar["technical"].get("swing-levels1", 0) * bar["close"] or None}


def directional_evidence(result, index):
    bar = result["bars"][index]
    technical = bar["technical"]
    indicators = {key: technical[key] for key in ("rsi", "adx", "atr", "ema", "macd2", "relative-volume") if key in technical}
    features = feature_context(result, index)
    return {"technical": indicators, "marketStructure": {"regime": features["regime"], "support": features["support"],
        "resistance": features["resistance"], "breakOfStructure": bool(technical.get("bos")),
        "changeOfCharacter": bool(technical.get("choch")), "comparisons": features["comparison"]}}


def trained_before(metadata, cutoff):
    return all(datetime.fromisoformat(metadata[key]).timestamp() <= cutoff
               for key in ("trainedAt", "developmentPeriodEndsAt", "inputCutoff") if metadata.get(key))


def forecast_views(registry, result_for, interval, final, at, benchmarks, references, historical, horizons=HORIZONS):
    forecasts = [item for item in registry if item["task"] == "forecast"]
    available = [item for item in forecasts if trained_before(item, at)
                 and (not historical or not item["retrospective"]) and
                 datetime.fromisoformat(item["developmentPeriodEndsAt"]).timestamp() < final["endTime"]]
    logits_by_id, readiness, groups = {}, {}, {}
    for item in available:
        policy = item.get("gapPolicy")
        groups.setdefault((None, policy), []).append(item)
        groups.setdefault((item["architecture"], policy), []).append(item)

    def probe(metadata):
        uid = metadata["id"]
        policy = metadata.get("gapPolicy")
        result = result_for(interval, metadata["retrospective"], policy)
        index = result["index"].get(final["time"])
        if uid not in readiness:
            status = input_readiness(result["bars"], result["features"], metadata, index)
            status["recoveredSessions"] = [{"session": bar["sessionDate"], "source": bar["source"]}
                for bar in result_for(interval, True)["bars"] if bar["sessionDate"] in status["missingSessions"]
                and bar["storedAt"] <= at and bar["source"] != status["source"]]
            readiness[uid] = status
        return result, index, readiness[uid]

    def predict(metadata, horizon):
        uid = metadata["id"]
        result, index, status = probe(metadata)
        if status["status"] != "ready":
            return None
        if uid not in logits_by_id:
            inputs = model_input(result, metadata, index)
            used = data_cutoff(inputs[0], benchmarks, references) if inputs else None
            logits_by_id[uid] = (forward(metadata, inputs[1]), used) if used is not None and used <= at else None
        evaluated = logits_by_id[uid]
        if not evaluated:
            return None
        logits, used = evaluated
        output = forecast_output(metadata, None, horizon, logits=logits)
        return {**output, "dataCutoff": iso(used), "input": status, "evidence": directional_evidence(result, index)}, (metadata, result, index, used)

    views, selected = [], {}
    for horizon in horizons:
        candidates = [search_models(None, interval, horizon, registry=items).get("forecast") for items in (available, *groups.values())]
        ordered = {item["id"]: item for item in candidates if item}
        predictions = {}
        for metadata in ordered.values():
            architecture = metadata["architecture"]
            if architecture not in predictions and (prediction := predict(metadata, horizon)):
                predictions[architecture] = prediction
        if predictions:
            forecast, selected[horizon] = next(iter(predictions.values()))
            views.append({**forecast, "status": "available", "models": [row for row, _ in predictions.values()]})
        else:
            supported = [item for item in forecasts if item.get("horizonValidation", {}).get(str(horizon), {}).get("evaluated")]
            statuses = [probe(item)[2] for item in supported]
            best = max(statuses, key=lambda row: row["validCandles"] / row["requiredCandles"], default=None)
            reason = ("No point-in-time model and feature window are eligible at this historical decision." if historical else
                      "No evaluated model has a compatible completed sequence and valid cutoff for this horizon.")
            if not supported and not historical:
                reason = "This interval and horizon have no independently evaluated forecast checkpoint."
            views.append({"horizon": horizon, "status": "unavailable", "reason": reason, "input": best})
    return views, selected


def diagnostics(output, request, checks, eligible):
    forecast, market, signal = (output[key] for key in ("forecast", "market", "signal"))
    best = max(output["patterns"], key=lambda row: row["confidence"], default=None)
    qualified = forecast["qualifiedThresholds"] if forecast else []
    threshold = next((row["threshold"] for row in qualified if row["threshold"] >= request.minimumConfidence), None)
    if forecast and forecast["direction"] == "sideways":
        threshold = request.minimumConfidence
    lead = forecast["probability"] - sorted(forecast["probabilities"].values())[-2] if forecast else None
    volatility = output["features"].get("volatility")
    coverage = output["scan"]["latestSequence"]
    model_input = output["modelInput"]
    input_ready = model_input is not None and model_input["status"] == "ready"
    input_evidence = "The checkpoint has a full sequence of completed candles and warmed-up features." if input_ready else coverage["reason"]

    def condition(key, label, status, evidence, value=None):
        return {"key": key, "label": label, "status": status, "evidence": evidence, "value": value}

    rows = [condition("freshness", "Market data freshness", "pass" if market["status"] in ("recent", "as_of") else "fail",
                      market["reason"], market["availableSession"]),
            condition("quote", "Execution quote", "info" if market["historical"] or request.interval != "1d" else
                      "pass" if market["quoteEligible"] else "fail", market["quoteReason"], market["quoteFetchedAt"]),
            condition("paperObservation", "Paper execution observation", "info" if market["historical"] or request.interval != "1d"
                      else "pass" if output["paperObservationMatches"] else "fail",
                      "The paper brokerage requires an eligible provider close on its reviewed execution date.",
                      request.marketObservation.isoformat() if request.marketObservation else None),
            condition("models", "Model availability", "pass" if output["models"]["forecast"] else "fail",
                      "Registered checkpoints for the selected interval and horizon.", output["models"]),
            condition("history", "Model input readiness", "pass" if input_ready else "fail",
                      input_evidence, model_input or coverage),
            condition("forecast", "Forecast probability and margin", "pass" if lead is not None and lead >= PROBABILITY_MARGIN else "fail",
                      "The leading direction must exceed the runner-up by at least 12 percentage points.",
                      {"probability": forecast["probability"] if forecast else None, "margin": lead}),
            condition("threshold", "Required probability threshold", "pass" if threshold is not None and forecast["probability"] >= threshold else "fail",
                      "The probability must clear a qualified calibration threshold and the user minimum.",
                      {"qualified": threshold, "userMinimum": request.minimumConfidence}),
            condition("patternScore", "CNN pattern score", "info" if best else "unavailable",
                      "Raw sigmoid score against OHLC rule labels. Independently reviewed examples are reported separately.",
                      {"name": best["name"], "score": best["confidence"], "threshold": best["threshold"]} if best else None),
            condition("validation", "Model validation", "pass" if eligible else "fail",
                      "Signal eligibility requires point-in-time validation, baseline outperformance, calibration and cost-qualified thresholds.",
                      {**forecast["validation"], "retrospective": forecast["retrospectiveValidation"]} if forecast else None),
            condition("volatility", "Market volatility", "pass" if volatility is not None and volatility <= .04 else "fail",
                      "The 20-candle volatility limit is 4%.", volatility),
            condition("costs", "Estimated transaction costs", "info", "Threshold evaluation includes fees and adverse slippage on both sides.",
                      {"feePerSide": FEES, "slippagePerSide": SLIPPAGE}), *checks]
    if not checks:
        rows.append(condition("timeframes", "Multi-timeframe agreement", "unavailable", "Requires a point-in-time directional forecast."))
    rows.append(condition("decision", "Signal eligibility", "fail" if signal["type"] == "NO_SIGNAL" else "pass",
                          " ".join(signal["reasons"]), signal["type"]))
    return rows


def forecast_history(registry, result_for, request, start, end, selected, benchmarks, references):
    horizon = request.forecastHorizon
    eligible = [item for item in registry if not item["retrospective"] and trained_before(item, start) and
                (item["task"] == "pattern" or item.get("horizonValidation", {}).get(str(horizon), {}).get("signalsEligible") and
                 item["featureVersion"] in (FEATURE_VERSION, GAP_FEATURE_VERSION))]
    active = search_models(None, request.interval, horizon, registry=eligible)
    report = {"kind": "chronological", "candlesChecked": len(selected), "evaluatedWindows": 0, "markers": []}
    forecast, pattern = active.get("forecast"), active.get("pattern")
    if request.interval != "1d":
        return {**report, "status": "unavailable", "reason": "The paper execution model is validated for eligible daily provider candles."}
    if not (forecast and pattern):
        return {**report, "status": "unavailable", "reason": "No signal-qualified point-in-time forecast and CNN checkpoint pair predates the selected period."}
    from scipy.special import expit

    result = result_for(request.interval, False, forecast.get("gapPolicy"))
    pattern_result = result_for(request.interval, False)
    bars = result["bars"]
    pattern_bars = pattern_result["bars"]
    indices = [result["index"][time] for time in selected if time in result["index"]]
    pattern_indices = [pattern_result["index"][time] for time in selected if time in pattern_result["index"]]
    scores = {}
    for ends, logits in infer_batches(pattern_bars, pattern_result["features"], pattern, pattern_indices):
        scores.update((pattern_bars[index]["time"], (index, score)) for index, score in zip(ends, expit(logits), strict=True))
    held, pending = False, None
    for ends, values in infer_batches(bars, result["features"], forecast, indices):
        for index, logits in zip(ends, values, strict=True):
            bar = bars[index]
            if pending and index >= pending[0]:
                held, pending = pending[1], None
            recognized = scores.get(bar["time"])
            if recognized is None or bar["source"] != KNOWN_SOURCE or bar["priceAdjustment"] != "provider_ohlc":
                continue
            pattern_index, score = recognized
            forecast_window = bars[index-forecast["sequenceLength"]+1:index+1]
            pattern_window = pattern_bars[pattern_index-pattern["sequenceLength"]+1:pattern_index+1]
            decision = max(data_cutoff(forecast_window, benchmarks, references), data_cutoff(pattern_window, benchmarks, references))
            next_bar = bars[index+1] if index + 1 < len(bars) and bars[index+1]["endTime"] <= end else None
            if (pending or not next_bar or next_bar["segment"] != bar["segment"] or next_bar.get("missingSessions")
                    or not bar["endTime"] <= decision < next_bar["openTime"]
                    or decision - bar["endTime"] > 36 * 3600):
                continue
            expected, _ = expected_session(request.exchange, datetime.fromtimestamp(decision, timezone.utc))
            if expected is None or expected.isoformat() != bar["sessionDate"]:
                continue
            prediction = forecast_output(forecast, None, horizon, logits=logits)
            patterns, _ = describe_patterns(pattern, score, pattern_window)
            context = feature_context(result, index, forecast)
            context["confirmations"] = confirmation_checks(bar, patterns, prediction, historical_similarity(bars, index))
            signal = evaluate_signal(prediction, patterns, context, held=held, eligible=True, stale=False,
                                     minimum=request.minimumConfidence, price=bar["close"], volatility=context["volatility"])
            report["evaluatedWindows"] += 1
            direction = signal["type"]
            if direction in ("BUY", "SELL", "EXIT") and not (direction == "BUY" and held):
                pending = (index + 1, direction == "BUY")
                report["markers"].append({**signal, "chartTime": bar["time"], "candleTime": iso(bar["endTime"]),
                    "decisionAt": iso(decision), "eligibleOpenTime": iso(next_bar["openTime"]), "forecast": prediction,
                    "patterns": patterns, "features": context, "source": "point-in-time chronological simulation"})
    return {**report, "status": "evaluated", "reason": "Markers show historical decisions with a later eligible open."}


def sequence_coverage(bars, index, request, required):
    start = index
    while start and bars[start - 1]["segment"] == bars[index]["segment"]:
        start -= 1
    length = index - start + 1
    missing = []
    if start and request.interval == "1d":
        day = date.fromisoformat(bars[start]["sessionDate"])
        previous = date.fromisoformat(bars[start - 1]["sessionDate"])
        for offset in range(1, min((day - previous).days, 31)):
            skipped = day - timedelta(days=offset)
            expected, _ = expected_session(request.exchange, datetime.combine(skipped, time(18), timezone.utc))
            if expected == skipped:
                missing.append(skipped.isoformat())
    reason = f"The assessed candle has {length} consecutive completed bars. Forecasts also require warmed-up input features."
    if required and length < required:
        reason = f"The assessed candle has {length} consecutive bars. The checkpoint needs {required}."
    if missing:
        reason += " Missing reviewed sessions " + ", ".join(sorted(missing)) + "."
    return {"consecutiveCandles": length, "requiredCandles": required, "missingSessions": sorted(missing), "reason": reason}


def analyze(db, request, *, inference_available=True):
    now = clock()
    display_cutoff = request.replayTime or now
    with db.transaction():
        db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        registry = models(db) if inference_available else []
        registry = [item for item in registry if not item.get("gapPolicy") or
                    (request.exchange == "NSE" and item["interval"] == "1d" and item["gapPolicy"] == DAILY_GAP_POLICY)]
        listings, raw, benchmarks = load_inputs(db, cutoff=now, interval=request.interval, exchange=request.exchange,
            symbols=(request.symbol,), comparisons=request.comparisonTimeframes, indicators=request.indicatorFeatures)
    listing = next((row for row in listings if row["symbol"] == request.symbol), None)
    if not listing:
        return no_model("The requested instrument and exchange have no validated observations.", "INSUFFICIENT_DATA")
    inputs = raw[listing["id"]]
    references = inputs["reference"]
    extracted = {}

    def result_for(interval, retrospective, policy=None):
        key = (interval, retrospective, policy)
        if key not in extracted:
            primary = interval == request.interval
            options = {
                **inputs, "interval": interval, "cutoff": display_cutoff.timestamp(), "retrospective": retrospective,
                "contextDate": str(request.endDate), "contextTime": request.endTime if primary else None,
                "contextStartDate": str(request.startDate), "contextStartTime": request.startTime if primary else None,
                "comparisons": request.comparisonTimeframes if primary else [], "indicators": request.indicatorFeatures if primary else [],
                "study": primary and retrospective and not policy,
            }
            if policy == DAILY_GAP_POLICY:
                options = gap_input(options)
            result = bridge([options])[0]
            result["features"] = feature_frame(result["bars"], benchmarks, listing["sector"],
                                               retrospective, result["modelIntervals"])
            result["index"] = {bar["time"]: index for index, bar in enumerate(result["bars"])}
            extracted[key] = result
        return extracted[key]

    chart = result_for(request.interval, True)
    bars = chart["bars"]
    indices = [i for i, bar in enumerate(bars) if str(request.startDate) <= bar["sessionDate"] <= str(request.endDate)
               and (request.startTime is None or request.startTime <= bar["time"] <= request.endTime)]
    if not indices:
        return no_model("No completed observations are available within the selected range and clock.", "INSUFFICIENT_DATA")
    final_index = indices[-1]
    final = bars[final_index]
    historical = request.replayTime is not None or final_index != len(bars) - 1
    assessed_at = display_cutoff
    if final_index != len(bars) - 1:
        known_at = max(final["endTime"], final["storedAt"])
        next_open = bars[final_index + 1]["openTime"]
        assessed_at = datetime.fromtimestamp(min(known_at, next_open, display_cutoff.timestamp()), timezone.utc)
    decision_cutoff = assessed_at.timestamp()
    available_models = [item for item in registry if item["interval"] == request.interval]
    checkpoints = search_models(None, request.interval, request.forecastHorizon, registry=available_models)
    pattern = checkpoints.get("pattern")
    pattern_source = result_for(request.interval, pattern["retrospective"]) if pattern else chart
    pattern_indices = [pattern_source["index"][bars[i]["time"]] for i in indices
                       if bars[i]["time"] in pattern_source["index"]]
    scan = scan_chart(bars, indices, pattern, pattern_source["features"], model_bars=pattern_source["bars"],
                      model_indices=pattern_indices)
    required = checkpoints.get("forecast", pattern or {}).get("sequenceLength")
    scan["latestSequence"] = sequence_coverage(bars, final_index, request, required)
    performances = []
    for architecture, policy in dict.fromkeys((item["architecture"], item.get("gapPolicy"))
        for item in available_models if item["task"] == "forecast"):
        candidates = [item for item in available_models if item["architecture"] == architecture and item.get("gapPolicy") == policy]
        for horizon in HORIZONS:
            checkpoint = search_models(None, request.interval, horizon, registry=candidates).get("forecast")
            if checkpoint and (not historical or trained_before(checkpoint, decision_cutoff)):
                performances.append({"architecture": architecture, "modelId": checkpoint["id"], "horizon": horizon,
                                     "validation": checkpoint["horizonValidation"][str(horizon)]})
    # A retrospective scan may see stored revisions. Only as-known inputs can qualify signals.
    market = market_freshness(db, listing, assessed_at, retrospective=historical)
    paper_observation_matches = bool(request.marketObservation and request.marketObservation.timestamp() == final["time"])
    output = {"status": "OK", "symbol": listing["symbol"], "exchange": listing["exchange"], "interval": request.interval,
              "patterns": [], "forecast": None, "signal": {"type": "NO_SIGNAL", "reasons": []}, "uncertainty": [],
              "market": market, "historic": historical, "replay": request.replayTime is not None, "scan": scan,
              "models": {task: checkpoints.get(task, {}).get("id") for task in ("pattern", "forecast")},
              "modelPerformance": performances,
              "paperObservationMatches": paper_observation_matches,
              "candleTime": iso(final["endTime"]), "chartTime": final["time"], "generatedAt": now.isoformat(),
              "technical": chart["study"]["technical"], "structure": chart["study"]["structure"],
              "latestCompleted": {"chartTime": bars[-1]["time"], "candleTime": iso(bars[-1]["endTime"]),
                                  "session": bars[-1]["sessionDate"]},
              "similarity": historical_similarity(bars, final_index, known_cutoff=decision_cutoff), "comparisonTimeframes": []}
    output["data"] = {"source": final["source"], "priceAdjustment": final["priceAdjustment"],
                      "freshness": market["status"], "ageHours": (decision_cutoff - final["endTime"]) / 3600,
                      "candleCompletedAt": output["candleTime"], "cutoff": iso(final["featureStoredAt"]),
                      "retrospectiveInputs": historical}
    output["features"] = feature_context(chart, final_index)
    if historical:
        output["uncertainty"].append("Chart geometry and raw CNN classifications use stored historical candles. Historical forecasts and signals require observations and models available at the decision.")
    if not inference_available:
        output["uncertainty"].append("Install the local research dependencies to run the registered checkpoints.")
    pattern_record = None
    pattern_top = 0.
    model_cutoffs = []
    if pattern:
        output["patternValidation"] = {"basis": "weak_rule_agreement", "independentReviews": pattern["independentReviewCount"],
                                       "validationMacroF1": pattern["selectionScore"], "featureVersion": pattern["featureVersion"],
                                       "datasetVersion": pattern["datasetVersion"], "unavailableClasses": pattern["unavailablePatterns"]}
        pattern_index = pattern_source["index"].get(final["time"])
        window = model_input(pattern_source, pattern, pattern_index)
        if window:
            sequence, tensor = window
            output["patterns"], pattern_top = pattern_outputs(pattern, tensor, sequence)
            output["patternModelId"] = pattern["id"]
            used = data_cutoff(sequence, benchmarks, references)
            if not historical and used <= decision_cutoff and trained_before(pattern, decision_cutoff):
                pattern_record = pattern
                model_cutoffs.append(used)
        else:
            output["uncertainty"].append(f"Pattern scoring needs {pattern['sequenceLength']} consecutive candles with warmed-up model features.")

    views, selected = forecast_views(available_models, result_for, request.interval, final, decision_cutoff,
                                     benchmarks, references, historical, HORIZONS)
    for view in views:
        status = view.get("input")
        if (view["status"] == "unavailable" and not historical and status and status["policy"] == "contiguous" and
                status["requiredCandles"] > scan["latestSequence"]["consecutiveCandles"]):
            view["reason"] = scan["latestSequence"]["reason"]
    output["forecasts"] = views
    forecast_view = next(row for row in views if row["horizon"] == request.forecastHorizon)
    output["modelInput"] = forecast_view.get("input")
    forecast_record = None
    checks = []
    validation_ok = False
    if forecast_view["status"] == "available":
        forecast = {key: value for key, value in forecast_view.items() if key not in ("status", "models")}
        metadata, result, index, used = selected[request.forecastHorizon]
        output["forecast"] = forecast
        output["models"]["forecast"] = metadata["id"]
        output["features"] = context = feature_context(result, index, metadata)
        signal_bar = result["bars"][index]
        checks = confirmation_checks(signal_bar, output["patterns"], forecast, output["similarity"])
        context["confirmations"] = checks
        validation_ok = bool(forecast["validation"]["signalsEligible"] and forecast["featureVersion"] in (FEATURE_VERSION, GAP_FEATURE_VERSION)
                             and not forecast["retrospectiveValidation"] and pattern_record and not pattern_record["retrospective"]
                             and datetime.fromisoformat(pattern_record["developmentPeriodEndsAt"]).timestamp() < final["endTime"])
        quote_fresh = (paper_observation_matches and market["eligible"] and request.interval == "1d" and
                       market["availableSession"] == signal_bar["sessionDate"]
                       and signal_bar["source"] == KNOWN_SOURCE and signal_bar["priceAdjustment"] == "provider_ohlc")
        output["signal"] = evaluate_signal(forecast, output["patterns"], context, held=request.hasHolding,
            eligible=validation_ok and request.interval == "1d" and request.accountId is not None,
            stale=not quote_fresh and request.interval == "1d" and not historical,
            minimum=request.minimumConfidence, price=signal_bar["close"], volatility=context["volatility"])
        if request.accountId is None:
            output["signal"]["reasons"].append("The current-market paper account is unavailable for this analysis.")
        if not validation_ok:
            output["signal"]["reasons"].extend(forecast["validation"].get("signalRejectionReasons", []))
            if not pattern_record or pattern_record["retrospective"]:
                output["signal"]["reasons"].append("An eligible point-in-time CNN pattern confirmation is unavailable.")
        if not historical:
            forecast_record = metadata
            model_cutoffs.append(used)
        if metadata["retrospective"]:
            output["uncertainty"].append("This forecast uses genuine historical candles with modeled release times during evaluation.")
    else:
        output["signal"] = no_model(forecast_view["reason"])["signal"]

    for interval in request.comparisonTimeframes:
        comparison = final.get("comparisons", {}).get(interval)
        entry = {"interval": interval, "status": "unavailable", "reason": "No completed, aligned comparison observation."}
        if comparison:
            chart_time = comparison["chartTime"]
            comparison_chart = result_for(interval, True)
            comparison_bar = comparison_chart["bars"][comparison_chart["index"][chart_time]]
            models_for_interval = [item for item in registry if item["interval"] == interval]
            comparison_views, _ = forecast_views(models_for_interval, result_for, interval, comparison_bar,
                decision_cutoff, benchmarks, references, historical, (request.forecastHorizon,))
            entry = {"interval": interval, "status": "observed", **comparison, "forecast": comparison_views[0]}
        output["comparisonTimeframes"].append(entry)

    output["historicalSignals"] = forecast_history(available_models, result_for, request, bars[indices[0]]["endTime"],
        final["endTime"], {bars[i]["time"] for i in indices}, benchmarks, references)
    if pattern_record or forecast_record:
        used = max(model_cutoffs)
        output["data"]["cutoff"] = iso(used)
        research_uncertainty = output["uncertainty"]
        current_forecast = output["forecast"]
        record(db, listing["id"], request.interval, pattern_record, forecast_record, output, final["endTime"], used,
               request.accountId, pattern_top, duplicate_since=bars[max(0, final_index-request.cooldownBars)]["endTime"])
        if output["forecast"] != current_forecast:
            output["forecasts"] = [
                {**output["forecast"], "status": "available", "models": [output["forecast"]]}
                if row["horizon"] == request.forecastHorizon else row for row in output["forecasts"]
            ]
            research_uncertainty.append("The requested horizon uses its original immutable prediction for this candle.")
            output["modelInput"] = output["forecast"].get("input")
        output["uncertainty"] = list(dict.fromkeys([*output["uncertainty"], *research_uncertainty]))
    if final_index == len(bars) - 1:
        output["latestCompleted"].update(forecast=output["forecast"], patterns=output["patterns"])
    else:
        latest = bars[-1]
        latest_views, _ = forecast_views(available_models, result_for, request.interval, latest, display_cutoff.timestamp(),
            benchmarks, references, request.replayTime is not None, (request.forecastHorizon,))
        recent_index = pattern_source["index"].get(latest["time"])
        recent_window = model_input(pattern_source, pattern, recent_index) if pattern else None
        recent_patterns = pattern_outputs(pattern, recent_window[1], recent_window[0])[0] if recent_window else []
        output["latestCompleted"].update(forecast=latest_views[0], patterns=recent_patterns)
    output["diagnostics"] = diagnostics(output, request, checks, validation_ok)
    forecast = output["forecast"] or {}
    signal = output["signal"]
    LOGGER.info("Alpha inference %s %s H%s input=%s probabilities=%s minimum=%s qualified_thresholds=%s "
                "freshness=%s validation=%s round_trip_cost=%s signal=%s reasons=%s",
                listing["symbol"], request.interval, request.forecastHorizon, output["modelInput"], forecast.get("probabilities"),
                request.minimumConfidence, [item["threshold"] for item in forecast.get("qualifiedThresholds", [])],
                market["status"], forecast.get("validation"), signal.get("estimatedTransactionCosts"), signal["type"], signal["reasons"])
    return output


def history(db, kind, symbol, interval, before, limit, account_id, from_time=None, to_time=None, horizon=None):
    chart_bound = "(%s::bigint IS NULL OR (p.details->>'chartTime')::bigint BETWEEN %s AND %s)"
    bounds = (from_time, from_time, to_time)
    if kind == "signals":
        rows = read_rows(db, f"""SELECT x.id,x.generated_at AS "generatedAt",p.interval,x.details,
          p.id AS "predictionId",p.candle_time AS "candleTime",o.net_return::float8 AS "observedNetReturn",
          o.exit_observation AS "outcomeObservedAt",l.events AS "lifecycle"
          FROM trading_signals x JOIN market_predictions p ON p.id=x.prediction_id JOIN stocks s ON s.id=p.stock_id
          LEFT JOIN signal_outcomes o ON o.signal_id=x.id
          LEFT JOIN LATERAL (SELECT json_agg(json_build_object('type',event_type,'observedAt',observed_at,'details',details)
            ORDER BY observed_at,id) AS events FROM signal_lifecycle_events WHERE signal_id=x.id) l ON true
          WHERE x.account_id=%s AND s.provider_symbol=%s AND (%s::text IS NULL OR p.interval=%s)
            AND (%s::int IS NULL OR p.horizon=%s) AND {chart_bound}
            AND (%s::bigint IS NULL OR x.id<%s) ORDER BY x.id DESC LIMIT %s""",
            (account_id, symbol, interval, interval, horizon, horizon, *bounds, before, before, limit+1))
    else:
        table, generated = {"patterns": ("detected_patterns", "confirmed_at"),
                            "predictions": ("market_predictions", "generated_at")}[kind]
        forecast_clause = "AND (%s::int IS NULL OR p.horizon=%s)" if kind == "predictions" else ""
        forecast_parameters = (horizon, horizon) if kind == "predictions" else ()
        rows = read_rows(db, f"""SELECT p.id,p.{generated} AS "generatedAt",p.data_cutoff AS "dataCutoff",
          p.candle_time AS "candleTime",p.model_id AS "modelId",s.provider_symbol AS symbol,p.interval,p.details
          FROM {table} p JOIN stocks s ON s.id=p.stock_id WHERE s.provider_symbol=%s
            AND (%s::text IS NULL OR p.interval=%s) {forecast_clause} AND {chart_bound}
            AND (%s::bigint IS NULL OR p.id<%s) ORDER BY p.id DESC LIMIT %s""",
            (symbol, interval, interval, *forecast_parameters, *bounds, before, before, limit+1))
    items = [{**row.pop("details"), **row} for row in rows[:limit]]
    return {"items": items, "nextBefore": items[-1]["id"] if len(rows) > limit else None}

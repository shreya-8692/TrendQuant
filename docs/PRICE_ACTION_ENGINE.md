# Price action engine

The shared indicator registry calculates structure for charts and research. Both use completed candles in chronological order. Source or adjustment changes and relevant gaps reset the research sequence.

| Event | Rule |
| --- | --- |
| Swing high or low | A strict extreme across the configured number of candles on both sides. A strength of two confirms the swing only after the two later candles complete. |
| Higher or lower high or low | Compare a newly confirmed swing to the previous swing of the same kind. |
| Support and resistance | The last confirmed swing low and high. The chart draws these levels from the selected analysis. |
| Break of structure | The first closing cross of a confirmed swing or a new cross with the established direction. |
| Change of character | The first closing cross in the opposite direction of established structure. |
| Breakout and retest | A close beyond the preceding channel. A later touch near the breakout level that closes on the breakout side confirms the retest. The default channel is 20 bars and the default retest window is five bars. |
| Pullback and consolidation | The latest move opposes a five-bar trend within 1.5 times recent volatility. Consolidation compares recent volatility with its preceding rolling median. |

Research aligns higher-timeframe return and structure features with the primary candle’s available feature prefix. Both prices used in a comparison return must be available. A higher bar finishing after the primary candle, a mismatched provider or adjustment, or missing coverage yields an unavailable comparison. The signal service can withhold a candidate when the available intervals disagree.

Pattern geometry can show where a formation began. Its earlier boundary is contextual. The recognition candle is the one at which the CNN evaluated the completed sequence, and the history record keeps its actual generation time. [Pattern rules](CANDLESTICK_PATTERNS.md) · [Input alignment](MULTI_TIMEFRAME_ANALYSIS.md)

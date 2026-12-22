# Candlestick and chart pattern recognition

The last complete candle anchors the annotation. Its body is the absolute open-to-close move, and its wicks are the gaps between that body and the high or low. Rules express these shapes relative to the candle range. A short body with a long lower wick has different context after a rising sequence than after a falling sequence.

| Family | Implemented weak labels |
| --- | --- |
| Single candle | Hammer, Inverted Hammer, Hanging Man, Shooting Star, Doji, Dragonfly Doji, Gravestone Doji, Long-Legged Doji, Bullish and Bearish Marubozu, Spinning Top |
| Two candles | Bullish and Bearish Engulfing, Bullish and Bearish Harami, Piercing Line, Dark Cloud Cover, Tweezer Top, Tweezer Bottom, Inside Bar, Outside Bar |
| Three candles | Morning Star, Evening Star, Morning Doji Star, Evening Doji Star, Three White Soldiers, Three Black Crows, Three Inside Up, Three Inside Down |
| Reversal formations | Double and Triple Top and Bottom, Head and Shoulders, Inverse Head and Shoulders |
| Boundaries and continuation | Ascending, Descending and Symmetrical Triangles, Bull and Bear Flags, Rising and Falling Wedges, Rectangle, Cup and Handle, Breakout and Retest, Rising and Falling Trend Channels |

A Doji has a body of at most 10% of the range. Engulfing requires opposite candle directions and a current body containing the preceding body. Gravestone, Dragonfly and Long-Legged Doji may coexist with Doji. The chart formation rules use confirmed, strict pivots, a tolerance scaled by the median range and, for breakouts, a closing cross of the relevant boundary. The labels are reproducible definitions used for supervised learning.

Each label has its own output and threshold. The CNN can emit several labels for the same candle. `No Pattern` represents a weak-label window without an identified shape. Classes with insufficient support remain unavailable for that checkpoint. A recognized label may have model evidence without a matching geometric boundary.

Blind label exports contain only observations and trailing context. Reviewers provide labels independently and may leave an ambiguous case blank. Reviews attach to the exact window fingerprint. Disagreements and revised windows are excluded from independent evaluation. See [review commands](ML_DATASET.md) and [per-pattern results](MODEL_EVALUATION.md).

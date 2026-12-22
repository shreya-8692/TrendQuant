# LSTM and CNN-LSTM forecasts

An LSTM reads a sequence in order. Its gates control what to retain from earlier bars and what to pass to the next time step. The plain model learns that state directly from the feature sequence. The hybrid first learns short local sequences using two unpadded Conv1D layers with kernel size 3 and ReLU, then feeds the resulting time sequence to the LSTM. The filter output at each step summarizes completed input bars.

Both use a width-32 LSTM and take the final state through dropout and a linear layer. The result has shape `batch × 4 horizons × 3 directions`. Each horizon has its own bearish, sideways and bullish logits. Cross-entropy with class weights trains the four heads together. Softmax turns each head into three scores that sum to one. The separate calibration period supplies a fitted temperature for each head.

A training label uses the future close divided by the anchor close minus one. The dead band is the larger of a configured minimum move and the anchor volatility times its multiplier and the square root of the horizon. Returns inside the band are sideways. Horizons are 1, 3, 5 and 10 complete bars of the primary interval. A 5-candle forecast on a 2-session chart is a different outcome from 5 candles on a daily chart.

Validation compares the recurrent models against simpler baselines. The registry uses the validation score for the requested horizon among models from the same experiment. [Calibration](PROBABILITY_CALIBRATION.md) · [Held-out comparison](MODEL_EVALUATION.md)

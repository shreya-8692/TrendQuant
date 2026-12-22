# TrendQuant Alpha V3

## Alpha V2 diagnosis

The existing CNN-LSTM checkpoints scored their original genuine held-out datasets through the checked model loader. The five-candle daily head used 32 observations and 82 features for 51 stocks. Its 10,125 test windows, including 2,424 deliberately withheld-observation stress windows, produced 10,125 distinct probability vectors. The five-minute head used 32 observations and 87 features for 52 stocks and produced 4,161 distinct vectors from 4,161 test windows. Both audits cover realized bearish, sideways and bullish labels. Refitting the scaler on the original training rows reproduced the stored means and scales. The largest difference between the training and serving normalization computations was below 0.000008 on the audited test decision rows.

| Five-candle head | Training accuracy | Test accuracy | Test majority-class share | Median calibrated lead |
| --- | ---: | ---: | ---: | ---: |
| Daily | 36.85% | 39.05% | 38.24% | 2.48 pp |
| Five-minute | 36.33% | 29.87% | 38.52% | 1.97 pp |

The daily raw bearish probabilities had a standard deviation of 5.25 percentage points. The fitted temperature of 3.57 reduced that to 1.42 points. The five-minute raw scores were already compressed. Its fitted temperature of 0.60 widened the spread, while the test result remained below the majority-class share. The daily head returned bullish for 333 windows, compared with 2,939 bullish outcomes. The five-minute head returned bullish for 2,492 windows, compared with 1,101 bullish outcomes. These results show weak directional separation and shifts in class preference across intervals. Training accuracy was also low. The reported evidence supports weak learned separation under the original task, with calibration making the daily probabilities appear closer still.

The inference caches hold checked model weights by identifier, checksum and configuration. Feature results and logits are held within each analysis request, where the requested listing, interval and viewport determine the input. The existing immutable prediction key includes model, stock, interval, candle and horizon. The same candle and horizon intentionally reuse their original record after a repeated request. Full test counts, representative feature values and probabilities are saved under `ml-engine/artifacts/reports/alpha-v3/`.

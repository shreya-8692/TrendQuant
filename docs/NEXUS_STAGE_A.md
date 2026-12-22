# TrendQuant Nexus AI Stage A

## Why Alpha V2 forecasts repeated

The five-candle checkpoints used genuine, stock-specific inputs, but their scores usually had a small lead over the second class. The daily models had weak directional separation before calibration. The fitted daily temperatures compressed the probabilities further. The five-minute CNN-LSTM produced weakly separated raw scores and favored bullish outcomes too often. The audit reproduced the training-only scaler and loaded the original weights through the SHA-256-checked registry.

| Five-candle checkpoint | Listings | Distinct held-out vectors | Training accuracy | Test accuracy | Test majority share | Median calibrated lead |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Daily LSTM | 51 | 10,125 / 10,125 | 36.61% | 37.76% | 38.24% | 1.66 pp |
| Daily CNN-LSTM | 51 | 10,125 / 10,125 | 36.85% | 39.05% | 38.24% | 2.48 pp |
| Five-minute CNN-LSTM | 52 | 4,161 / 4,161 | 36.33% | 29.87% | 38.52% | 1.97 pp |

The daily archive includes 2,424 held-out stress windows that intentionally withheld a genuine input candle. All three forward-return classes had substantial support. The daily CNN-LSTM chose bullish on 333 windows with 2,939 observed bullish outcomes. The five-minute CNN-LSTM chose bullish on 2,492 windows with 1,101 observed bullish outcomes. The daily CNN-LSTM bearish probability standard deviation fell from 5.25 to 1.42 percentage points after applying its temperature of 3.57. Across the three checkpoints the largest training/serving normalization difference was below 0.000008. These diagnostics establish weak learned separation and class preferences. Whether different inputs or a different architecture improve that separation remains an empirical question.

Four archived Express responses passed symbol, interval, probability-sum and leading-class mapping checks. The daily captures used the same LSTM on different stock windows and returned different probabilities. Reliance led bearish at 35.94%, SBI Life led sideways at 33.61%, and Infosys led sideways at 34.95%. Source inspection confirmed that the chart scopes analysis by symbol, interval, viewport and horizon. FastAPI builds features inside the request for the resolved listing, the shared cache holds verified model weights keyed by identifier, checksum and configuration, and persisted forecasts are scoped by model, stock, interval, candle and horizon.

## News data and availability

The [seed CSV](../ml-engine/data/nexus_issuer_releases.csv) contains 22 manually sourced releases with original factual summaries and direct source URLs. It covers 20 Infosys releases, one Tata Consultancy Services release and one Pearson announcement concerning Tata Consultancy Services. The PR Newswire distribution times span 13 April 2022 through 23 July 2026. The file records the displayed publication minute with its offset and uses the end of that minute as the conservative availability cutoff. These times describe when this source released the information. Other outlets could have published earlier. The selection is sparse and concentrated in Technology. Refer to the CSV for each release and timestamp. [Infosys release](https://www.prnewswire.com/news-releases/revenue-crosses-20-billion-mark-with-resilient-growth-of-3-1-in-fy-26-in-constant-currency-302751881.html) · [TCS release](https://www.prnewswire.com/news-releases/tcs-delivers-strong-q3-rev-crosses-7-bn-propelled-by-cloud-demand-and-market-share-gains-301717006.html) · [Pearson release](https://www.prnewswire.com/news-releases/tcs-and-pearson-partner-to-accelerate-ai-powered-learning-for-global-industries-302716317.html)

CSV and JSONL imports accept issuer releases, exchange disclosures and historical news from sources authorized for the intended use. Use the seed headers as the record contract. `source_metadata.rights` records the license, permission or factual-summary basis. Include offset-aware `published_at` and `first_available_at` for the exact version supplied. Use `source_release` for a verified source release time, `archived_version` for an independently timestamped historical version and `captured` for a known acquisition time. Keep the same source item ID and supply the new availability timestamp for corrections. Archive an undated or mutable current text version with its verified capture time. Preserve a stable issuer-qualified symbol and the sector associated with the record.

The RSS and Atom command reads authorized local feed snapshots and stores headlines. Feed entries require an original publication timestamp. The recorded capture time controls availability, so importing an old article from a feed today cannot add it to a historical decision. PostgreSQL stores each distinct observed version and treats repeat imports as idempotent. At each decision the join selects the latest eligible version per source item, then deduplicates near-time copies by canonical URL, normalized headline or matching text. Scheduled records are excluded from the released-news experiment.

The snapshot contains the price data hash, feature order, split boundaries, target definition, source metadata, news references and an explicit news-present mask. A false mask means no eligible article was available in the supplied corpus. It leaves real-world news coverage unknown. Publication and first availability must both precede a decision. In particular, releases after the market close enter only later decisions. The price windows retain their original global split and unseen-stock assignments. The join also purges windows whose news lookback crosses a split boundary and drops the archived withheld-input stress windows.

## Measured coverage

The daily run used the existing Alpha V2.2 archive of genuine Yahoo Finance candles. The price archive uses retrospective completion times and lacks a full historical revision journal. Nexus requires an as-known price snapshot by default. The command below explicitly opts into a retrospective price experiment. The news join applies the same availability checks in both modes. The selected price universe comes from the existing exchange listing snapshot, so historical constituent and delisting coverage remains incomplete.

| Daily partition | Price windows | Windows with news | Matched release versions |
| --- | ---: | ---: | ---: |
| Training | 26,614 | 32 | 8 |
| Validation | 6,609 | 14 | 3 |
| Calibration | 6,988 | 9 | 2 |
| Final test | 7,701 | 22 | 5 |
| Total | 47,912 | 77 | 18 |

Infosys and TCS each have 1,238 price candles from 2 December 2021 through 8 December 2026 and 970 retained evaluation windows. Infosys has 67 windows linked to 16 releases. TCS has 10 windows linked to two releases. The other 49 daily listings have zero news links. The machine-readable coverage report includes every listing and its price and news counts. The supplied seed has no independently licensed newsroom archive, broad exchange disclosure history or economic data.

The five-minute coverage check retained 15,941 windows for 52 listings with a one-day news lookback. The eligible price windows began in September 2026, after the last supplied release, so zero windows joined to news. The five-candle evaluation reported insufficient coverage for the text experiments. The per-symbol report is `artifacts/nexus/reports/coverage-5m.json`.

## Baseline results

The offline Stage A direction models are multinomial logistic regressions. The numerical baselines summarize each 32-candle window with the final value, mean and standard deviation per feature. The text baselines pool training-only TF-IDF word and bigram features and carry the news-present mask. Logistic regularization is selected on validation log loss. The separate calibration partition fits a direction temperature, return-residual quantiles and any eligible research replay threshold. Ridge regression estimates five-candle returns. All rows use the same Alpha V2 future-return target and volatility-scaled class boundaries. A Transformer, FinBERT and neural fusion belong to later stages.

| Five-candle final test | Balanced accuracy | Macro F1 | Log loss | Return MAE | Central 80% coverage |
| --- | ---: | ---: | ---: | ---: | ---: |
| Training class prior | 0.3333 | 0.1506 | 1.1024 | 2.92% | 68.50% |
| A · Price only | 0.3474 | 0.2738 | 1.1062 | 2.92% | 68.60% |
| B · Price and technical features | 0.3521 | 0.3143 | 1.1097 | 2.92% | 68.76% |
| C · News only | 0.3333 | 0.1506 | 1.1024 | 2.92% | 68.54% |
| D · Price, technical features and news text | 0.3523 | 0.3151 | 1.1098 | 2.92% | 68.87% |
| D · News availability only, with price and technical features | 0.3515 | 0.3143 | 1.1097 | 2.92% | 68.81% |

The fusion baseline's log loss was worse than both the price-and-technical baseline and the class prior. On the 22 test windows with news, B and D had the same macro F1 of 0.3985, and D had higher log loss. The test held five distinct releases, so adjacent news-linked windows largely measure repeated exposure to the same events. Nominal 80% return intervals covered about 69% of outcomes. The report contains complete calibration bins, class errors, quantile scores and the research replay. B and D each qualified 351 test candidates at calibration-selected thresholds and simulated 29 nonoverlapping long trades after 0.30% round-trip fees and slippage. Their retrospective replay returns were 7.25% and 10.61% respectively. These short, overlapping-label studies leave the benefit of text unproven. Stage A artifacts are local research outputs.

## Reproduce

From `ml-engine/`, use the existing research environment. The archived inputs are local Phase 7 artifacts described in the [existing measurements](MODEL_EVALUATION.md).

```bash
set -o pipefail
export OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2
report=artifacts/nexus/reports
mkdir -p "$report"
daily=artifacts/datasets/1ad9daf7d4c6e35299a4.npz
intraday=artifacts/datasets/b27b3d29d39bb2a63b64.npz

.venv/bin/python -m app.intelligence.cli alpha-v2-audit "$daily" \
  lstm-1d-0dfa968804044a9cb36e > "$report/alpha-v2-lstm-1d.json"
.venv/bin/python -m app.intelligence.cli alpha-v2-audit "$daily" \
  cnn-lstm-1d-5579ce91ad1546429699 > "$report/alpha-v2-cnn-lstm-1d.json"
.venv/bin/python -m app.intelligence.cli alpha-v2-audit "$intraday" \
  cnn-lstm-5m-d6723bf0f962487a9104 > "$report/alpha-v2-cnn-lstm-5m.json"
.venv/bin/python -m app.nexus.cli audit-api artifacts/reports/alpha-v3/v2-api-audit.json \
  > "$report/alpha-v2-api.json"

.venv/bin/python -m app.nexus.cli prepare "$daily" --news data/nexus_issuer_releases.csv \
  --allow-retrospective-prices > "$report/coverage-19991b4b36b40b065f02.json"
.venv/bin/python -m app.nexus.cli evaluate artifacts/nexus/datasets/19991b4b36b40b065f02.npz \
  --horizon 5 > "$report/evaluation-19991b4b36b40b065f02-h5.json"
.venv/bin/python -m app.nexus.cli prepare "$intraday" --news data/nexus_issuer_releases.csv \
  --lookback-days 1 --allow-retrospective-prices > "$report/coverage-5m.json"
.venv/bin/python -m app.nexus.cli evaluate artifacts/nexus/datasets/9479d9f75384aea415d8.npz \
  --horizon 5 > "$report/evaluation-9479d9f75384aea415d8-h5.json"
.venv/bin/python -m unittest discover -s tests
```

To store news in PostgreSQL, run `npm run db:migrate` from the repository root. Use the seeded instrument master and export the local `DATABASE_URL` as described in [research setup](../README.md#use-local-market-research). From `ml-engine/`, run the following commands.

```bash
.venv/bin/python -m app.nexus.cli import-news data/nexus_issuer_releases.csv
.venv/bin/python -m app.nexus.cli prepare "$daily" --allow-retrospective-prices
```

To import an authorized feed snapshot, supply its actual capture time, the relevant listing and the permission basis for keeping the headlines.

```bash
.venv/bin/python -m app.nexus.cli import-feed "$NEXUS_FEED_FILE" --symbol "$NEXUS_SYMBOL" \
  --sector "$NEXUS_SECTOR" --source "$NEXUS_SOURCE" --rights "$NEXUS_RIGHTS" \
  --captured-at "$NEXUS_CAPTURED_AT"
```

For a fully as-known study, first prepare the price snapshot using `.venv/bin/python -m app.intelligence.cli prepare --interval 1d --sequence 32 --as-known`. Then pass its printed path to `app.nexus.cli prepare` with the authorized news corpus. Historical price revisions must have suitable original availability evidence and enough usable sequences for all four partitions.

## Verification

The migration ran on an isolated PostgreSQL instance. The first import inserted 22 records, its repeat inserted zero, and a dataset prepared from PostgreSQL matched the CSV-backed dataset. Preparation rejected the retrospective price archive when the explicit opt-in was omitted. Timing tests cover after-close publication, delayed availability, corrections, syndicated copies, scheduled releases, split boundaries and training-only vocabulary.

The Express suite passed 69 tests, the frontend suite passed two, and the Python suite passed 29 with one optional registered-checkpoint integration test skipped. The three original checkpoints were exercised separately through the checked loader in the audit above.

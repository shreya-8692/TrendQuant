# Probability calibration

The directional model emits three logits per horizon. Dividing them by a learned positive temperature before softmax adjusts how concentrated the scores are. A temperature above one softens the scores. Maximizing the model class is unchanged, so the same direction can have a lower, better-calibrated confidence.

The calibrator minimizes log loss on its own chronological period after training and validation. Log loss penalizes a confident incorrect forecast. The multiclass Brier score sums squared differences between predicted probabilities and the one-hot result. Lower scores indicate closer predictions in both cases. The held-out reliability diagram plots the average forecast probability against observed class frequency in ten bins.

Candidate thresholds are evaluated per direction and horizon from 55% through 90%. Curves show qualifying count, coverage, observed precision and a Wilson lower bound. The gate requires at least 40 calibration candidates and a lower bound above both 55% and the class frequency plus five percentage points. For actionable candidates, it also requires enough realized research opens, positive simulated expectancy after friction, and a minimum downside criterion for longs. The two leading classes must be at least 12 percentage points apart.

Adjacent windows and stocks are correlated. The Wilson bound is a screening statistic, and the held-out report includes session-block accuracy intervals to show time-period sensitivity. A user-selected minimum can tighten a calibrated gate only to another qualifying threshold. The untouched test shows threshold performance without choosing new thresholds. [Evaluation](MODEL_EVALUATION.md)

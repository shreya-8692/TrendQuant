# Indicator catalog

C, H, L, V denote close, high, low and volume. TP is (H + L + C) ÷ 3. A period counts eligible bars in the selected interval. EMA uses α = 2 ÷ (n + 1), Wilder smoothing uses α = 1 ÷ n, and both seed with the arithmetic mean of the first complete window. Variance within chart studies is population variance. Missing warm-up and invalid denominators are omitted. A flat RSI is 50; flat directional movement is zero.

| Category | Indicator | Formula or rule |
| --- | --- | --- |
| Trend | SMA, EMA, WMA | Arithmetic, exponential and linearly weighted (weights 1 to n, oldest to latest) moving averages of close |
| Trend | HMA | WMA over rounded √n of 2×WMA(floor(n/2)) − WMA(n) |
| Trend | DEMA, TEMA | 2×EMA₁ − EMA₂ and 3×EMA₁ − 3×EMA₂ + EMA₃, where each EMA stage smooths the previous one |
| Trend | Supertrend | Midpoint ± multiplier×ATR. Prior close and prior bands constrain the trailing bands. The state changes when close crosses the active side. |
| Trend | ADX, DMI | Directional movements are the dominant positive high gain or low decline, Wilder-smoothed and divided by smoothed true range ×100. ADX smooths 100×abs(+DI−−DI)/(+DI+−DI). |
| Trend | Parabolic SAR | Seed direction with the first two closes. Move SAR toward the extreme by its acceleration. Clamp to the previous two opposite extremes. Reset direction and acceleration on reversal. |
| Trend | Aroon | 100×(n−bars since most recent window high/low)÷n over n+1 bars |
| Trend | Ichimoku | Midranges of conversion/base/span windows; Span A is the conversion/base mean. Feature series keep Span A and B at their source timestamps. The separate visual series shifts the spans forward and close backward by the base period, using existing chart time slots. |
| Momentum | RSI | 100×Wilder gains÷(Wilder gains + Wilder losses) |
| Momentum | MACD | Fast EMA − slow EMA, EMA signal and histogram difference |
| Momentum | Stochastic Oscillator, Stochastic RSI | 100×position of close in OHLC range, or RSI in its own rolling range, plus an SMA signal |
| Momentum | ROC, Momentum | 100×(C−lagged C)÷lagged C and C−lagged C |
| Momentum | CCI | (TP−SMA(TP))÷(0.015×mean absolute deviation from window mean) |
| Momentum | Williams %R | −100×(window high−C)÷(window high−window low) |
| Volatility | ATR | Wilder smoothing of max(H−L, abs(H−prior C), abs(L−prior C)) |
| Volatility | Bollinger Bands | SMA(C) ± multiplier×population standard deviation |
| Volatility | Keltner Channels | EMA(C) ± multiplier×ATR |
| Volatility | Donchian Channels | Rolling highest high, lowest low and their midpoint |
| Volatility | Rolling Standard Deviation | Square root of population variance over close |
| Volume | Volume Moving Average, Relative Volume | SMA(V) and V÷average volume of the preceding n bars |
| Volume | VWMA, OBV | Sum(C×V)÷sum(V) and cumulative sign(C−prior C)×V |
| Volume | MFI | 100×positive signed TP×V flows ÷ total absolute TP×V flows; direction is change of TP |
| Volume | CMF, Accumulation/Distribution | Money-flow volume is V×(2C−H−L)÷(H−L), zero for a flat candle. CMF divides rolling flow by rolling volume. The A/D line sums flow cumulatively. |
| Volume | Session VWAP | Sum(TP×V)÷sum(V) since session open using complete intraday bars. The library implements and tests it. The catalog disables it for the current daily-only feed. |
| Levels | Traditional Pivot Points | Prior bar TP. R1/S1 mirror low/high about the pivot, R2/S2 offset one full range, and R3/S3 extend prior high/low by two times pivot-to-opposite extreme distance. |
| Levels | Central Pivot Range | Prior TP and the ordered pair (H+L)/2 and 2×TP−(H+L)/2 |
| Levels | Fibonacci Retracement | Latest two alternating confirmed swings A/B. Levels B−r(B−A), with r = .236, .382, .5, .618, .786. |
| Levels | Fibonacci Extension | Latest three alternating confirmed swings A/B/C. Levels C+r(B−A), with r = .618, 1, 1.618, 2.618. |
| Levels | Swing Support and Resistance | Latest confirmed low and high |
| Structure | Swing High, Swing Low | Strict extreme relative to s prior and s later bars; timestamp the event at bar +s |
| Structure | Higher High, Higher Low, Lower High, Lower Low | Compare a confirmed swing with the previous confirmed swing of the same type |
| Structure | Break of Structure, Change of Character | Close crosses a confirmed swing level for the first time. The first crossing or one in the established direction is a break. An opposite crossing changes direction. |
| Structure | Breakout, Retest | A close strictly outside the preceding n-bar high/low is a breakout. The first later touch within a percentage buffer that closes on the breakout side is a retest. A configured time limit or close through the buffer invalidates the setup. |

Fibonacci levels are derived studies. Users can separately add and remove manual horizontal drawing levels. Manual drawings never become model features automatically.

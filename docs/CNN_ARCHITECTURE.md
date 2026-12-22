# CNN pattern classifier

A one-dimensional convolution slides a short learned filter across consecutive candles. An early filter can respond to a combination such as short body, long wick and prior decline. Later filters can combine several such responses. The filters are learned from training data.

The published width-64 CNN accepts `batch × candles × features` and transposes to `batch × features × candles` for PyTorch Conv1D. Three convolutions use channels 64, 128 and 128 with kernel sizes 5, 3 and 3. Batch normalization follows the first layer. ReLU follows each convolution. Max pooling halves the time dimension after the second layer. Concatenating the time average and the final pooled activation preserves both overall shape and the most recent signal. Dropout and a linear layer produce one logit per supported label.

Independent sigmoid outputs allow patterns to overlap. Binary cross-entropy learns each label, with positive-class weights computed from training frequency. The optimizer is AdamW, gradients are clipped and the checkpoint with the lowest monitored validation loss is saved. Validation F1 selects each label’s operating threshold.

The signal gate receives pattern labels and their CNN scores as context. A CNN score describes a pattern label, while the directional model estimates a future return class. [Pattern rules](CANDLESTICK_PATTERNS.md) · [Measured results](MODEL_EVALUATION.md)

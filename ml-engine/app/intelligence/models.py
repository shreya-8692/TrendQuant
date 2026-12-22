"""CPU-compatible PyTorch architectures. Inputs have shape batch × candles × features."""
import random

import numpy as np
import torch
from torch import nn
from torch.utils.data import Dataset


def seed_everything(seed, threads=2):
    torch.set_num_threads(threads)
    torch.manual_seed(seed)
    np.random.seed(seed)
    random.seed(seed)
    torch.use_deterministic_algorithms(True, warn_only=True)


def device_for(mode):
    if mode == "auto":
        if torch.cuda.is_available():
            return torch.device("cuda")
        if hasattr(torch, "xpu") and torch.xpu.is_available():
            return torch.device("xpu")
        if torch.backends.mps.is_available():
            return torch.device("mps")
    return torch.device("cpu")


class PatternCNN(nn.Module):
    def __init__(self, features, labels, width=32, dropout=.2):
        super().__init__()
        self.extract = nn.Sequential(
            nn.Conv1d(features, width, 5, padding=2), nn.BatchNorm1d(width), nn.ReLU(),
            nn.Conv1d(width, width * 2, 3, padding=1), nn.ReLU(), nn.MaxPool1d(2),
            nn.Conv1d(width * 2, width * 2, 3, padding=1), nn.ReLU(),
        )
        self.classify = nn.Sequential(nn.Dropout(dropout), nn.Linear(width * 4, labels))

    def forward(self, sequence):
        moments = self.extract(sequence.transpose(1, 2))
        representation = torch.cat((moments.mean(dim=2), moments[:, :, -1]), dim=1)
        return self.classify(representation)


class DirectionLSTM(nn.Module):
    def __init__(self, features, width=32, dropout=.2, hybrid=False, horizons=4, gru=False, outcomes=False):
        super().__init__()
        self.convolution = nn.Sequential(nn.Conv1d(features, width, 3, padding=0), nn.ReLU(),
                                         nn.Conv1d(width, width, 3, padding=0), nn.ReLU()) if hybrid else None
        self.recurrent = (nn.GRU if gru else nn.LSTM)(width if hybrid else features, width, batch_first=True)
        self.fields = 12 if outcomes else 3
        self.outputs = nn.Sequential(nn.Dropout(dropout), nn.Linear(width, horizons * self.fields))
        self.horizons = horizons

    def forward(self, sequence):
        if self.convolution is not None:
            sequence = self.convolution(sequence.transpose(1, 2)).transpose(1, 2)
        output, _ = self.recurrent(sequence)
        return self.outputs(output[:, -1]).reshape(len(sequence), self.horizons, self.fields)


def create_model(metadata):
    kind = metadata["architecture"]
    features = len(metadata["features"])
    width = metadata["width"]
    dropout = metadata["dropout"]
    if kind == "cnn":
        return PatternCNN(features, len(metadata["labels"]), width, dropout)
    if kind in ("lstm", "cnn-lstm", "gru"):
        return DirectionLSTM(features, width, dropout, kind == "cnn-lstm", len(metadata["labels"]),
                             gru=kind == "gru", outcomes=metadata.get("outcomeHeads", False))
    raise ValueError("Unsupported model architecture.")


class Windows(Dataset):
    def __init__(self, features, ends, targets, length, indices):
        self.features = features
        self.ends = ends
        self.targets = targets
        self.length = length
        self.indices = indices

    def __len__(self):
        return len(self.indices)

    def __getitem__(self, position):
        index = self.indices[position]
        end = self.ends[index]
        return torch.from_numpy(self.features[end-self.length+1:end+1]), torch.as_tensor(self.targets[index])

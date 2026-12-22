import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from app.nexus.dataset import DAY, attach_news, retained_rows, visible_news
from app.nexus.evaluate import news_features
from app.nexus.news import load_feed, normalize


def event(**changes):
    row = {"symbol": "INFY.NS", "sector": "Technology", "source": "Test publisher", "source_kind": "archive",
           "source_url": "https://example.test/quarter", "headline": "Quarterly release", "permitted_text": "Original text",
           "published_at": "2024-05-13T16:00:00+05:30", "first_available_at": "2024-05-13T16:02:00+05:30",
           "availability_basis": "archived_version", "event_category": "earnings",
           "source_metadata": {"rights": "Test fixture"}}
    return normalize({**row, **changes})


def stamp(value):
    return datetime.fromisoformat(value).timestamp()


class NexusTests(unittest.TestCase):
    def test_close_then_release_then_correction_without_repainting(self):
        original = event()
        correction = event(permitted_text="Corrected text", first_available_at="2024-05-15T12:00:00+05:30")
        syndicated = event(source="Test syndicator", source_url="https://syndicator.test/release?utm_medium=rss",
                           published_at="2024-05-14T09:00:00+05:30", first_available_at="2024-05-14T09:00:00+05:30")
        cutoffs = list(map(stamp, ("2024-05-13T15:30:00+05:30", "2024-05-13T16:02:00+05:30",
                                   "2024-05-14T15:30:00+05:30", "2024-05-15T15:30:00+05:30",
                                   "2024-05-21T15:30:00+05:30")))
        self.assertEqual(list(visible_news([original, correction, syndicated], cutoffs, 7 * DAY)),
                         [[], [], [0], [1], []])
        self.assertEqual(syndicated["source_url"], "https://syndicator.test/release")

    def test_join_requires_symbol_and_actual_release(self):
        articles = [event(), event(symbol="TCS.NS"), event(event_state="scheduled", source_url="https://a.test/info")]
        at = stamp("2024-05-14T10:00:00+00:00")
        price = {"stock": np.array([1, 2, 3]), "decision": np.array([at, at, at])}
        self.assertEqual(attach_news(price, np.arange(3), {1: "INFY.NS", 2: "TCS.NS", 3: "WIPRO.NS"},
                                     articles, 7 * DAY), [[0], [1], []])

    def test_partition_embargo_preserves_original_splits(self):
        boundary = datetime.fromtimestamp(30 * DAY, timezone.utc).isoformat()
        config = {"boundaries": [boundary, datetime.fromtimestamp(60 * DAY, timezone.utc).isoformat(),
                                 datetime.fromtimestamp(90 * DAY, timezone.utc).isoformat()]}
        price = {"row": np.arange(5), "start": DAY * np.array([10, 12, 31, 33, 34]),
                 "anchor": DAY * np.array([20, 26, 36, 39, 40]), "decision": DAY * np.array([20, 26, 36, 39, 40]),
                 "target": DAY * np.array([25, 30, 41, 44, 45]), "splits": np.array([0, 0, 1, 1, 1]),
                 "gap_group": np.array([0, 0, 0, 0, 2])}
        np.testing.assert_array_equal(retained_rows(price, config, 7 * DAY), [0, 3])

    def test_feed_capture_never_backdates_text(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "issuer.xml"
            path.write_text("""<feed xmlns="http://www.w3.org/2005/Atom">
                <entry><id>a</id><title>Results</title><link href="https://example.test/a"/>
                    <published>2024-05-13T10:00:00Z</published></entry>
                <entry><id>b</id><title>Revised</title><link href="https://example.test/b"/>
                    <updated>2024-05-13T10:00:00Z</updated></entry>
            </feed>""", encoding="utf-8")
            result = load_feed(path, symbol="INFY.NS", sector="Technology", source="Test issuer",
                               rights="Test fixture", captured_at="2024-05-16T10:00:00Z")
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["first_available_at"], "2024-05-16T10:00:00+00:00")
        self.assertIsNone(result[0]["permitted_text"])
        with self.assertRaisesRegex(ValueError, "cannot precede publication"):
            event(first_available_at="2024-05-12T10:00:00Z")
        with self.assertRaisesRegex(ValueError, "explicit UTC offset"):
            event(published_at="2024-05-12T10:00:00")

    def test_text_vocabulary_uses_only_training_articles(self):
        articles = [event(headline="alpha", permitted_text=None), event(headline="omegaundisclosed", permitted_text=None)]
        data = {"news_offsets": np.array([0, 1, 2, 2]), "news_index": np.array([0, 1])}
        matrix, error = news_features(articles, data, {"train": np.array([0])})
        self.assertIsNone(error)
        np.testing.assert_array_equal(matrix.toarray(), [[1], [0], [0]])

import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "fetch-attention.py"
SPEC = importlib.util.spec_from_file_location("fetch_attention", SCRIPT)
fetch_attention = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fetch_attention)
FETCHED_AT = "2026-10-01T00:00:00Z"


class AttachTests(unittest.TestCase):
    def test_missing_metrics_leave_entries_unchanged(self):
        for url, by_id in [
            ("https://x.com/demo/status/123", {}),
            ("https://x.com/demo/status/123", {"456": {"like_count": 3}}),
            ("https://x.com/demo/status/123", {"123": {}}),
            ("https://x.com/demo/status/123", {"123": None}),
            ("https://x.com/demo/status/123", {"123": {"like_count": None}}),
            ("https://x.com/demo/status/123", {"123": {"unknown_count": 3}}),
            ("https://example.com/demo", {"123": {"like_count": 3}}),
            (None, {"123": {"like_count": 3}}),
        ]:
            for has_attention in (False, True):
                with self.subTest(url=url, by_id=by_id, has_attention=has_attention):
                    entry = {"source_url": url, "title": "Existing entry"}
                    if has_attention:
                        entry["attention"] = {
                            "fetched_at": "2026-09-06T07:00:00Z",
                            "metrics": {"impressions": 100, "likes": 2},
                        }
                    before = copy.deepcopy(entry)
                    self.assertEqual(fetch_attention.attach([entry], by_id, FETCHED_AT), 0)
                    self.assertEqual(entry, before)

    def test_attention_matches_only_its_own_status_url(self):
        valid = (
            "https://x.com/demo/status/123",
            "http://twitter.com/demo/status/123",
            "https://WWW.X.COM/demo/status/123?ref=test",
            "https://mobile.twitter.com/demo/status/123/photo/1",
            "https://www.twitter.com/demo/status/123#note",
            "https://mobile.x.com/demo/status/123/",
            "https://m.twitter.com/demo/status/123",
            "https://x.com/i/status/123",
        )
        invalid = (
            "https://notx.com/demo/status/123",
            "https://faketwitter.com/demo/status/123",
            "https://example.test/x.com/demo/status/123",
            "https://example.test/?next=https://x.com/demo/status/123",
            "https://x.com/redirect/x.com/demo/status/123",
            "https://x.com/demo/status/123suffix",
            "https://x.com/demo/status/123.0",
            "ftp://x.com/demo/status/123",
            "x.com/demo/status/123",
            "https://[malformed/x.com/demo/status/123",
            True,
            {"url": "https://x.com/demo/status/123"},
        )
        for url in (*valid, *invalid):
            for populated in (False, True):
                with self.subTest(url=url, populated=populated):
                    entry = {"source_url": url, "title": "Existing entry"}
                    if populated:
                        entry["attention"] = {"metrics": {"likes": 8}}
                    before = copy.deepcopy(entry)
                    expected = url in valid
                    self.assertEqual(
                        fetch_attention.attach([entry], {"123": {"like_count": 3}}, FETCHED_AT),
                        int(expected),
                    )
                    if expected:
                        self.assertEqual(entry["attention"]["status_id"], "123")
                        self.assertEqual(entry["attention"]["metrics"], {"likes": 3})
                    else:
                        self.assertEqual(entry, before)

    def test_ambiguous_status_paths_leave_attention_unchanged(self):
        invalid = (
            "https://x.com/demo/status/123/../../../other/status/456",
            "https://x.com/demo/status/123/%2e%2e/%2E%2e/%2E%2E/other/status/456",
            "https://x.com/demo/status/123/.%2e/.%2E/.%2e/other/status/456",
            "https://x.com/demo/status/123/%2e./%2E./%2e./other/status/456",
            "https://x.com/demo/status/123/./photo/1",
            "https://x.com/demo/status/123/%2E/photo/1",
            r"https://x.com/demo/status/123/..\..\..\other/status/456",
            r"https://x.com/demo/status/123/photo\1",
        )
        valid = (
            "https://www.twitter.com/demo/status/123/photo/1?next=/../other/status/456",
            "https://mobile.x.com/demo/status/123#%2e%2e/other/status/456",
            "https://x.com/demo/status/123/photo/figure..1",
            "https://x.com/demo/status/123/photo/%252e",
            "https://x.com/demo/status/123/photo/...",
            r"https://x.com/demo/status/123?text=..\other#%2e",
        )
        by_id = {"123": {"like_count": 3}, "456": {"like_count": 4}}
        for url in (*valid, *invalid):
            for populated in (False, True):
                with self.subTest(url=url, populated=populated):
                    entry = {"source_url": url}
                    if populated:
                        entry["attention"] = {"metrics": {"likes": 8}}
                    before = copy.deepcopy(entry)
                    expected = url in valid
                    self.assertEqual(fetch_attention.attach([entry], by_id, FETCHED_AT), int(expected))
                    if expected:
                        self.assertEqual(entry["attention"]["status_id"], "123")
                        self.assertEqual(entry["attention"]["metrics"], {"likes": 3})
                    else:
                        self.assertEqual(entry, before)

    def test_partial_map_updates_only_matching_entry(self):
        entries = [
            {"source_url": "https://twitter.com/demo/status/123", "title": "Updated"},
            {"source_url": "https://x.com/demo/status/456", "attention": {"metrics": {"likes": 8}}},
        ]
        untouched = copy.deepcopy(entries[1])
        by_id = {"123": {
            "impression_count": "1000", "like_count": 3, "repost_count": 2,
            "reply_count": 1, "quote_count": 0, "bookmark_count": 4,
        }}
        self.assertEqual(fetch_attention.attach(entries, by_id, FETCHED_AT), 1)
        self.assertEqual(entries[0], {
            "source_url": "https://twitter.com/demo/status/123", "title": "Updated",
            "attention": {
                "platform": "x", "status_id": "123", "fetched_at": FETCHED_AT,
                "freshness": "ok",
                "metrics": {"impressions": 1000, "likes": 3, "reposts": 2,
                            "replies": 1, "quotes": 0, "bookmarks": 4},
                "derived": {"engage_per_1k_impr": 10.0},
            },
        })
        self.assertEqual(entries[1], untouched)

    def test_explicit_zero_updates_without_inventing_missing_counts(self):
        entry = {
            "source_url": "https://x.com/demo/status/123",
            "attention": {"metrics": {"likes": 8}, "derived": {"engage_per_1k_impr": 2.0}},
        }
        self.assertEqual(fetch_attention.attach([entry], {"123": {"like_count": 0}}, FETCHED_AT), 1)
        self.assertEqual(entry["attention"]["metrics"], {"likes": 0})
        self.assertNotIn("derived", entry["attention"])

    def test_counts_never_coerce_booleans_fractions_or_negatives(self):
        for src, _ in fetch_attention.API_TO_UI:
            for value in (True, False, 1.9, -0.5, -3, "-2"):
                with self.subTest(field=src, value=value):
                    entry = {"source_url": "https://x.com/demo/status/123",
                             "attention": {"metrics": {"likes": 8}}}
                    before = copy.deepcopy(entry)
                    with self.assertRaises(ValueError):
                        fetch_attention.attach([entry], {"123": {src: value}}, FETCHED_AT)
                    self.assertEqual(entry, before)

    def test_whole_counts_keep_supported_numeric_forms_and_missing_values(self):
        for value, expected in ((0, 0), ("0", 0), (42, 42), (42.0, 42), ("42", 42)):
            with self.subTest(value=value):
                self.assertEqual(fetch_attention.map_metrics({"like_count": value,
                                                              "reply_count": None}),
                                 {"likes": expected})

    def test_invalid_metric_still_raises(self):
        entry = {"source_url": "https://x.com/demo/status/123", "attention": {"metrics": {"likes": 8}}}
        before = copy.deepcopy(entry)
        with self.assertRaises(ValueError):
            fetch_attention.attach([entry], {"123": {"like_count": "invalid"}}, FETCHED_AT)
        self.assertEqual(entry, before)


class CommandTests(unittest.TestCase):
    def test_empty_and_partial_refresh_for_both_document_shapes(self):
        for wrapped in (False, True):
            with self.subTest(wrapped=wrapped), tempfile.TemporaryDirectory() as directory:
                target = Path(directory) / "entries.json"
                metrics = Path(directory) / "metrics.json"
                entries = [
                    {"source_url": "https://x.com/demo/status/123", "attention": {"metrics": {"likes": 8}}},
                    {"source_url": "https://x.com/demo/status/456", "attention": {"metrics": {"likes": 9}}},
                    {"source_url": "https://example.com/demo"},
                ]
                document = {"entries": entries, "title": "Catalog"} if wrapped else entries
                target.write_text(json.dumps(document))
                for by_id, count in [({}, 0), ({"123": {"like_count": 3}}, 1)]:
                    metrics.write_text(json.dumps({"fetched_at": FETCHED_AT, "by_status_id": by_id}))
                    result = subprocess.run(
                        [sys.executable, str(SCRIPT), "--metrics", str(metrics), "--targets", str(target)],
                        capture_output=True, text=True,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(result.stdout, f"{target}: attached attention on {count}/3 entries\n")
                    output = json.loads(target.read_text())
                    output_entries = output["entries"] if wrapped else output
                    self.assertEqual(output_entries[1:], entries[1:])
                    if count:
                        self.assertEqual(output_entries[0]["attention"]["metrics"], {"likes": 3})
                        self.assertEqual(output_entries[0]["attention"]["fetched_at"], FETCHED_AT)
                    else:
                        self.assertEqual(output_entries, entries)
                    if wrapped:
                        self.assertEqual(output["title"], "Catalog")
                        self.assertIn("updated", output)

    def test_derived_rate_requires_complete_engagement_counts(self):
        keys = ["like_count", "repost_count", "reply_count", "quote_count", "bookmark_count"]
        zeros = dict.fromkeys(keys, 0)
        full = {"impression_count": 1000, **zeros, "like_count": 2}
        # (reported metrics, expected rate); null and absent counts both mean unknown.
        cases = [({"impression_count": 1000}, None),
                 ({"impression_count": 1000, **zeros}, 0.0),
                 (full, 2.0), ({**full, "impression_count": 0}, None)]
        for key in keys:
            cases.append(({k: v for k, v in full.items() if k != key}, None))
            cases.append(({**full, key: None}, None))

        with tempfile.TemporaryDirectory() as directory:
            metrics = Path(directory) / "metrics.json"
            target = Path(directory) / "entries.json"
            by_id = {str(i): counts for i, (counts, _) in enumerate(cases, 1)}
            metrics.write_text(json.dumps({"fetched_at": FETCHED_AT, "by_status_id": by_id}))
            target.write_text(json.dumps([
                {"source_url": f"https://x.com/demo/status/{i}"} for i in by_id
            ]))
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--metrics", str(metrics), "--targets", str(target)],
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            entries = json.loads(target.read_text())
            self.assertEqual(len(entries), len(cases))
            for (counts, expected), entry in zip(cases, entries):
                with self.subTest(counts=counts):
                    attention = entry["attention"]
                    self.assertEqual(attention["metrics"], fetch_attention.map_metrics(counts))
                    if expected is None:
                        self.assertNotIn("derived", attention)
                    else:
                        self.assertEqual(attention["derived"], {"engage_per_1k_impr": expected})

    def test_invalid_later_target_preserves_all_catalogs(self):
        good = '[{"source_url":"https://x.com/demo/status/123"}]\n'
        invalid_metric = '[{"source_url":"https://x.com/demo/status/456"}]\n'
        for bad in ["not json", '{"unsupported": []}', invalid_metric]:
            for position in [1, 2]:
                with self.subTest(bad=bad, position=position), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    metrics = root / "metrics.json"
                    metrics.write_text(json.dumps({"fetched_at": FETCHED_AT, "by_status_id": {
                        "123": {"like_count": 3}, "456": {"like_count": "invalid"},
                    }}))
                    targets = [root / f"catalog-{i}.json" for i in range(3)]
                    originals = [bad if i == position else good for i in range(3)]
                    for target, original in zip(targets, originals):
                        target.write_text(original)
                    proc = subprocess.run(
                        [sys.executable, str(SCRIPT), "--metrics", str(metrics),
                         "--targets", *map(str, targets)], capture_output=True, text=True,
                    )
                    self.assertNotEqual(proc.returncode, 0)
                    self.assertEqual([p.read_text() for p in targets], originals)
                    self.assertEqual(proc.stdout, "")

    def test_valid_refresh_keeps_mirror_and_skip_order(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            metrics, first, last = (root / f"{name}.json" for name in ("metrics", "first", "last"))
            missing = f"{first}.absent"
            metrics.write_text(json.dumps({"fetched_at": FETCHED_AT, "by_status_id": {
                "123": {"like_count": 0},
            }}))
            records = [{"source_url": "https://x.com/demo/status/123"}]
            first.write_text(json.dumps(records))
            last.write_text(json.dumps({"entries": records, "title": "mirror"}))
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), "--metrics", str(metrics), "--targets",
                 str(first), missing, str(last)], capture_output=True, text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stdout.splitlines(), [
                f"{first}: attached attention on 1/1 entries", f"skip missing {missing}",
                f"{last}: attached attention on 1/1 entries",
            ])
            listed, wrapped = json.loads(first.read_text()), json.loads(last.read_text())
            self.assertEqual(listed[0]["attention"]["metrics"], {"likes": 0})
            self.assertEqual(wrapped["entries"], listed)
            self.assertEqual(wrapped["title"], "mirror")

    def test_invalid_input_fails_without_writing_target(self):
        for metrics_text, target_text in [
            ("not json", '[{"source_url": "https://x.com/demo/status/123"}]'),
            ('{"by_status_id": {"123": {"like_count": "invalid"}}}',
             '[{"source_url": "https://x.com/demo/status/123"}]'),
            ('{"by_status_id": {}}', '{"unsupported": []}'),
        ]:
            with self.subTest(metrics=metrics_text, target=target_text), tempfile.TemporaryDirectory() as directory:
                target = Path(directory) / "entries.json"
                metrics = Path(directory) / "metrics.json"
                target.write_text(target_text)
                metrics.write_text(metrics_text)
                result = subprocess.run(
                    [sys.executable, str(SCRIPT), "--metrics", str(metrics), "--targets", str(target)],
                    capture_output=True, text=True,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertTrue(result.stderr)
                self.assertEqual(target.read_text(), target_text)
                self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()

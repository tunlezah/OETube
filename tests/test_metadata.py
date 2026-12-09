"""Front matter, field interpretation, layering and the category list."""

import json
import random
import re
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "builder"))

from oetube import categories, frontmatter, meta  # noqa: E402

FIXTURES = ROOT / "tests" / "fixtures" / "frontmatter"


class FrontMatterFixtures(unittest.TestCase):
    """The same fixtures are run against the browser parser in tests/js."""

    def test_documents(self):
        cases = sorted(FIXTURES.glob("*.md"))
        self.assertGreaterEqual(len(cases), 7)
        for case in cases:
            expected = json.loads(case.with_suffix(".json").read_text("utf-8"))
            parsed_meta, body, warnings = frontmatter.parse(case.read_bytes().decode("utf-8"))
            with self.subTest(case=case.name):
                self.assertEqual(parsed_meta, expected["meta"])
                self.assertEqual(body, expected["body"])
                self.assertEqual(len(warnings), expected["warnings"], warnings)

    def test_lists(self):
        for case in json.loads((FIXTURES / "lists.json").read_text("utf-8")):
            with self.subTest(value=case["in"]):
                self.assertEqual(frontmatter.split_list(case["in"]), case["out"])


class HostileText(unittest.TestCase):
    """Details files come from anyone who can upload: parsing them must take linear time."""

    def test_long_lines_parse_quickly(self):
        start = time.monotonic()
        meta_, _, warnings = frontmatter.parse("---\na" + " " * 1000000 + "x\n---\nbody")
        self.assertEqual(meta_, {})
        self.assertEqual(len(warnings), 1)
        self.assertIsNone(meta.parse_duration("1h" + " " * 1000000 + "x"))
        self.assertEqual(meta.parse_duration("1h   2m \t 3s"), 3723)
        self.assertLess(time.monotonic() - start, 2.0)

    def test_lists_and_numbers_cost_linear_time_and_never_raise(self):
        start = time.monotonic()
        self.assertEqual(len(frontmatter.split_list("a" + "'" * 1000000)), 1)
        self.assertEqual(len(frontmatter.split_list("'a'," + "'" * 1000000)), 2)
        self.assertLess(time.monotonic() - start, 2.0)
        self.assertEqual(frontmatter.split_list("  'a, b', \"c\" , d"), ["a, b", "c", "d"])
        self.assertEqual(frontmatter.split_list("x\u2003'a, b'"), ["x\u2003'a", "b'"])
        for value in ("9" * 400, "9" * 400 + "s", "1:" + "9" * 5000, "9" * 5000 + "h", "1." + "9" * 5000):
            self.assertIsNone(meta.parse_duration(value), value[:10])
        self.assertEqual(meta.parse_duration("99999"), 99999)
        self.assertEqual(meta.parse_duration("100:00:00"), 360000)

    def test_key_split_reads_lines_as_the_old_pattern_did(self):
        old = re.compile(r"^([A-Za-z][A-Za-z0-9 _-]*?)\s*:(.*)$")
        rng = random.Random(7)
        alphabet = "aZ09 _-:\t\u00a0x#\u3000"
        for _ in range(20000):
            line = "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 10)))
            match = old.match(line)
            self.assertEqual(frontmatter.split_key(line), (match.group(1), match.group(2)) if match else None, repr(line))


class Interpretation(unittest.TestCase):
    def test_dates_keep_their_precision(self):
        self.assertEqual(meta.normalise_date("2026"), "2026")
        self.assertEqual(meta.normalise_date("2026-6"), "2026-06")
        self.assertEqual(meta.normalise_date("2026/11/30"), "2026-11-30")
        self.assertEqual(meta.normalise_date("2026-11-30T10:00:00+10:00"), "2026-11-30")
        for bad in ("30/11/2026", "2026-13", "2026-02-30", "soon", "1492"):
            self.assertIsNone(meta.normalise_date(bad), bad)

    def test_durations(self):
        self.assertEqual(meta.parse_duration("90"), 90)
        self.assertEqual(meta.parse_duration("1:30"), 90)
        self.assertEqual(meta.parse_duration("1:02:03"), 3723)
        self.assertEqual(meta.parse_duration("1h2m3s"), 3723)
        self.assertEqual(meta.parse_duration("45s"), 45)
        self.assertIsNone(meta.parse_duration("a while"))

    def test_filename_defaults(self):
        self.assertEqual(
            meta.defaults_from_filename("talks/2026-11-14_lightning-demos-november.webm"),
            {"title": "Lightning demos november", "date": "2026-11-14"},
        )
        self.assertEqual(meta.defaults_from_filename("RAG_Deep-Dive.mp4"), {"title": "RAG Deep Dive"})
        # Not a real date, so it stays in the title.
        self.assertEqual(meta.defaults_from_filename("2026-13-45 odd.mp4")["title"], "2026 13 45 odd")

    def test_interpret_aliases_lists_and_body(self):
        raw = {
            "title": '"RAG: what worked"',
            "category": "Agents, RAG & Retrieval",
            "tag": ["#Agents", "agents", "Tool Use"],
            "model": '"Model, with comma", Other',
            "date": "2026-11",
            "duration": "2:05",
            "hidden": "no",
            "mystery": "x",
        }
        fields, warnings = meta.interpret(raw, "Body text")
        self.assertEqual(fields["title"], "RAG: what worked")
        self.assertEqual(fields["categories"], ["Agents", "RAG & Retrieval"])
        self.assertEqual(fields["tags"], ["agents", "tool use"])
        self.assertEqual(fields["models"], ["Model, with comma", "Other"])
        self.assertEqual(fields["date"], "2026-11")
        self.assertEqual(fields["duration"], 125)
        self.assertIs(fields["hidden"], False)
        self.assertEqual(fields["description"], "Body text")
        self.assertEqual(len(warnings), 1)
        self.assertIn("mystery", warnings[0])

    def test_bad_values_warn_and_are_dropped(self):
        fields, warnings = meta.interpret({"date": "next week", "duration": "long"})
        self.assertEqual(fields, {})
        self.assertEqual(len(warnings), 2)

    def test_layers_later_wins_and_lists_replace(self):
        merged = meta.merge_layers(
            {"title": "From file name", "date": "2026-01-01", "tags": ["a"]},
            {"title": "From sidecar", "tags": ["b", "c"]},
            None,
            {"title": "", "models": ["M"], "tags": []},
        )
        self.assertEqual(merged, {"title": "From sidecar", "date": "2026-01-01", "tags": ["b", "c"], "models": ["M"]})


class Categories(unittest.TestCase):
    def test_parse_and_resolve(self):
        text = "# Heading\n\nNotes are ignored.\n\n- Agents — Tool-using systems\n* **RAG & Retrieval** - Search\n- Fine-tuning & Training: Adapting models\n- Agents — duplicate\n- Plain\n"
        parsed = categories.parse_categories(text)
        self.assertEqual([c["id"] for c in parsed], ["agents", "rag-and-retrieval", "fine-tuning-and-training", "plain"])
        self.assertEqual(parsed[1]["name"], "RAG & Retrieval")
        self.assertEqual(parsed[2]["description"], "Adapting models")
        index = categories.CategoryIndex(parsed)
        self.assertEqual(index.resolve("agents"), "agents")
        self.assertEqual(index.resolve(" rag & retrieval "), "rag-and-retrieval")
        self.assertEqual(index.resolve("RAG and Retrieval"), "rag-and-retrieval")
        self.assertIsNone(index.resolve("Blockchain"))

    def test_shipped_example_list(self):
        parsed = categories.parse_categories((ROOT / "content" / "categories.example.md").read_text("utf-8"))
        self.assertGreaterEqual(len(parsed), 10)
        self.assertIn("agents", [c["id"] for c in parsed])

    def test_own_list_wins_over_example(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            content = Path(tmp)
            (content / "categories.example.md").write_text("- Example\n", "utf-8")
            self.assertEqual(categories.find_categories_file(content, ROOT / "content").name, "categories.example.md")
            (content / "categories.md").write_text("- Mine\n", "utf-8")
            self.assertEqual(categories.find_categories_file(content, ROOT / "content").name, "categories.md")


if __name__ == "__main__":
    unittest.main()

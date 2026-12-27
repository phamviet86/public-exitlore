import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))

from exitlore import classify  # noqa: E402


def read(name):
    return json.loads((ROOT / "vectors" / name).read_text(encoding="utf-8"))


class PythonPort(unittest.TestCase):
    def test_vectors(self):
        for vector in read("vectors.json")["vectors"]:
            result = classify(vector["command"], vector["exit"], **vector["options"])
            seen = {key: result[key] for key in ("program", "class", "reason")}
            self.assertEqual(seen, vector["expect"], vector)

    def test_never_harmless(self):
        for case in read("never-harmless.json")["cases"]:
            for code in case["exits"]:
                self.assertNotEqual(classify(case["command"], code)["class"], "answer", case)

    def test_bad_input(self):
        for command, code in [(None, 1), (5, 1), ("grep x f", None), ("grep x f", True), ("grep x f", "1"), ("grep x f", -9)]:
            self.assertEqual(classify(command, code)["reason"], "invalid-input")
        for text in ("(", "$(", '"', "{ ", "`"):
            result = classify(text * 5001, 1)
            self.assertEqual((result["class"], result["reason"]), ("unknown", "parse-error"))

    def test_command_line(self):
        run = subprocess.run(
            [sys.executable, "-m", "exitlore", "explain", "--exit", "1", "--json", "--", "git diff --quiet"],
            cwd=ROOT / "python", capture_output=True, text=True,
        )
        self.assertEqual(json.loads(run.stdout)["class"], "answer", run.stderr)


if __name__ == "__main__":
    unittest.main()

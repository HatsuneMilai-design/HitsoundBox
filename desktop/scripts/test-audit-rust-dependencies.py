import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location("audit", Path(__file__).with_name("audit-rust-dependencies.py"))
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class RustSecPolicyTest(unittest.TestCase):
    def setUp(self):
        self.packages = {("example", "1.0.0"), ("chrono", "0.4.45")}
        self.report = {"database": {"advisory-count": 1, "last-commit": "test"},
                       "vulnerabilities": {"count": 0, "list": []}, "warnings": {}}

    def add(self, kind, package="example", version="1.0.0", identifier="TEST", **affected):
        finding = {"package": {"name": package, "version": version},
                   "advisory": {"id": identifier}, "affected": affected}
        if kind == "vulnerability":
            self.report["vulnerabilities"]["count"] += 1
            self.report["vulnerabilities"]["list"].append(finding)
        else:
            self.report["warnings"].setdefault(kind, []).append(finding)

    def test_filters_architecture_os_and_dependency_membership(self):
        self.add("vulnerability", os=["linux"])
        self.add("vulnerability", arch=["aarch64"])
        self.add("unsound", package="gtk")
        self.add("vulnerability", os=["windows"], arch=["x86_64"])
        self.add("vulnerability")
        self.assertEqual(audit.review(self.report, self.packages), 2)

    def test_maintenance_and_yank_notices_on_target_block(self):
        for kind in ("unmaintained", "vulnerability"):
            self.add(kind, "chrono", "0.4.45", "RUSTSEC-2026-0543")
        self.add("unmaintained", "chrono", "0.4.45", "NEW")
        self.add("yanked")
        self.assertEqual(audit.review(self.report, self.packages), 4)

    def test_rejects_empty_database_and_incomplete_reports(self):
        self.report["database"]["advisory-count"] = 0
        with self.assertRaises(ValueError):
            audit.review(self.report, self.packages)
        self.report["database"]["advisory-count"] = 1
        self.report["vulnerabilities"]["count"] = 1
        with self.assertRaises(ValueError):
            audit.review(self.report, self.packages)


if __name__ == "__main__":
    unittest.main()

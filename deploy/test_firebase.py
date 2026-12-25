import io
import json
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile

d = Path(__file__).parent
app = runpy.run_path(str(d / "firebase.py"))["main"].__globals__
setup = runpy.run_path(str(d / "connect.py"))["connect"].__globals__


class Release(unittest.TestCase):
    def test_scope(self):
        with TemporaryDirectory() as tmp:
            p = Path(tmp) / "plan"
            with patch.dict(app, PLAN=p):
                for names in [["unknown"], ["*"], ["bookSearch"] * 2, "bookSearch"]:
                    p.write_text(json.dumps(dict(release="x", functions=names)))
                    self.assertRaises(RuntimeError, app["plan"])
                p.write_text(json.dumps(dict(release="x", functions=["bookSearch"])))
                with patch.dict(os.environ, GITHUB_REF="refs/heads/topic"):
                    self.assertRaises(RuntimeError, app["main"], "release")

    def test_archive(self):
        with zipfile.ZipFile(io.BytesIO(app["package"]())) as z:
            self.assertIn("index.js", z.namelist())
            self.assertIn("package-lock.json", z.namelist())
            self.assertTrue(all("/" not in n and not n.startswith(".") for n in z.namelist()))

    def test_source_only(self):
        def req(method, url, data=None, **kw):
            if method == "POST":
                return {"uploadUrl": "https://example.org", "storageSource": {"bucket": "mock"}}
            if method == "PUT":
                self.assertEqual(kw, {"signed": True})
                return {}
            self.assertEqual(method, "PATCH")
            self.assertTrue(url.endswith("/bookSearch?updateMask=buildConfig.source"))
            self.assertEqual(set(data), {"name", "buildConfig"})
            self.assertEqual(set(data["buildConfig"]), {"source"})
            return {"name": app["PARENT"] + "/operations/test", "done": True}
        with patch.dict(app, request=req, read_function=lambda n: None):
            app["update"]("bookSearch", b"mock")

    def test_no_deploy_on_check(self):
        with TemporaryDirectory() as tmp, patch.dict(os.environ, GITHUB_REF="refs/heads/main",
                GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_REPOSITORY_ID="1310441528",
                GITHUB_STEP_SUMMARY=str(Path(tmp) / "output")):
            with patch.dict(app, preflight=lambda names: self.assertEqual(names, app["PROBE"]),
                            update=lambda *args: self.fail("Unexpected write")):
                app["main"]("check")

    def test_setup(self):
        calls = []
        def fake(*args, **kw):
            calls.append(args)
            if args[:2] == ("projects", "describe"):
                return {"projectNumber": app["NUMBER"]}
            if args[:2] == ("functions", "list"):
                return [dict(name=n, environment="GEN_2", buildConfig={}, serviceConfig={
                    "serviceAccountEmail": app["NUMBER"]+"-compute@developer.gserviceaccount.com"})
                        for n in app["PROBE"]]
            if "describe" in args:
                if kw.get("optional"):
                    return None
                return dict(state="ACTIVE", includedPermissions=app["PERMS"],
                            attributeCondition=setup["CONDITION"], oidc={"issuerUri":setup["ISSUER"]},
                            attributeMapping={"google.subject":"assertion.repository_id"})
        with patch.dict(setup, call=fake):
            setup["connect"]()
        self.assertTrue(any("create-oidc" in c for c in calls))
        self.assertFalse(any("keys" in c or "deploy" in c for c in calls))
        self.assertTrue(all("roles/editor" not in " ".join(c) for c in calls))


if __name__ == "__main__":
    unittest.main()

"""Install the working copy and check skill discovery without a model call."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from threading import Timer
import unittest


ROOT = Path(__file__).resolve().parents[1]


class CodexTest(unittest.TestCase):
    def test_installed_skills(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            home = work / "home"
            home.mkdir()
            env = dict(os.environ, CODEX_HOME=str(home))
            # Codex caches the whole plugin. Keep the checkout's vault and
            # local files out of the copy, and test from a separate project.
            source = work / "plugin"
            for folder in (".claude-plugin", "skills", "templates", "hooks"):
                shutil.copytree(ROOT / folder, source / folder)
            project = work / "project"
            project.mkdir()

            for args in (["marketplace", "add", str(source)],
                         ["add", "sdlight@sdlight-marketplace"]):
                subprocess.run(["codex", "plugin", *args], cwd=project,
                               env=env, check=True, timeout=30)

            listing, = self.list_skills(project, env)
            self.assertEqual(listing["errors"], [])
            expected = {"sdlight:" + path.parent.name
                        for path in (ROOT / "skills").glob("*/SKILL.md")}
            self.assertTrue(expected)
            self.assertEqual(expected, {
                skill["name"] for skill in listing["skills"]
                if skill["enabled"] and skill["name"].startswith("sdlight:")
            })

    def list_skills(self, project, env):
        with subprocess.Popen(
            ["codex", "app-server"], cwd=project, env=env, text=True,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        ) as server:
            def send(message):
                print(json.dumps(message), file=server.stdin, flush=True)

            def request(number, method, params):
                send({"id": number, "method": method, "params": params})
                for line in server.stdout:
                    reply = json.loads(line)
                    if reply.get("id") == number:
                        self.assertNotIn("error", reply)
                        return reply["result"]
                self.fail(f"No response to {method}")

            timeout = Timer(30, server.kill)
            timeout.start()
            try:
                request(1, "initialize", {
                    "clientInfo": {"name": "sdlight-test", "version": "1"}
                })
                send({"method": "initialized", "params": {}})
                return request(2, "skills/list", {"cwds": [str(project)]})["data"]
            finally:
                timeout.cancel()
                server.kill()


if __name__ == "__main__":
    unittest.main()

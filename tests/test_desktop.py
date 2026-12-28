"""Talks to the desktop extension the way the Claude app does. Needs node. python3 tests/test_desktop.py"""
import json, os, shutil, subprocess, sys, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_wa_inbox import Inbox

INDEX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "desktop", "index.js")


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class Desktop(Inbox):
    def ask(self, *requests):
        lines = [json.dumps(dict(jsonrpc="2.0", id=i, method=m, params=p)) for i, (m, p) in enumerate(requests)]
        lines.insert(0, json.dumps(dict(jsonrpc="2.0", method="notifications/initialized")))
        r = subprocess.run(["node", INDEX], input="\n".join(lines) + "\n", env=self.env(), capture_output=True, text=True, timeout=30)
        self.assertEqual(r.stderr, "")
        return [m for m in sorted(map(json.loads, r.stdout.splitlines()), key=lambda m: m["id"])]

    def tool(self, tool, **arguments):
        r = self.ask(("tools/call", dict(name=tool, arguments=arguments)))[0]["result"]
        return r["isError"], r["content"][0]["text"]

    def test_introduces_itself(self):
        hello, tools, nope = self.ask(("initialize", dict(protocolVersion="2025-06-18")), ("tools/list", {}), ("resources/list", {}))
        self.assertEqual((hello["result"]["serverInfo"]["name"], hello["result"]["protocolVersion"]), ("wa-inbox", "2025-06-18"))
        reads = {t["name"] for t in tools["result"]["tools"] if t["annotations"]["readOnlyHint"]}
        self.assertEqual(reads, {"who_is_waiting", "list_chats", "read_chat", "search_messages", "list_scheduled"})
        self.assertIn("error", nope)

    def test_reads(self):
        self.say(1, "¿puedes venir? 😊")
        for name, arguments in (("who_is_waiting", {}), ("read_chat", dict(chat="Ann", last=5)), ("search_messages", dict(words="venir"))):
            self.assertEqual((False, True), (self.tool(name, **arguments)[0], "¿puedes venir? 😊" in self.tool(name, **arguments)[1]), name)
        self.assertIn("Ann", self.tool("list_chats", name="an")[1])

    def test_problems_come_back_as_errors(self):
        self.assertEqual(self.tool("read_chat", chat="zoe")[0], True)
        self.assertEqual(self.tool("read_chat"), (True, "Missing: chat"))
        self.assertEqual(self.tool("read_chat", chat="Ann", extra=1)[0], True)

    def test_a_name_is_never_taken_as_an_option(self):
        failed, text = self.tool("read_chat", chat="--mine")
        self.assertTrue(failed)
        self.assertIn("No chat matches '--mine'", text)


del Inbox

if __name__ == "__main__":
    unittest.main()

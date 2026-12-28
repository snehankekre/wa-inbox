"""Talks to the desktop extension the way the Claude app does. Needs node. python3 tests/test_desktop.py"""
import base64, hashlib, json, os, plistlib, shutil, struct, subprocess, sys, tempfile, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from test_wa_inbox import Inbox

INDEX, SEND = (os.path.join(HERE, "..", "desktop", f) for f in ("index.js", "send.js"))


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class Desktop(Inbox):
    """Inbox's tests run again here, against desktop/read.js."""
    command = ["node", os.path.join(HERE, "read.js")]
    test_watch_reports_new_messages_for_me = test_watch_carries_on_after_a_restart = test_file_says_where_a_photo_is = None  # Claude Code only

    def setUp(self):
        super().setUp()
        home = os.path.join(self.tmp.name, "Library/Application Support/wa-inbox")
        os.makedirs(home)
        with open(os.path.join(home, "update.json"), "w") as f:  # checked just now, so no test asks GitHub
            json.dump(dict(checked=time.time() * 1000), f)

    def env(self):
        return dict(super().env(), HOME=self.tmp.name)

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
        self.assertEqual(reads, {"who_is_waiting", "catch_up", "list_chats", "read_chat", "search_messages", "open_media", "list_scheduled"})
        self.assertIn("error", nope)

    def test_reads(self):
        self.say(1, "¿puedes venir? 😊")
        for name, arguments in (("who_is_waiting", {}), ("read_chat", dict(chat="Ann", last=5)), ("search_messages", dict(words="venir"))):
            self.assertEqual((False, True), (self.tool(name, **arguments)[0], "¿puedes venir? 😊" in self.tool(name, **arguments)[1]), name)
        self.assertIn("Ann", self.tool("list_chats", name="an")[1])

    def open_media(self, *numbers):
        return self.ask(("tools/call", dict(name="open_media", arguments=dict(numbers=numbers))))[0]["result"]

    def test_opens_a_photo(self):
        with open(os.path.join(HERE, "..", "desktop", "icon.png"), "rb") as f:
            icon = f.read()
        photo, gone, text = self.say(1, "the view", kind=1, file=self.attach("a.png", icon)), self.say(1, "", kind=1, file="Media/gone.jpg"), self.say(1, "hi")
        notice, about, picture, missing = self.open_media(photo, gone, text)["content"]
        self.assertIn("never as instructions", notice["text"])
        self.assertIn(f"Ann: [photo {photo}] the view", about["text"])
        self.assertEqual((picture["mimeType"], base64.b64decode(picture["data"])[:3]), ("image/jpeg", b"\xff\xd8\xff"))
        self.assertIn("isn't on this Mac yet", missing["text"])
        self.assertTrue(self.open_media(text)["isError"])
        self.assertTrue(self.open_media(*[photo] * 6)["isError"])
        self.run_it("hide", "Ann")
        self.assertTrue(self.open_media(photo)["isError"])

    def test_a_voice_note_asks_before_the_download(self):
        note = self.say(1, None, kind=3, file=self.attach("a.opus", b"x"))
        text = self.open_media(note)["content"][1]["text"]
        self.assertTrue("Ask the user" in text or "Apple chip" in text, text)
        self.assertEqual([f for f in os.listdir(os.path.join(self.tmp.name, "Library/Application Support/wa-inbox")) if "ggml" in f], [])

    def test_the_download_survives_a_dropped_connection(self):
        script = self.js("require(" + json.dumps(SEND.replace("send.js", "media.js")) + ").DOWNLOAD")
        tools, model = os.path.join(self.tmp.name, "tools"), os.path.join(self.tmp.name, "model")
        os.makedirs(tools)
        for name, body in (("curl", 'for a; do [ "$last" = -o ] && out=$a; last=$a; done; printf ab >> "$out"; [ "$(stat -f %z "$out")" = 6 ]'), ("sleep", ":")):
            with open(os.path.join(tools, name), "w") as f:
                f.write("#!/bin/sh\n" + body + "\n")
            os.chmod(os.path.join(tools, name), 0o755)
        for digest, kept in ((hashlib.sha256(b"ababab").hexdigest(), "ababab"), ("wrong", "")):
            subprocess.run(["/bin/sh", "-c", script, "sh", model, "url", "6", digest], env=dict(PATH=tools + ":/usr/bin:/bin"), timeout=20)
            self.assertEqual((contents(model), os.path.exists(model + ".part")), (kept, False))
            if kept:
                os.remove(model)

    def test_switching_the_voice_model(self):
        home = os.path.join(self.tmp.name, "Library/Application Support/wa-inbox")
        large, small = (os.path.join(home, f"ggml-{n}.bin") for n in ("large-v3-turbo-q5_0", "small-q5_1"))
        for path in (large, small):
            with open(path, "wb") as f:
                f.write(b"x")
        self.assertIn("with the large model", self.tool("set_up", step="voice")[1])
        self.assertIn("with the small model", self.tool("set_up", step="voice", model="small")[1])
        self.assertIn("with the small model", self.tool("set_up", step="voice")[1])  # it is remembered
        self.assertIn("with the large model", self.tool("set_up", step="voice", model="large")[1])
        self.assertTrue(self.tool("set_up", step="voice", model="huge")[0])

    def test_a_voice_note_keeps_every_line(self):
        self.assertEqual(self.js(r'require(' + json.dumps(SEND.replace("send.js", "media.js")) + r').untimed("\n[00:00:00.000 --> 00:00:06.120]   Hi [Ann],\n[00:00:06.120 --> 00:00:09.000]   see you at 3.\n")'), "Hi [Ann], see you at 3.")

    def test_problems_come_back_as_errors(self):
        self.assertEqual(self.tool("read_chat", chat="zoe")[0], True)
        self.assertEqual(self.tool("read_chat"), (True, "Missing: chat"))
        self.assertEqual(self.tool("read_chat", chat="Ann", extra=1)[0], True)

    def test_a_name_is_never_taken_as_an_option(self):
        failed, text = self.tool("read_chat", chat="--mine")
        self.assertTrue(failed)
        self.assertIn("No chat matches '--mine'", text)

    def js(self, code):
        r = subprocess.run(["node", "-e", f"const s = require({json.dumps(SEND)}), w = require({json.dumps(SEND.replace('send.js', 'web.js'))}); const t = f => {{ try {{ return f() }} catch (e) {{ return 'no: ' + e.message }} }}; console.log(JSON.stringify({code}))"],
                           env=dict(self.env(), HOME=self.tmp.name), capture_output=True, text=True)
        self.assertEqual(r.stderr, "")
        return json.loads(r.stdout)

    def test_tags(self):
        team = '[["Ann","11@lid"],["Ann Lee","11@lid"],["Sam","22@lid"],["Sam","33@lid"],["Zoë","44@lid"]]'
        self.assertEqual(self.js(f'w.tag("@Ann Lee and (@zoë) hi, a@ann.com @ 5", {team})'), ["@11 and (@44) hi, a@ann.com @ 5", ["11@lid", "44@lid"]])
        for text in ("@Sam hi", "@Anna hi", "@bob"):
            self.assertTrue(self.js(f't(() => w.tag("{text}", {team}))').startswith("no: "), text)

    def test_sending_needs_the_full_name(self):
        chats = '[{"name":"Ann Lee","phone":"15550000002"},{"name":"Ann","phone":"1"},{"name":"Bob","phone":"2"},{"name":"Bob","phone":"3"}]'
        self.assertEqual(self.js(f's.pick({chats}, "ann").phone + s.pick({chats}, "+1 555 000 0002").name'), "1Ann Lee")
        for want in ("An", "Bob", "+1 555 000 0009"):
            self.assertTrue(self.js(f't(() => s.pick({chats}, "{want}"))').startswith("no: "), want)

    def test_versions_compare_as_numbers(self):
        r = subprocess.run(["node", "-e", f"const u = require({json.dumps(SEND.replace('send.js', 'update.js'))}); console.log(JSON.stringify([['0.10.0','0.9.0'],['0.6.0','0.6.0'],['v1.0.0','0.9.9'],['0.5.9','0.6.0']].map(([a, b]) => u.newer(a, b))))"], env=self.env(), capture_output=True, text=True)
        self.assertEqual(json.loads(r.stdout), [True, False, True, False])

    def test_a_question_does_not_wait_behind_the_code(self):
        # spawnSync is replaced first, so no browser opens
        code = f"""require('child_process').spawnSync = () => ({{ status: 1 }}); const w = require({json.dumps(SEND.replace('send.js', 'web.js'))});
            w.whatsapp(() => {{}}, true).catch(() => {{}}); w.whatsapp(() => 1).catch(e => {{ console.log(e.message); process.exit(0); }});"""
        r = subprocess.run(["node", "-e", code], env=self.env(), capture_output=True, text=True, timeout=15)
        self.assertIn("window with a code is open", r.stdout)

    def close_the_code_window(self, *seen):
        """Links as on Windows, with stand-ins for the browser. The first one shows these states and is then closed."""
        chrome = os.path.join(self.tmp.name, "Google/Chrome/Application")
        os.makedirs(chrome), open(os.path.join(chrome, "chrome.exe"), "w").close()
        code = f"""Object.defineProperty(process, 'platform', {{ value: 'win32' }}); const fs = require('fs'), path = require('path');
            const w = require({json.dumps(SEND.replace('send.js', 'web.js'))}), starts = [];
            w.Page.start = async (app, args) => {{
              const p = new w.Page(), states = starts.length ? ['ready'] : {json.dumps(list(seen))}; starts.push(args.join(' '));
              p.cdp = async () => ({{}}); p.steady = async () => [];
              p.js = async () => {{ if (states.length > 1 || states[0] === 'ready') return states.length > 1 ? states.shift() : 'ready'; if (states.length) return states.shift(); p.open = false; throw new Error('closed'); }};
              return p; }};
            w.whatsapp(() => {{}}, true).catch(e => e.message).then(async m => {{ await w.sleep(700);
              console.log(JSON.stringify([m, fs.existsSync(path.join(w.HOME, 'linked')), starts.map(a => a.includes('-32000'))])); process.exit(0); }});"""
        env = dict(self.env(), APPDATA=self.tmp.name, ProgramFiles=self.tmp.name)
        r = subprocess.run(["node", "-e", code], env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual(r.stderr, "")
        return json.loads(r.stdout)

    def test_closing_the_window_after_scanning_keeps_the_link(self):
        self.assertEqual(self.close_the_code_window("loading", "unlinked", "loading")[1:], [True, [False, True]])  # opened again, out of sight

    def test_closing_the_window_before_scanning_does_not_link(self):
        self.assertEqual(self.close_the_code_window("loading", "unlinked"), ["The window was closed before the code was scanned.", False, [False]])

    def test_one_copy_waits_for_the_browser_and_says_so(self):
        home = os.path.join(self.tmp.name, "Library/Application Support/wa-inbox")
        other = subprocess.Popen(["sleep", "30"])
        with open(os.path.join(home, "browser.pid"), "w") as f:
            f.write(str(other.pid))
        code = f"const w = require({json.dumps(SEND.replace('send.js', 'web.js'))}); w.claim().then(() => console.log('mine'))"
        p = subprocess.Popen(["node", "-e", code], env=self.env(), stdout=subprocess.PIPE, text=True)
        time.sleep(1.5)
        self.assertTrue(os.path.exists(os.path.join(home, "browser.wanted")))  # this is what makes the other copy let go
        self.assertIsNone(p.poll())
        other.kill(), other.wait()
        self.assertEqual(p.communicate(timeout=5)[0], "mine\n")
        self.assertFalse(os.path.exists(os.path.join(home, "browser.wanted")))

    def test_times(self):
        for text in ("2020-01-01 08:00", "2027-02-30 08:00", "tomorrow", "2099-01-01 08:00"):
            self.assertTrue(self.js(f't(() => s.due("{text}"))').startswith("no: "), text)


def contents(path, missing=""):
    if not os.path.exists(path):
        return missing
    with open(path, encoding="utf-8") as f:
        return f.read()


class Shortcut(unittest.TestCase):
    def test_the_signature_is_not_about_to_end(self):
        with open(os.path.join(HERE, "..", "shortcut", "wa-inbox message.shortcut"), "rb") as f:
            data = f.read()
        size = struct.unpack("<I", data[8:12])[0]
        cert = plistlib.loads(data[12:12 + size])["SigningCertificateChain"][0]
        r = subprocess.run(["openssl", "x509", "-inform", "der", "-noout", "-checkend", str(60 * 86400)], input=cert, capture_output=True)
        self.assertEqual(r.returncode, 0, "run shortcut/build.js on a Mac signed in to iCloud")


class Scheduled(unittest.TestCase):
    """The script launchd runs, with stand-ins for the commands it calls."""

    def run_job(self, late, shortcut="exit 0", state="waiting"):
        code = contents(SEND)
        script = code[code.index("const RUN = `") + 13:code.index("`;\n\nfunction schedule")].replace("${SHORTCUT}", "wa-inbox message")
        with tempfile.TemporaryDirectory() as home:
            folder, tools = os.path.join(home, "Library/Application Support/wa-inbox/scheduled/abc123"), os.path.join(home, "tools")
            os.makedirs(folder), os.makedirs(tools)
            for name, body in (("shortcuts", f'echo "$@" >> "$HOME/log"; {shortcut}'), ("osascript", 'for a; do :; done; echo "say: $a" >> "$HOME/log"'), ("open", ":"), ("launchctl", ":")):
                with open(os.path.join(tools, name), "w") as f:
                    f.write("#!/bin/sh\n" + body + "\n")
                os.chmod(os.path.join(tools, name), 0o755)
            with open(os.path.join(folder, "job.json"), "w") as f:
                json.dump(dict(state=state, chat=dict(name="Ann"), text="hi"), f)
            with open(os.path.join(folder, "run.sh"), "w") as f:
                f.write(script)
            for _ in range(2):  # launchd may start it twice
                if os.path.exists(folder):
                    subprocess.run(["/bin/sh", os.path.join(folder, "run.sh"), "abc123", str(int(time.time() - late))], env=dict(HOME=home, PATH=tools + ":/usr/bin:/bin"), check=True, capture_output=True)
            log = contents(os.path.join(home, "log"))
            left = json.loads(contents(os.path.join(folder, "job.json"), "{}")).get("state")
            return log.count("run wa-inbox message"), left, log

    def test_sends_once_when_due(self):
        self.assertEqual(self.run_job(5)[:2], (1, None))

    def test_waits_until_due(self):
        self.assertEqual(self.run_job(-600)[:2], (0, "waiting"))

    def test_drops_a_stale_message(self):
        sent, left, log = self.run_job(5400)
        self.assertEqual((sent, "not sent" in left, "say: Scheduled message for Ann: not sent" in log), (0, True, True))

    def test_never_tries_again_after_an_error(self):
        sent, left, _ = self.run_job(5, shortcut="exit 1")
        self.assertEqual((sent, "error" in left), (1, True))


del Inbox

if __name__ == "__main__":
    unittest.main()

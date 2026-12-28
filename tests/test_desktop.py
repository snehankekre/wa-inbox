"""Talks to the desktop extension the way the Claude app does. Needs node. python3 tests/test_desktop.py"""
import base64, hashlib, io, json, os, plistlib, re, shutil, struct, subprocess, sys, tempfile, time, unittest, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from test_wa_inbox import Inbox

INDEX, SEND = (os.path.join(HERE, "..", "desktop", f) for f in ("index.js", "send.js"))


@unittest.skipUnless(shutil.which("node"), "node isn't installed")
class Desktop(Inbox):
    """Inbox's tests run again here, against desktop/read.js."""
    command = ["node", os.path.join(HERE, "read.js")]
    test_watch_reports_new_messages_for_me = test_watch_carries_on_after_a_restart = test_file_says_where_a_photo_is = test_words_ask_before_the_download = None  # Claude Code only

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
        self.assertEqual(reads, {"who_is_waiting", "catch_up", "list_chats", "read_chat", "search_messages", "open_media", "list_scheduled"})  # nothing that writes is among them
        self.assertIn("error", nope)

    def test_reads(self):
        self.say(1, "¿puedes venir? 😊")
        for name, arguments in (("who_is_waiting", {}), ("read_chat", dict(chat="Ann", last=5)), ("search_messages", dict(words="venir"))):
            self.assertEqual((False, True), (self.tool(name, **arguments)[0], "¿puedes venir? 😊" in self.tool(name, **arguments)[1]), name)
        self.assertIn("Ann", self.tool("list_chats", name="an")[1])

    def open_media(self, *numbers, **more):
        return self.ask(("tools/call", dict(name="open_media", arguments=dict(more, numbers=numbers))))[0]["result"]

    def document(self, name, data, **more):
        n = self.say(1, name, kind=8, file=self.attach(name, data))
        return self.open_media(n, **more)["content"][1:]

    def test_reads_word_and_excel(self):
        word = """<w:document><w:body><w:p><w:r><w:t>Pay &amp; sign</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Unit</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:p><w:del><w:r><w:delText>struck out</w:delText></w:r></w:del></w:p></w:body></w:document>"""
        text = self.document("a.docx", zipped({"word/document.xml": word}))[0]["text"]
        self.assertIn("Pay & sign\nUnit | 12", text)
        self.assertNotIn("struck out", text)
        text = self.document("b.xlsx", zipped({
            "xl/workbook.xml": '<workbook><sheets><sheet name="Due &lt;now&gt;" sheetId="1" r:id="rId1"/><sheet name="Old" state="hidden" sheetId="2" r:id="rId2"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Target="/xl/worksheets/sheet2.xml" Id="rId2"/></Relationships>',
            "xl/sharedStrings.xml": "<sst><si><t>Name</t></si><si><r><t>Ann </t></r><r><t>Lee</t></r></si></sst>",
            "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="[Red]&quot;IDR&quot; #,##0"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>',
            "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"/><row r="4"><c r="A4" s="1"><v>46384</v></c><c r="B4" s="2"><v>0.30000000000000004</v></c></row></sheetData></worksheet>',
            "xl/worksheets/sheet2.xml": "<worksheet><sheetData/></worksheet>"}))[0]["text"]
        self.assertIn('Sheet "Due <now>"\n1: Name |  | Ann Lee\n4: 2026-12-28 | 0.3', text)
        self.assertIn('Sheet "Old", hidden\n(empty)', text)

    def test_reads_a_pdf_and_shows_a_scan(self):
        words = pdf(["BT /F1 12 Tf 20 350 Td (Adults) Tj 60 0 Td (2) Tj 30 0 Td (215 RUS) Tj ET", "BT /F1 12 Tf 20 350 Td (The second page has words on it) Tj ET"], field="Ann Lee")
        text = self.document("a.pdf", words)[0]["text"]
        for part in ("--- page 1\nAdults 2 215 RUS", "client: Ann Lee", "--- page 2\nThe second page"):
            self.assertIn(part, text)
        about, page = self.document("b.pdf", words, pictures=True, page=2)
        self.assertEqual((page["mimeType"], base64.b64decode(page["data"])[:3]), ("image/jpeg", b"\xff\xd8\xff"))
        scan = self.document("c.pdf", pdf(["0.8 0.1 0.1 rg 50 50 200 300 re f"] * 6))
        self.assertEqual([c["type"] for c in scan], ["text"] + ["image"] * 4)
        self.assertIn("Stopped after page 4 of 6. To go on, open it again with page 5", scan[0]["text"])
        self.assertIn("only 2 pages", self.document("d.pdf", words, page=3)[0]["text"])

    def test_a_long_document_says_where_to_go_on(self):
        text = "".join(f"line {i}\n" for i in range(20000))
        first = self.document("a.txt", text.encode())[0]["text"]
        self.assertLess(len(first), 70000)
        page = int(re.search(r"open it again with page (\d+)", first)[1])
        after = int(re.findall(r"line (\d+)", self.document("b.txt", text.encode(), page=page)[0]["text"])[0])
        self.assertEqual(after, int(re.findall(r"line (\d+)", first)[-1]) + 1)  # nothing is lost in between

    def test_a_broken_or_unknown_file_says_so(self):
        for name, data in (("a.pdf", b"nope"), ("a.docx", b"nope"), ("a.xlsx", zipped({"x": "y"})), ("a.zip", b"PK")):
            self.assertIn("Can't open it", self.document(name, data)[0]["text"], name)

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
            w.Page.start = async (app, args, front) => {{
              const p = new w.Page(), states = starts.length ? ['ready'] : {json.dumps(list(seen))}; starts.push(!!front);
              p.cdp = async () => ({{}}); p.steady = async () => [];
              p.js = async () => {{ if (states.length > 1 || states[0] === 'ready') return states.length > 1 ? states.shift() : 'ready'; if (states.length) return states.shift(); p.open = false; throw new Error('closed'); }};
              return p; }};
            w.whatsapp(() => {{}}, true).catch(e => e.message).then(async m => {{ await w.sleep(700);
              console.log(JSON.stringify([m, fs.existsSync(path.join(w.HOME, 'linked')), starts.map(front => !front)])); process.exit(0); }});"""
        env = dict(self.env(), APPDATA=self.tmp.name, ProgramFiles=self.tmp.name)
        r = subprocess.run(["node", "-e", code], env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual(r.stderr, "")
        return json.loads(r.stdout)

    def test_closing_the_window_after_scanning_keeps_the_link(self):
        self.assertEqual(self.close_the_code_window("loading", "unlinked", "loading")[1:], [True, [False, True]])  # opened again, out of sight

    def test_after_linking_the_window_comes_back_out_of_sight(self):
        self.assertEqual(self.close_the_code_window("loading", "unlinked", "loading", "ready", "ready"), [None, True, [False, True]])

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

    def due_jobs(self, sends, late=1, ours=True, chat="1@c.us", tries=0):
        """Runs sendDue over one job, with a stand-in for WhatsApp Web. Gives what was sent, the state left, and the notifications."""
        folder = os.path.join(self.tmp.name, "Library/Application Support/wa-inbox/scheduled/abc123")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "job.json"), "w") as f:
            json.dump(dict(what="message", tries=tries, ours=ours, chat=dict(id=chat, name="Ann"), text="hi", file="/x/plan.pdf", reply=dict(stanza="K"), id="abc123", state="waiting",
                           at=time.strftime("%Y-%m-%d %H:%M", time.localtime(time.time() - late * 60 - 60))), f)
        code = f"""const cp = require('child_process'), said = [], sent = []; cp.spawnSync = (c, a) => {{ if (c.includes('osascript')) said.push(a.at(-1)); return {{ status: 0, stdout: '' }}; }};
            const w = require({json.dumps(SEND.replace('send.js', 'web.js'))}), s = require({json.dumps(SEND)});
            w.whatsapp = work => work({{ js: async () => [{{ id: '1@c.us', name: 'Ann Lee', phone: '1', group: false }}] }});
            w.deliver = async (p, j) => {{ sent.push([j.chat.name, j.text, j.file, j.reply.stanza]); {sends} }};
            s.sendDue().then(() => s.sendDue()).then(() => console.log(JSON.stringify([sent, said])));"""
        r = subprocess.run(["node", "-e", code], env=self.env(), capture_output=True, text=True, timeout=20)
        self.assertEqual(r.stderr, "")
        sent, said = json.loads(r.stdout)
        return sent, json.loads(contents(os.path.join(folder, "job.json"), "{}")).get("state"), said

    def test_a_scheduled_file_or_reply_goes_once_and_says_so(self):
        self.assertEqual(self.due_jobs(""), ([["Ann Lee", "hi", "/x/plan.pdf", "K"]], None, ["Scheduled message for Ann is sent."]))

    def test_a_scheduled_message_that_fails_is_kept_and_not_tried_again(self):
        sent, state, said = self.due_jobs("throw new Error('no tick')")
        self.assertEqual((len(sent), state, said), (1, "no tick", ["Scheduled message for Ann: no tick"]))

    def test_a_scheduled_message_waits_a_minute_if_nothing_was_sent(self):
        problem = f"throw new (require({json.dumps(SEND.replace('send.js', 'read.js'))}).Trouble)('locked')"
        sent, state, said = self.due_jobs(problem)
        self.assertEqual((len(sent), state, said), (1, "waiting", []))
        sent, state, said = self.due_jobs(problem, tries=2)
        self.assertEqual((len(sent), state, said), (1, "locked", ["Scheduled message for Ann: locked"]))

    def test_a_late_message_or_a_chat_that_is_gone_is_not_sent(self):
        self.assertIn("not sent", self.due_jobs("", late=90)[1])
        shutil.rmtree(os.path.join(self.tmp.name, "Library/Application Support/wa-inbox/scheduled"))
        sent, state, _ = self.due_jobs("", chat="9@c.us", tries=2)
        self.assertEqual((sent, "gone" in state), ([], True))

    def test_leaves_alone_what_launchd_sends(self):
        self.assertEqual(self.due_jobs("", ours=False), ([], "waiting", []))

    def test_a_scheduled_file_is_copied(self):
        plan = os.path.join(self.tmp.name, "plan.pdf")
        with open(plan, "w") as f:
            f.write("x")
        self.js(f"s.schedule({{ id: '1@c.us', name: 'Ann' }}, '', new Date(Date.now() + 1e7), {{ file: {json.dumps(plan)} }})")
        os.remove(plan)
        listed = self.tool("list_scheduled")[1]
        self.assertIn("(file plan.pdf)", listed)
        self.assertEqual(self.tool("cancel_scheduled", id=re.search(r"\[(\w{6})\]", listed)[1]), (False, "Cancelled."))

    def test_names_a_message_by_its_number(self):
        photo = self.say(1, "", kind=1, stanza="ABC", file="a.jpg")
        which = f"require({json.dumps(SEND.replace('send.js', 'read.js'))}).which"
        code = f"Promise.all([{which}('[photo {photo}]'), {which}('see photo {photo}')]).then(x => console.log(JSON.stringify(x)))"
        r = subprocess.run(["node", "-e", code], env=self.env(), capture_output=True, text=True)
        self.assertEqual(json.loads(r.stdout), [dict(stanza="ABC"), f"see photo {photo}"])

    def test_reacts_with_one_emoji(self):
        for emoji in ("ok", "👍👍", "5"):
            self.assertEqual(self.tool("react_to_message", chat="Ann", message="hi", emoji=emoji), (True, "Give one emoji."))

    def test_times(self):
        for text in ("2020-01-01 08:00", "2027-02-30 08:00", "tomorrow", "2099-01-01 08:00"):
            self.assertTrue(self.js(f't(() => s.due("{text}"))').startswith("no: "), text)


def contents(path, missing=""):
    if not os.path.exists(path):
        return missing
    with open(path, encoding="utf-8") as f:
        return f.read()


def zipped(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, text in files.items():
            z.writestr(name, text)
    return out.getvalue()


def pdf(pages, field=None):
    """A small PDF with these drawing instructions on its pages, and a filled-in box on the first."""
    objects = [b"", b"", b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    kids, box = [], b""
    if field:
        objects.append(b"<</Type/Annot/Subtype/Widget/FT/Tx/T(client)/V(%s)/Rect[50 50 200 70]/F 4>>" % field.encode())
        box = b"/Annots[4 0 R]"
    for page in pages:
        objects.append(b"<</Length %d>>stream\n%s\nendstream" % (len(page), page.encode()))
        objects.append(b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Contents %d 0 R/Resources<</Font<</F1 3 0 R>>>>%s>>" % (len(objects), box))
        kids.append(len(objects))
        box = b""
    objects[0] = b"<</Type/Catalog/Pages 2 0 R%s>>" % (b"/AcroForm<</Fields[4 0 R]>>" if field else b"")
    objects[1] = b"<</Type/Pages/Count %d/Kids[%s]>>" % (len(kids), b" ".join(b"%d 0 R" % k for k in kids))
    out, places = b"%PDF-1.7\n", []
    for i, o in enumerate(objects, 1):
        places.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i, o)
    table = b"".join(b"%010d 00000 n \n" % p for p in places)
    return out + b"xref\n0 %d\n0000000000 65535 f \n%strailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (len(objects) + 1, table, len(objects) + 1, len(out))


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
        script = code[code.index("const RUN = `") + 13:code.index("`;\n\n// Without more")].replace("${SHORTCUT}", "wa-inbox message")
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

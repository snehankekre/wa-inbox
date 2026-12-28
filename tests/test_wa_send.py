"""Everything in wa-send that can be checked without a WhatsApp account. python3 tests/test_wa_send.py"""
import contextlib, datetime, importlib.machinery, importlib.util, io, json, os, plistlib, sqlite3, subprocess, sys, tempfile, time, unittest
from types import SimpleNamespace
from unittest import mock

sys.dont_write_bytecode = True
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
loader = importlib.machinery.SourceFileLoader("wa_send", os.path.join(ROOT, "bin", "wa-send"))
wa = importlib.util.module_from_spec(importlib.util.spec_from_loader("wa_send", loader))
loader.exec_module(wa)

ANN = dict(id="1@c.us", name="Ann Lee", phone="15550000002", group=False)
TEAM = [("Ann", "11@lid"), ("Ann Lee", "11@lid"), ("Sam", "22@lid"), ("Sam", "33@lid"), ("Zoë", "44@lid")]


class Tags(unittest.TestCase):
    def test_longest_name_wins(self):
        self.assertEqual(wa.tag("@Ann Lee and (@zoë) hi", TEAM), ("@11 and (@44) hi", ["11@lid", "44@lid"]))

    def test_plain_text_is_left_alone(self):
        for text in ("mail a@ann.com", "meet @ 5", "100% @", "no tags"):
            self.assertEqual(wa.tag(text, TEAM), (text, []))

    def test_shared_or_unknown_names_are_refused(self):
        for text in ("@Sam hi", "@Anna hi", "@bob hi"):
            with self.assertRaises(wa.Trouble):
                wa.tag(text, TEAM)


class Chats(unittest.TestCase):
    chats = [ANN, dict(id="2@c.us", name="Ann", phone="15550000003", group=False), dict(id="3@g.us", name="Bob", phone="", group=True), dict(id="4@c.us", name="Bob", phone="15550000004", group=False)]

    def test_needs_the_full_name_or_number(self):
        self.assertEqual(wa.pick(self.chats, "ann")["id"], "2@c.us")
        self.assertEqual(wa.pick(self.chats, "+1 555 000 0002")["id"], "1@c.us")
        for want in ("An", "Bob", "+1 555 000 0009"):
            with self.assertRaises(wa.Trouble):
                wa.pick(self.chats, want)


class Home(unittest.TestCase):
    """A throwaway folder in place of the real one, and no launchd."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = tmp.name
        self.calls = []
        self.patch(HOME=tmp.name, JOBS=os.path.join(tmp.name, "scheduled"), AGENTS=os.path.join(tmp.name, "agents"), UNSURE=os.path.join(tmp.name, "unsure.json"))
        self.patch(notify=lambda text: self.calls.append(text))
        fake = mock.patch.object(wa.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, "", ""))
        fake.start()
        self.addCleanup(fake.stop)

    def patch(self, **names):
        for name, value in names.items():
            p = mock.patch.object(wa, name, value)
            p.start()
            self.addCleanup(p.stop)


class Schedule(Home):
    def schedule(self, minutes, **more):
        with contextlib.redirect_stdout(io.StringIO()):
            wa.schedule(dict(dict(what="message", chat=ANN, text="hi"), **more), datetime.datetime.now() + datetime.timedelta(minutes=minutes))
        return next(wa.jobs())["id"]

    def test_schedule_then_cancel_leaves_nothing(self):
        src = os.path.join(self.home, "a.pdf")
        open(src, "w").close()
        id = self.schedule(60, file=src)
        os.remove(src)
        self.assertTrue(os.path.isfile(next(wa.jobs())["file"]))  # it kept a copy
        with open(os.path.join(wa.AGENTS, f"com.wa-inbox.{id}.plist"), "rb") as f:
            self.assertEqual(plistlib.load(f)["ProgramArguments"][2:], ["run", id])
        wa.cancel(id)
        self.assertEqual((list(wa.jobs()), os.listdir(wa.AGENTS), os.listdir(wa.JOBS)), ([], [], []))

    def test_run_sends_once_and_only_when_due(self):
        sent = []
        self.patch(whatsapp=lambda: contextlib.nullcontext("page"), deliver=lambda page, job: sent.append(job["text"]))
        early = self.schedule(60)
        wa.run(early)
        self.assertEqual(sent, [])
        wa.cancel(early)
        id = self.schedule(-1)
        wa.run(id)
        wa.run(id)
        self.assertEqual((sent, list(wa.jobs())), (["hi"], []))

    def test_a_scheduled_text_uses_the_mac_app(self):
        sent = []
        self.patch(whatsapp=lambda: self.fail("opened Chrome"), deliver_app=lambda job, check: sent.append((job["text"], check)))
        wa.run(self.schedule(-1, app=True))
        self.assertEqual((sent, list(wa.jobs())), ([("hi", False)], []))

    def test_run_does_not_send_a_stale_message(self):
        self.patch(whatsapp=lambda: self.fail("opened WhatsApp"))
        id = self.schedule(-90)
        wa.run(id)
        self.assertIn("off or asleep", next(wa.jobs())["state"])
        self.assertIn("not sent", self.calls[0])

    def test_run_never_retries_an_unconfirmed_send(self):
        tries = []

        def deliver(page, job):
            tries.append(1)
            raise wa.Unsure("may still arrive")
        self.patch(whatsapp=lambda: contextlib.nullcontext("page"), deliver=deliver)
        id = self.schedule(-1)
        wa.run(id)
        wa.run(id)
        self.assertEqual((len(tries), next(wa.jobs())["state"]), (1, "may still arrive"))

    def test_an_unconfirmed_chat_is_remembered(self):
        wa.unsure("1@c.us", "Ann")
        self.assertEqual(wa.unsure("1@c.us"), "Ann")
        wa.unsure("1@c.us", "")
        self.assertIsNone(wa.unsure("1@c.us"))


class Actions(Home):
    """Reactions, forwarding and taking back, with a stand-in for the page."""

    def page(self, answer):
        self.asked = []

        def js(function, arg=None):
            self.asked.append((function, arg))
            return dict(id="KEY", who="Ann", said="hello there") if "canReplyMsg" in function else answer
        return SimpleNamespace(js=js)

    def test_each_one_is_found_in_the_shared_file(self):
        for name, call in (("react", "sendReactionToMsg"), ("unsend", "sendRevokeMsgs"), ("forward", "forwardMessagesToChats")):
            body = wa.action(name)
            self.assertTrue(body.startswith("async a => {") and body.endswith("}") and call in body, name)

    def test_acts_on_the_message_that_was_found(self):
        page = self.page({})
        m, unclear = wa.act(page, "react", ANN, "hello", "No reaction in", emoji="x")
        self.assertEqual((m["said"], unclear, self.asked[-1][1]), ("hello there", False, dict(id=ANN["id"], key="KEY", emoji="x")))

    def test_a_scheduled_reply_needs_no_database(self):
        self.patch(reader=lambda: self.fail("the scheduled copy has no reader next to it"))
        page = self.page({})
        wa.quoted(page, ANN, dict(stanza="ABC"))
        self.assertEqual((self.asked[-1][1]["stanza"], self.asked[-1][1]["days"]), ("ABC", 60))

    def test_a_refusal_is_an_error(self):
        with self.assertRaises(wa.Trouble):
            wa.act(self.page(dict(problem="no longer allowed")), "unsend", ANN, "hello", "Nothing was taken back in")


class MacApp(Home):
    """deliver_app against a made-up database, with a shortcut that 'sends' by adding a row."""

    def setUp(self):
        super().setUp()
        self.db = sqlite3.connect(os.path.join(self.home, "chat.sqlite"))
        self.addCleanup(self.db.close)
        self.db.execute("create table ZWAMESSAGE (Z_PK integer primary key, ZCHATSESSION, ZMESSAGEDATE, ZISFROMME, ZMESSAGETYPE, ZTEXT, ZMESSAGESTATUS)")
        self.db.commit()
        self.runs, self.lands_in, self.code = 0, 7, 0
        self.patch(reader=lambda: SimpleNamespace(connect=lambda: sqlite3.connect(os.path.join(self.home, "chat.sqlite"))))
        fake = mock.patch.object(wa.subprocess, "run", self.shortcut)
        fake.start()
        self.addCleanup(fake.stop)

    def shortcut(self, args, **k):
        if args[:2] == ["shortcuts", "run"]:
            self.runs += 1
            with open(args[-1]) as f:
                job = json.load(f)
            self.sent_to = job["to"]
            self.db.execute("insert into ZWAMESSAGE values (null, ?, ?, 1, 0, ?, 1)", (self.lands_in, time.time() - 978307200, job["text"]))
            self.db.commit()
        return subprocess.CompletedProcess(args, self.code, "", "boom")

    def send(self):
        wa.deliver_app(dict(chat=dict(ANN, pk=7), text='hi "you" $5'))

    def test_sends_once_and_refuses_a_repeat(self):
        self.send()
        with self.assertRaises(wa.Trouble):
            self.send()
        self.assertEqual(self.sent_to, "+15550000002")
        self.assertEqual((self.runs, [f for f in os.listdir(self.home) if f.startswith("input-")]), (1, []))

    def test_a_group_is_addressed_by_its_id(self):
        wa.deliver_app(dict(chat=dict(id="9@g.us", name="Team", phone="", group=True, pk=7), text="hi all"))
        self.assertEqual(self.sent_to, "9@g.us")

    def test_the_wrong_chat_or_an_error_is_never_called_sent(self):
        self.lands_in = 8
        clock = iter(range(0, 10**6, 20))
        with mock.patch.object(wa.time, "time", lambda: next(clock)), mock.patch.object(wa.time, "sleep"), self.assertRaises(wa.Unsure):
            self.send()
        self.assertTrue(wa.unsure(ANN["id"]))
        self.code = 1
        with self.assertRaises(wa.Unsure):
            self.send()


class Hook(unittest.TestCase):
    def decide(self, command, setting="true"):
        r = subprocess.run([os.path.join(ROOT, "hooks", "confirm.sh")], env=dict(os.environ, CLAUDE_PLUGIN_OPTION_CONFIRM_SENDS=setting), input=json.dumps(dict(tool_name="Bash", tool_input=dict(command=command))), capture_output=True, text=True)
        self.assertEqual(r.returncode, 0)
        return json.loads(r.stdout)["hookSpecificOutput"]["permissionDecision"] if r.stdout else None

    def test_asks_only_for_commands_that_write(self):
        for command in ("wa-send message Ann --text hi", '"/a b/bin/wa-send" edit Ann', "true && '/x/wa-send' about --text x", "wa-send unsend Ann --message hi", "wa-send forward Ann --message hi --to Bob", "wa-send react Ann --message hi --emoji x"):
            self.assertEqual(self.decide(command), "ask", command)
        for command in ("wa-send scheduled", "wa-inbox read Ann", "ls"):
            self.assertIsNone(self.decide(command), command)

    def test_the_setting_turns_it_off(self):
        self.assertIsNone(self.decide("wa-send message Ann --text hi", setting="false"))
        self.assertEqual(self.decide("wa-send message Ann --text hi", setting=""), "ask")


if __name__ == "__main__":
    unittest.main()

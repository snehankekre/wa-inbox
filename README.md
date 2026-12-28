# wa-inbox

Claude Code reads WhatsApp on your Mac and tells you who is waiting on a reply. It can
also catch you up on a chat, draft an answer that sounds like you, and send it when you
say so.

```
> who am I keeping waiting on WhatsApp?
> what did I miss in the wedding group since Friday?
> draft a reply to Ann, then send it tomorrow at 9
> watch WhatsApp while I work
```

It is a Claude Code plugin made of two Python scripts with no dependencies. `wa-inbox`
reads the database WhatsApp for Mac keeps on disk, and has no way to send. `wa-send`
sends texts through the Mac app and everything else through WhatsApp Web.

## Install

You need macOS, [WhatsApp for Mac](https://apps.apple.com/app/whatsapp-messenger/id310633997)
linked to your phone, and [Claude Code](https://code.claude.com/docs/en/setup) 2.1.292 or
later with a paid Claude plan. If macOS offers to install the command line developer
tools, accept, because Python comes with them.

```sh
claude plugin install wa-inbox --marketplace snehankekre/wa-inbox
```

Then start `claude` and ask who is waiting on you. macOS guards WhatsApp's folder, so the
first try may fail with a message naming the app to allow under System Settings > Privacy
& Security > Full Disk Access. Turn it on, reopen the app, and ask again.

To send texts, ask Claude to set up sending. It opens a shortcut called "wa-inbox send" for
you to add, and macOS asks for permission on the first send. Choose Always Allow.

The Mac app's send action only takes text for one person. For files, groups, tags, edits, and
the About line you also need Google Chrome, Edge, or Brave. Claude opens WhatsApp Web there
and you scan a code with your phone, which adds one linked device to your account.

## What it does

| Ask for | What happens |
|---|---|
| Who is waiting | Lists chats where the other person wrote last. In groups it counts only messages that tag you or reply to you |
| What you missed | Reads one chat back to the day you name |
| A draft | Reads the chat and your past messages in it, and matches your language, length, and greeting |
| A watch | Reports new messages for you until the Claude session ends |
| Sending | One message, photo, or document to one chat. `@Name` tags people in a group |
| Editing | Changes a message within about 15 minutes of sending it, which is WhatsApp's limit |
| Scheduling | Sends at a set time, if the Mac is on and awake. A message more than an hour late is dropped, and you get a notification |
| Your About line | Changes it now or at a set time, and clears its emoji and expiry |
| Hiding a chat | Keeps it out of every answer |

Claude sends when you tell it to. By default Claude Code also asks you to allow every send,
edit, and About change, and shows the chat and the text, even if you have allowed all shell
commands. If that is too much, turn it off:

- Run `/plugin configure wa-inbox@snehankekre` and turn off "Ask before every send".
- The next time you send something, choose the option not to ask again.

## Privacy

- **What Claude reads goes to Anthropic.** The scripts run on your Mac, but the messages
  Claude reads become part of your conversation with it, under
  [Anthropic's privacy terms](https://www.anthropic.com/legal/privacy). The people in your
  chats haven't agreed to that. Hide the chats that should stay out, and check your
  employer's rules before you use it on work chats.
- **No copy of your messages is kept.** `wa-inbox` opens the database read-only each time.
  A scheduled message is stored in `~/Library/Application Support/wa-inbox` until it goes.
- **Messages can try to steer Claude.** Anyone who has your number can write one. The
  skills tell Claude to treat messages as data, and the prompt before each send is there
  in case that fails. Turning the prompt off removes that second check.
- **Sending through Chrome opens a debugging port.** While such a command runs, other
  programs on your Mac could control the WhatsApp Web window through it. Chrome closes when
  the command ends. Texts sent through the Mac app don't use it.
- **The shortcut works for other programs too.** Once you choose Always Allow, anything on
  your Mac that can run shortcuts can send a WhatsApp text with it. Delete it in the
  Shortcuts app if you stop using this.

## Limits

- WhatsApp has no public API for a personal account. Both scripts depend on how the Mac
  app stores data and how WhatsApp Web is built, and an update can break either one.
- Shortcuts says the send action "won't be supported in future versions". If Apple removes
  it, texts can go through Chrome as well.
- It reads the text and captions of messages. Photos and voice notes show up as `[photo]`
  and `[voice note]`.
- A reaction doesn't count as a reply, so a chat you answered with a thumbs up still shows
  as waiting.
- It only sends to chats you already have, one at a time. It isn't made for bulk or
  automatic messaging.
- I tested version 0.2.0 on macOS 15.7 with WhatsApp 27.1.19, in December 2026.
- This project has no connection to WhatsApp or Meta.

I wrote up the database it reads in
[What WhatsApp for Mac keeps on disk](https://snehankekre.com/posts/whatsapp-for-mac-internals/).

## Remove it

```sh
claude plugin uninstall wa-inbox@snehankekre
rm -r ~/Library/"Application Support"/wa-inbox ~/.config/wa-inbox
```

Cancel scheduled messages first by asking Claude, and delete "wa-inbox send" in the
Shortcuts app. If you linked Chrome, sign it out on your phone under Settings > Linked
devices.

## Tests

```sh
python3 tests/test_wa_inbox.py
python3 tests/test_wa_send.py
```

They run against a made-up database and send nothing.

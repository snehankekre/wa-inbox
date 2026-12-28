# wa-inbox

Claude reads WhatsApp on your Mac or Windows PC and tells you who is waiting on a reply. It can
also catch you up on a chat, draft an answer that sounds like you, and send it when you
say so.

```
> who am I keeping waiting on WhatsApp?
> what did I miss in my groups today?
> draft a reply to Ann, then send it tomorrow at 9
> watch WhatsApp while I work
```

It works in the Claude desktop app and in Claude Code, on a Mac or a Windows PC.

- **On a Mac** it reads the database WhatsApp for Mac keeps on disk, and sends texts through
  the Mac app and everything else through WhatsApp Web.
- **On Windows** it reads and sends through WhatsApp Web, because WhatsApp for Windows
  encrypts its messages on disk.

**Not technical? Start here.** Step by step, with pictures: [Windows](docs/windows.md) or [Mac](docs/mac.md).

## Install

You need the [Claude app](https://claude.com/download), and nothing else that is technical.

**On Windows:** follow the [guide with pictures](docs/windows.md). You drag one file into Claude and scan a code.
It uses Chrome, or Edge, which comes with Windows. You don't need WhatsApp for Windows.

**On a Mac,** with [WhatsApp](https://apps.apple.com/app/whatsapp-messenger/id310633997) linked to your phone:

1. Download [wa-inbox.mcpb](https://github.com/snehankekre/wa-inbox/releases/latest/download/wa-inbox.mcpb)
   and double-click it in your Downloads folder. Claude opens and shows it. There is nothing
   to unpack or upload to a chat.
2. Click Install.
3. Start a new chat and ask who is waiting on you on WhatsApp. When macOS asks whether
   Claude can access data from other apps, allow it.

If your company manages Claude, an admin may have to allow extensions.

**Updates in the Claude app:** the first time you use it each day, it checks GitHub for a new
version, and Claude tells you if there is one. Say "update it", click Update in the window
that opens, and start a new chat. Your settings and the shortcut stay as they are. On
Windows, a folder opens with the new file instead. Drag it into the Extensions page, the way
you did the first time, and click Update.

**In Claude Code** 2.1.292 or later, on a Mac:

```sh
claude plugin install wa-inbox --marketplace snehankekre/wa-inbox
```

**In Claude Code on Windows:** the Code tab of the Claude app uses the extension you installed
above, so there is nothing more to do. Only for Claude Code in a terminal, with
[Git](https://git-scm.com/downloads/win) and [Node](https://nodejs.org) 22 or later:

```sh
claude plugin install wa-inbox-windows --marketplace snehankekre/wa-inbox
```

It is the same program and uses the same link to your WhatsApp.

For automatic updates, run `/plugin`, open Marketplaces, choose snehankekre, and turn on
auto-update.

macOS guards WhatsApp's folder. If the first try fails, the message names the app to turn on
under System Settings > Privacy & Security > Full Disk Access. In Claude Code, macOS may also
offer to install the command line developer tools. Accept, because Python comes with them.

The first time you send a text on a Mac, a shortcut called "wa-inbox message" opens. Click Add
Shortcut and ask Claude to send it again. When macOS asks for permission, choose Always
Allow. In Claude Code, ask Claude to set up sending first.

The Mac app's send action only takes plain text. On a Mac, for files, tags, replies to one
message, reactions, forwarding, editing or deleting a message, and the About line you also
need Google Chrome, Edge, or Brave. Claude opens WhatsApp Web there and you scan a code with
your phone, which adds one linked device to your account.

## What it does

| Ask for | What happens |
|---|---|
| Who is waiting | Lists chats where the other person wrote last and you haven't reacted. In groups it counts only messages that tag you or reply to you |
| What you missed | Reads one chat back to the day you name, or everything new in all your groups at once, with who reacted and how |
| A photo | Looks at it, so you can ask what a slip, a screenshot, or a picture says |
| A document | Reads PDF, Word, Excel, and text files. A scanned PDF comes up as pictures, four pages at a time, and so does any PDF if you ask to see a signature or a stamp |
| A video | Looks at six pictures spread over it, and writes out what is said |
| A voice note | Writes out what was said, in the language it was said in |
| Another voice model | Say "use the large voice model" or "use the small one" to switch, and back again |
| Searching | Finds messages with the words you give, in every chat |
| A draft | Reads the chat and your past messages in it, and matches your language, length, and greeting |
| A watch | Reports new messages for you until the session ends. Claude Code on a Mac only |
| Sending | One message, photo, or document to one chat. `@Name` tags people in a group |
| Replying | Quotes one message from the last 7 days, which you name by some of its words |
| Reacting | Puts an emoji on a message, or takes your reaction back |
| Forwarding | Sends one message, photo, or file on to one other chat |
| Deleting a message | Takes back a message you sent, for everyone, within about two and a half days. WhatsApp leaves a note that something was deleted |
| Editing | Changes a message within about 15 minutes of sending it, which is WhatsApp's limit |
| Scheduling | Sends at a set time, if the Mac is on and awake. A message more than an hour late is dropped, and you get a notification. Files, replies, and tags can wait too. On a Mac, the Claude app has to be running for those, and it can be closed for a plain text. On Windows it has to be running for all of them |
| Your scheduled messages | Lists what is waiting and what didn't go out, and cancels one |
| Your About line | Changes it, and clears its emoji and expiry |
| Hiding a chat | Keeps it out of every answer |

Claude sends when you tell it to. The Claude app also asks before it uses a tool, and you
can choose to always allow one. Claude Code on Windows does the same. On a Mac, Claude Code asks before
every send, edit, reaction, forward, deletion, and About change, and shows the chat and the text, even if you have allowed all shell commands. To turn that
off, run `/plugin configure wa-inbox@snehankekre` and switch off "Ask before every send".
The next time you send something, choose the option not to ask again.

## Privacy

- **What Claude reads goes to Anthropic.** The tools run on your computer, but the messages
  Claude reads become part of your conversation with it, under
  [Anthropic's privacy terms](https://www.anthropic.com/legal/privacy). The people in your
  chats haven't agreed to that. Hide the chats that should stay out, and check your
  employer's rules before you use it on work chats.
- **No copy of your messages is kept.** On a Mac it opens the database read-only each time. On
  Windows, WhatsApp Web keeps your messages in a browser profile in `%APPDATA%\wa-inbox`, the
  way it does in any browser you link.
  A scheduled message is stored in `~/Library/Application Support/wa-inbox` until it goes.
- **Voice notes are written out on your computer.** The sound isn't sent anywhere. The text goes to
  Claude like any other message. The first time, Claude asks before it downloads the speech
  model from Hugging Face, 574 MB on a Mac and 190 MB on Windows. You can switch to the
  other one. The large one makes fewer mistakes, but on a PC without a fast processor it can
  take over a minute for each half minute of sound.
- **The Claude app version asks GitHub once a day for the newest version number.** It sends
  nothing about you or your messages.
- **Messages can try to steer Claude.** Anyone who has your number can write one. The
  instructions tell Claude to treat messages as data, and the prompt before each send is
  there in case that fails. Turning the prompt off removes that second check.
- **On a Mac, sending through Chrome opens a debugging port.** While such a send runs, other
  programs on your Mac could control the WhatsApp Web window through it. Chrome closes when
  it is done. Texts sent through the Mac app don't use it, and Windows opens no port. There,
  the hidden browser closes after 10 minutes without use, or when you quit Claude.
- **The shortcut works for other programs too.** Once you choose Always Allow, anything on
  your Mac that can run shortcuts can send a WhatsApp text with it. Delete it in the
  Shortcuts app if you stop using this.

## Limits

- On Windows, it has the messages WhatsApp copies over when you link it, which can leave out
  the oldest ones.
- On Windows, WhatsApp's servers drop photos, voice notes, and files after about two weeks. It then
  asks your phone to send them again, which works if the phone is online and still has them.
- WhatsApp has no public API for a personal account. This depends on how the Mac
  app stores data and how WhatsApp Web is built, and an update can break either part.
- Shortcuts says the send action "won't be supported in future versions". If Apple removes
  it, texts will need Chrome too.
- On a Mac, it opens a photo, video, voice note, or document only if WhatsApp has downloaded it.
  If it hasn't, open it once in WhatsApp. PowerPoint files, old Excel files (.xls), and zip files
  show only their name, and on Windows so do old Word files (.doc). Pictures inside a Word or
  Excel file aren't shown. On Windows, files over 60 MB don't open.
- On a Mac, voice notes need an Apple chip and macOS 13.3 or later. The text can have
  mistakes, most often in names and numbers.
- A reaction counts as your answer. If you put a thumbs up on a question, that chat no longer
  shows as waiting, even if you still owe them something.
- It only sends to chats you already have, one at a time. It isn't made for bulk or
  automatic messaging.
- I tested version 0.10.2 on Windows 11, and on macOS 15.7 with WhatsApp 27.1.19, in December
  2026. Reacting, forwarding, deleting a message, and scheduling a file from the Claude app are
  tested on Windows only.
- This project has no connection to WhatsApp or Meta.

I wrote up the database it reads in
[What WhatsApp for Mac keeps on disk](https://snehankekre.com/posts/whatsapp-for-mac-internals/).

## Remove it

In the Claude app, open Settings, find Extensions, and uninstall it. In Claude Code, run
`claude plugin uninstall wa-inbox@snehankekre`. Then delete what it stored:

```sh
rm -r ~/Library/"Application Support"/wa-inbox ~/.config/wa-inbox
```

On Windows, delete the `wa-inbox` folder in `%APPDATA%`, and remove the device on your phone.

Cancel scheduled messages first by asking Claude, and delete "wa-inbox message" in the
Shortcuts app. If you linked Chrome, sign it out on your phone under Settings > Linked
devices.

## Tests

```sh
python3 tests/test_wa_inbox.py
python3 tests/test_wa_send.py
python3 tests/test_desktop.py   # needs node
```

They run against a made-up database and send nothing.

## Build it yourself

You don't need this to use it. The file you download is ready to install, with
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) for voice notes and
[pdf.js](https://github.com/mozilla/pdf.js) for PDFs already inside.
`desktop/build.sh` makes that file, `dist/wa-inbox.mcpb`, and needs git and cmake to compile
whisper.cpp the first time.

// Runs desktop/read.js with the same arguments as bin/wa-inbox, so the same tests can check both.
const read = require('../desktop/read.js');
const [cmd, ...rest] = process.argv.slice(2);
const mine = rest.includes('--mine'), at = rest.indexOf('--last'), last = at < 0 ? undefined : Number(rest[at + 1]);
(async () => {
try {
  console.log(await { waiting: () => read.waiting(), catchup: () => read.catchup(undefined, rest.includes('--all')), chats: () => read.chats(), check: read.check, hide: () => read.hide(rest[0]), search: () => read.search(rest[0], last), read: () => read.read(rest[0], { mine, last }) }[cmd]());
} catch (e) { console.error(e.message); process.exit(1); }
})();

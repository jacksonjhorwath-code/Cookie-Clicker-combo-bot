# Cookie Clicker – FtHoF Double-Cast Bot

Waits for full magic and a strong buff stack, casts **Force the Hand of Fate**, sells just enough
wizard towers to afford a second cast, casts again, pops the summoned golden cookies, autoclicks
the big cookie at 100/s during click buffs, and buys the towers back after the combo.

A settings panel appears in the bottom-left corner of the game.

## Install (pick one, and run only one copy)

**Cookie Clicker Mod Manager (browser):** add this URL as a mod (repo must be public):

    https://cdn.jsdelivr.net/gh/jacksonjhorwath-code/Cookie-Clicker-combo-bot@main/main.js

jsDelivr caches files; after an update, use a commit hash instead of `@main`, or wait for the cache.

**Steam:** copy `main.js` and `info.txt` into
`<Cookie Clicker install>/resources/app/mods/local/fthofbot/`, then enable it in Options → Mods.

**Tampermonkey:** paste `main.js` into a new userscript.

## Notes

- Back up your save first (Options → Export save): the bot sells and buys buildings.
- A double cast is only possible when your max magic is large enough; the panel shows whether it is.
- The first time a sale doesn't leave enough magic for the second cast, the bot remembers this
  and stops selling when a second cast wouldn't be affordable.
- Keep the game tab visible during combos; browsers slow timers in background tabs.

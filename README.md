# Cookie Clicker – FtHoF Double-Cast Bot

Waits for full magic and a strong CpS buff stack, casts **Force the Hand of Fate**, sells just enough
wizard towers to afford a second cast, casts again, pops the summoned golden cookies, autoclicks
the big cookie at 100/s during click buffs, and buys the towers back after the combo.

**Forecast:** the game picks each cast's result from your save's seed and how many spells you have
cast in total, so the bot dry-runs the game's own spell code to see the next two results. It only
spends a combo on Click Frenzy, a building special or Elder frenzy, only sells towers when the second
cast is also one of those, and (outside combos, at full magic) uses up dud results with a cheap
Haggler's Charm. Every real cast is checked against its prediction; one mismatch turns forecasting
off until you re-tick "Use cast forecast".

Everything lives in the game's Options menu: the "FtHoF Combo Bot" section at the top has the
on/off switch, every setting and a live status readout.

**Godzamok:** with Godzamok slotted in the Pantheon, the bot sells buildings during Click Frenzy or
Dragonflight for the Devastation click bonus and buys them back after the combo. It chooses whole
piles of a building whose extra click income beats the cost of buying them back. Before each sale it
asks the game what your CpS and click power would be afterwards, so it counts what a sale takes from
other buildings too (for example the Cursor bonus every building gives). It never sells Cursors, Wizard
towers, Farms, Banks, Temples or Grandmas, never sells a building making more than 2% of your CpS
(adjustable in Options), keeps one
of everything, and caps the buy-back cost at a share of your bank (50% by default). The first time,
it sells two cheap buildings outside a combo to learn whether sales add to Devastation or replace it.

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

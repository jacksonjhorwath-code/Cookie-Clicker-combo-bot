// ==UserScript==
// @name         Cookie Clicker – FtHoF Double-Cast Combo Bot
// @namespace    https://example.local/
// @version      3.6
// @description  Forecasts Force the Hand of Fate, double-casts it (selling wizard towers) on CpS buff stacks, autoclicks at 100/s and runs Godzamok sales during click buffs
// @match        https://orteil.dashnet.org/cookieclicker/*
// @match        http://orteil.dashnet.org/cookieclicker/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==
// Works as a Tampermonkey userscript, a Cookie Clicker Mod Manager mod (load by URL),
// or a Steam local mod (mods/local/fthofbot/main.js + info.txt). Run only one copy at a time.

(function () {
  'use strict';

  // ---------- Settings (persisted) ----------
  const KEY = 'fthofBot.v2.settings';
  const defaults = {
    enabled: true,
    popGolden: true,
    popWrath: false,
    autoClick: true,
    clicksPerSecond: 100,   // game ignores clicks <4ms apart (250/s cap), so 100/s is safe
    minScore: 500,          // combined CpS multiplier needed (Frenzy ×7 × a strong building special); click buffs don't count
    minSecondsLeft: 15,     // every CpS buff in the stack needs at least this long left
    showClicks: true,       // make bot clicks visible on the big cookie
    doubleCast: true,       // sell wizard towers after cast #1 so cast #2 is affordable
    minTowers: 1,           // never sell below this many wizard towers
    rebuy: true,            // buy the sold towers back once the combo is over
    useForecast: true,      // only cast FtHoF when the predicted result is worth it
    burnBadCasts: true,     // when the next FtHoF is a dud, use it up with a cheap spell (outside combos)
    godzamok: true,         // with Godzamok slotted, sell buildings for Devastation during big click buffs
    godzMaxBankPct: 50,     // cap on the full buy-back cost of a Godzamok sale, as % of your bank
    godzMaxSharePct: 2,     // never sell a building type that makes more than this % of your CpS
    rebuyMap: {},           // buildings sold and not yet bought back, by name (internal)
    devRate: {},            // learned Devastation click bonus per building sold, by Godzamok slot (internal)
    devDuration: 10,        // learned Devastation length in seconds (internal)
    devMode: 'unknown',     // learned: does a second sale 'stack' onto Devastation or 'replace' it (internal)
    magicClampsOnSell: false, // learned: game caps magic to the new max right after selling (internal)
    fcHits: 0,              // forecasts that matched the real cast (internal)
    fcMisses: 0,            // forecasts that didn't (internal)
  };
  const S = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}'));
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));
  if (S.toRebuy > 0) {   // migrate the old tower-only counter
    S.rebuyMap['Wizard tower'] = (S.rebuyMap['Wizard tower'] || 0) + S.toRebuy;
  }
  delete S.toRebuy;
  if (!(S.defaultsVersion >= 2)) {   // raise old defaults the player never changed
    if (S.minScore === 50) S.minScore = 500;
    if (S.minSecondsLeft === 10) S.minSecondsLeft = 15;
    S.defaultsVersion = 2;
    save();
  }

  // Results worth spending a combo cast on
  const GOOD = new Set(['click frenzy', 'building special', 'blood frenzy']);
  const NAMES = {
    'frenzy': 'Frenzy', 'multiply cookies': 'Lucky', 'click frenzy': 'Click Frenzy',
    'building special': 'Building special', 'cookie storm': 'Cookie storm',
    'cookie storm drop': 'Storm drop', 'blab': 'Nothing (blab)', 'free sugar lump': 'Sugar lump',
    'clot': 'Clot', 'ruin cookies': 'Ruin', 'cursed finger': 'Cursed finger', 'blood frenzy': 'Elder frenzy',
  };

  let lastAction = 'waiting for game…';
  let clickTimer = null;
  let clickRate = 0;
  let clickSession = null;      // { t0, clicks0, tries } while the autoclicker runs
  let forecastBroken = false;   // set when a prediction doesn't match reality
  let fc = null;                // [next cast, the one after], refreshed every tick
  let godzDone = false;         // already ran a Godzamok sale for the current click buff
  let godzLine = '';            // status text for the last Godzamok sale

  // ---------- Game access ----------
  const G = () => window.Game;
  const WT = () => G().Objects['Wizard tower'];
  const grimoire = () => {
    const wt = G() && G().Objects && WT();
    return wt && wt.minigameLoaded ? wt.minigame : null;
  };

  // Same formula the Grimoire uses for max magic
  function magicMaxFor(towers, lvl) {
    towers = Math.max(towers, 1);
    lvl = Math.max(lvl, 1);
    return Math.floor(4 + Math.pow(towers, 0.6) + Math.log((towers + (lvl - 1) * 10) / 15 + 1) * 15);
  }
  const costAt = (spell, magicM) => Math.floor(spell.costMin + magicM * spell.costPercent);

  // Combo score uses CpS buffs only; click buffs are tracked separately for the autoclicker.
  function buffStats() {
    const g = G();
    let cps = 1, click = 1, minLeft = Infinity;
    const names = [];
    for (const name in g.buffs) {
      const b = g.buffs[name];
      const mC = typeof b.multCpS === 'number' && b.multCpS > 0 ? b.multCpS : 1;
      const mK = typeof b.multClick === 'number' && b.multClick > 0 ? b.multClick : 1;
      if (mC > 1) {
        cps *= mC;
        minLeft = Math.min(minLeft, b.time / g.fps);
        names.push(name);
      }
      if (mK > 1) click *= mK;
    }
    return { cps, click, score: cps, minLeft, names };
  }

  function popShimmers() {
    if (!S.popGolden) return;
    for (const s of G().shimmers.slice()) {
      if (s.type !== 'golden') continue;
      if (s.wrath && !S.popWrath) continue;
      s.pop();
    }
  }

  // ---------- Forecast ----------
  // Dry-runs the game's own FtHoF code with the same seed the real cast will use
  // (Game.seed + '/' + spellsCastTotal), with the golden cookie, popup and chime stubbed out.
  function forecast(offset) {
    const g = G(), M = grimoire();
    if (!M || typeof Math.seedrandom !== 'function') return null;
    const spell = M.spells['hand of fate'];
    const saved = { shimmer: g.shimmer, Popup: g.Popup, chime: g.chimeType };
    let made = null;
    g.shimmer = function (type, obj) {
      Object.assign(this, {
        type, force: '', forceObj: obj || {}, id: -1, life: 0, dur: 0, sizeMult: 1,
        spawnLead: 0, wrath: 0, x: 0, y: 0, l: document.createElement('div'),
      });
      g.shimmerTypes[type].initFunc(this);
      made = this;
    };
    g.Popup = function () {};
    g.chimeType = 0;
    try {
      Math.seedrandom(g.seed + '/' + (M.spellsCastTotal + offset));
      const success = Math.random() < 1 - M.getFailChance(spell);
      if (success) spell.win(); else spell.fail();
      return made ? { success, force: made.force } : null;
    } catch (e) {
      return null;
    } finally {
      Math.seedrandom();
      g.shimmer = saved.shimmer;
      g.Popup = saved.Popup;
      g.chimeType = saved.chimeType;
    }
  }

  const forecastOn = () => S.useForecast && !forecastBroken;
  const isGood = f => !!f && GOOD.has(f.force);
  const label = f => !f ? '?' : (NAMES[f.force] || f.force) + (f.success ? '' : ' (backfire)');

  // ---------- Casting ----------
  // Casts FtHoF, checks the prediction against what actually spawned, and pops the cookie.
  function castFtHoF(predicted) {
    const M = grimoire(), spell = M.spells['hand of fate'];
    const before = new Set(G().shimmers);
    const n = M.spellsCastTotal;
    M.castSpell(spell);
    if (M.spellsCastTotal === n) return false;
    const made = G().shimmers.find(s => !before.has(s));
    if (made && predicted && forecastOn()) {
      if (made.force === predicted.force && !made.wrath === predicted.success) {
        S.fcHits++;
      } else {
        S.fcMisses++;
        forecastBroken = true;
      }
      save();
    }
    if (made && (!made.wrath || GOOD.has(made.force) || S.popWrath)) made.pop();
    return made ? made.force : true;
  }

  function burnCast(what) {
    const M = grimoire();
    const spell = M.spells["haggler's charm"];
    if (!spell || M.magic < M.getSpellCost(spell)) return;
    M.castSpell(spell);
    lastAction = `skipped ${what} with Haggler's Charm`;
  }

  // Highest tower count (fewest sold) at which cast #2 is affordable with `remaining` magic
  function towersForSecondCast(spell, remaining) {
    const wt = WT();
    for (let k = wt.amount - 1; k >= Math.max(1, S.minTowers); k--) {
      const m = magicMaxFor(k, wt.level);
      const usable = S.magicClampsOnSell ? Math.min(remaining, m) : remaining;
      if (usable >= costAt(spell, m)) return k;
    }
    return null;
  }

  function tryCombo() {
    const M = grimoire();
    if (!M) return;
    if (S.rebuy && (S.rebuyMap['Wizard tower'] || 0) > 0) return;   // wait until towers are restored
    if (G().hasBuff('Magic inept')) return;          // 5× backfire chance – skip
    if (M.magic < M.magicM - 0.001) return;          // wait for full magic

    const spell = M.spells['hand of fate'];
    const st = buffStats();
    const comboReady = st.score >= S.minScore && st.minLeft >= S.minSecondsLeft;
    const useFc = forecastOn() && fc && fc[0];

    if (useFc && !isGood(fc[0])) {
      // Next FtHoF is a dud. Outside a combo, use it up on a cheap spell so a good one comes next.
      if (!comboReady && S.burnBadCasts) burnCast(label(fc[0]));
      return;
    }
    if (!comboReady) return;

    const got1 = castFtHoF(useFc ? fc[0] : null);
    if (!got1) return;
    lastAction = `cast #1 at ×${Math.round(st.score)}` + (typeof got1 === 'string' ? ` → ${NAMES[got1] || got1}` : '');

    if (!S.doubleCast) return;

    let next = null;
    if (forecastOn()) {
      next = forecast(0);
      if (next && !isGood(next)) { lastAction += ` · #2 would be ${label(next)}, kept towers`; return; }
    }

    const k = towersForSecondCast(spell, M.magic);
    if (k === null) { lastAction += ' · not enough magic for #2'; return; }

    const sell = sellBuilding('Wizard tower', WT().amount - k);
    if (typeof M.computeMagicM === 'function') M.computeMagicM();

    if (M.magic >= M.getSpellCost(spell)) {
      const got2 = castFtHoF(next);
      lastAction = `double cast (sold ${sell} towers)` +
        (typeof got1 === 'string' && typeof got2 === 'string'
          ? `: ${NAMES[got1] || got1} + ${NAMES[got2] || got2}` : '');
    } else {
      if (!S.magicClampsOnSell && M.magic <= M.magicM + 1e-9) {
        // Magic was capped to the lower max when towers were sold: plan around that from now on.
        S.magicClampsOnSell = true;
        save();
      }
      lastAction = `sold ${sell} towers but #2 unaffordable`;
    }
  }

  // ---------- Selling & rebuying ----------
  const godSlot = () => (typeof G().hasGod === 'function' && G().hasGod('ruin')) || 0;
  const devMult = () => { const b = G().buffs['Devastation']; return b && b.multClick > 1 ? b.multClick : 1; };
  const devRate = slot => S.devRate[slot] || ({ 1: 0.01, 2: 0.005, 3: 0.0025 }[slot] || 0);

  // Sells n of a building, remembers them for rebuying, and learns how Devastation behaves.
  function sellBuilding(name, n) {
    const o = G().Objects[name];
    const before = o.amount, m0 = devMult();
    o.sell(n);
    const sold = before - o.amount;
    if (sold <= 0) return 0;
    S.rebuyMap[name] = (S.rebuyMap[name] || 0) + sold;
    const slot = godSlot(), m1 = devMult();
    if (slot && m1 > 1) {
      if (m0 <= 1) {
        S.devRate[slot] = (m1 - 1) / sold;
        const b = G().buffs['Devastation'];
        if (b && b.maxTime) S.devDuration = b.maxTime / G().fps;
      } else if (S.devMode === 'unknown') {
        const r = devRate(slot);
        S.devMode = Math.abs(m1 - (m0 + sold * r)) <= Math.abs(m1 - (1 + sold * r)) ? 'stack' : 'replace';
      }
    }
    save();
    return sold;
  }

  // Click buffs other than Devastation itself
  function clickBuff() {
    const g = G();
    let mult = 1, left = Infinity;
    for (const name in g.buffs) {
      const b = g.buffs[name];
      if (name === 'Devastation' || !(b.multClick > 1)) continue;
      mult *= b.multClick;
      left = Math.min(left, b.time / g.fps);
    }
    return { mult, left };
  }

  // Never sold for Godzamok: minigame buildings, Wizard towers (casting handles them), Grandmas (boost others)
  const GODZ_EXCLUDE = new Set(['Cursor','Wizard tower', 'Farm', 'Bank', 'Temple', 'Grandma']);

  // Share of total CpS a whole building type makes.
  function typeShare(o) {
    const g = G();
    const total = typeof o.storedTotalCps === 'number' ? o.storedTotalCps : o.storedCps * o.amount;
    return g.cookiesPs > 0 ? (total * g.globalCpsMult) / g.cookiesPs : 0;
  }

  // Buildings Godzamok may sell: not excluded, more than one owned, and only a small share of CpS.
  function sellable(name) {
    const o = G().Objects[name];
    return !GODZ_EXCLUDE.has(name) && o.amount > 1 && typeShare(o) * 100 <= S.godzMaxSharePct;
  }

  // CpS and cookies per click if these buildings were sold. Asks the game itself: lowers the counts,
  // recalculates, reads the numbers, and puts everything back in the same instant. Falls back to an
  // estimate from each building's share of CpS if the game's functions aren't there.
  function afterSale(sales) {
    const g = G();
    const now = { cps: g.cookiesPs, click: g.mouseCps() };
    if (typeof g.CalculateGains === 'function') {
      const saved = [], owned = g.BuildingsOwned;
      try {
        for (const name in sales) {
          const o = g.Objects[name];
          saved.push([o, o.amount]);
          o.amount -= sales[name];
          if (typeof owned === 'number') g.BuildingsOwned -= sales[name];
        }
        g.CalculateGains();
        return { cps: g.cookiesPs, click: g.mouseCps() };
      } catch (e) {
        /* fall through to the estimate */
      } finally {
        for (const [o, a] of saved) o.amount = a;
        if (typeof owned === 'number') g.BuildingsOwned = owned;
        g.CalculateGains();
      }
    }
    let lost = 0;
    for (const name in sales) {
      const o = g.Objects[name];
      lost += typeShare(o) * sales[name] / o.amount;
    }
    return { cps: now.cps * (1 - lost), click: now.click * (1 - lost) };
  }

  // Picks which buildings to sell: piles whose extra click income during Devastation beats the CpS
  // lost until they're bought back plus the cost of buying them back.
  function planGodzamok(cb) {
    const g = G(), slot = godSlot(), r = devRate(slot);
    if (typeof g.mouseCps !== 'function') return [];
    const dm = devMult();
    const stack = S.devMode === 'stack';
    const cps = Math.max(1, Math.min(250, S.clicksPerSecond));
    const secs = Math.min(S.devDuration, cb.left);          // clicks that get the bonus
    const lostFor = Math.max(secs, cb.left);                 // buildings stay sold until the combo ends
    const now = { cps: g.cookiesPs, click: g.mouseCps() };
    const inc = g.priceIncrease || 1.15;

    const value = (sales, rebuyNet) => {
      let n = 0;
      for (const k in sales) n += sales[k];
      const after = afterSale(sales);
      const dev = stack ? dm + r * n : 1 + r * n;           // replace mode: this sale's bonus replaces the old one
      const clickGain = cps * secs * (after.click / dm * dev - now.click);
      const cpsLoss = (now.cps - after.cps) * lostFor;
      return clickGain - cpsLoss - rebuyNet;
    };

    const cands = [];
    for (const name in g.Objects) {
      if (!sellable(name)) continue;
      const o = g.Objects[name];
      const n = o.amount - 1;                  // always keep one
      const price = typeof o.getPrice === 'function' ? o.getPrice() : o.price;
      const full = (price / inc) * (1 - Math.pow(inc, -n)) / (1 - 1 / inc);   // cost to buy n back
      const gb = typeof o.getSellMultiplier === 'function' ? o.getSellMultiplier()
        : (typeof g.hasAura === 'function' && g.hasAura('Earth Shatterer') ? 0.5 : 0.25);
      const net = full * (1 - gb);
      const v = value({ [name]: n }, net);
      if (v > 0) cands.push({ name, n, full, net, v });
    }
    const cap = g.cookies * S.godzMaxBankPct / 100;
    cands.sort((a, b) => b.v - a.v);
    if (!stack) {
      // Replace mode (or not known yet): only the last sale may count, so sell the single best pile.
      const best = cands.find(c => c.full <= cap);
      return best ? [best] : [];
    }
    // Stack mode: add piles one at a time while each addition still pays for itself.
    const chosen = [], sales = {};
    let spent = 0, netSum = 0, best = 0;
    for (const c of cands) {
      if (spent + c.full > cap) continue;
      const v = value(Object.assign({}, sales, { [c.name]: c.n }), netSum + c.net);
      if (v <= best) continue;
      chosen.push(c);
      sales[c.name] = c.n;
      spent += c.full;
      netSum += c.net;
      best = v;
    }
    return chosen.sort((a, b) => b.n - a.n);
  }

  // One-time check, outside combos: sell 1 cheap building, then 1 more, and see whether the
  // Devastation bonus added up (stack) or restarted (replace). Costs two cheap buildings to rebuy.
  function probeDevastation() {
    const g = G();
    if (S.devMode !== 'unknown' || devMult() > 1 || clickBuff().mult > 1) return;
    if (buffStats().score >= S.minScore) return;
    let pick = null;
    for (const name in g.Objects) {
      const o = g.Objects[name];
      if (!sellable(name) || o.amount < 3) continue;
      if (!pick || o.price < pick.price) pick = o;
    }
    if (!pick) return;
    sellBuilding(pick.name, 1);
    sellBuilding(pick.name, 1);
    lastAction = `Godzamok check: sold 2 ${pick.name} → sales ${S.devMode}`;
  }

  function tryGodzamok() {
    if (!S.godzamok || !godSlot()) return;
    probeDevastation();
    const cb = clickBuff();
    if (cb.mult < 10) { godzDone = false; return; }   // no Click Frenzy / Dragonflight running
    if (godzDone || cb.left < 2) return;
    godzDone = true;
    const plan = planGodzamok(cb);
    if (!plan.length) { godzLine = 'Godzamok: nothing worth selling'; return; }
    const sold = [];
    for (const c of plan) {
      const n = sellBuilding(c.name, c.n);
      if (n) sold.push(`${n} ${c.name}`);
      if (S.devMode !== 'stack') break;
    }
    godzLine = `Godzamok: sold ${sold.join(', ')} → Devastation ×${devMult().toFixed(1)}`;
    lastAction = godzLine;
  }

  function rebuyAll() {
    const names = Object.keys(S.rebuyMap).filter(k => S.rebuyMap[k] > 0);
    if (!S.rebuy || !names.length) return;
    const st = buffStats();
    if (st.click > 1 || st.score >= S.minScore) return;   // let the combo finish first

    const g = G();
    names.sort((a, b) => (a === 'Wizard tower' ? -1 : b === 'Wizard tower' ? 1 : g.Objects[a].price - g.Objects[b].price));
    const mode = g.buyMode;
    g.buyMode = 1;                                        // make sure buy() buys, not sells
    const bought = [];
    for (const name of names) {
      const o = g.Objects[name];
      const before = o.amount;
      o.buy(S.rebuyMap[name]);
      const n = o.amount - before;
      if (n > 0) {
        S.rebuyMap[name] -= n;
        bought.push(`${n} ${name}`);
      }
      if (S.rebuyMap[name] <= 0) delete S.rebuyMap[name];
    }
    g.buyMode = mode;
    if (bought.length) {
      save();
      lastAction = `rebought ${bought.join(', ')}`;
    }
  }

  // ---------- Autoclicker ----------
  // One bot click. With showClicks on, the click happens at the big cookie (so its numbers and
  // crumbs appear there) and the cookie gets a small bounce; the real mouse position is restored.
  function botClick() {
    const g = G();
    if (!S.showClicks) { g.ClickCookie(); return; }
    const mx = g.mouseX, my = g.mouseY;
    if (typeof g.cookieOriginX === 'number' && typeof g.cookieOriginY === 'number') {
      g.mouseX = g.cookieOriginX + (Math.random() - 0.5) * 60;
      g.mouseY = g.cookieOriginY + (Math.random() - 0.5) * 60;
    }
    try {
      g.ClickCookie();
    } finally {
      g.mouseX = mx;
      g.mouseY = my;
    }
    if (typeof g.BigCookieSize === 'number') g.BigCookieSize = Math.min(g.BigCookieSize, 0.96);
  }

  function endClickSession() {
    if (!clickSession) return;
    const secs = (Date.now() - clickSession.t0) / 1000;
    if (secs >= 1) {
      S.lastClicks = {
        tried: clickSession.tries / secs,
        got: (G().cookieClicks - clickSession.clicks0) / secs,
        secs,
      };
      save();
    }
    clickSession = null;
  }

  function updateClicker() {
    const want = S.enabled && S.autoClick && buffStats().click > 1;
    const rate = Math.max(1, Math.min(250, S.clicksPerSecond));
    if (clickTimer && (!want || rate !== clickRate)) {
      clearInterval(clickTimer);
      clickTimer = null;
      endClickSession();
    }
    if (want && !clickTimer) {
      clickRate = rate;
      clickSession = { t0: Date.now(), clicks0: G().cookieClicks, tries: 0 };
      clickTimer = setInterval(() => {
        if (clickSession) clickSession.tries++;
        botClick();
      }, 1000 / rate);
    }
  }

  function clickLine() {
    const fmt = c => `${Math.round(c.got)}/s registered of ${Math.round(c.tried)}/s tried`;
    if (clickSession) {
      const secs = (Date.now() - clickSession.t0) / 1000;
      if (secs >= 1) {
        return 'Clicking: ' + fmt({ tried: clickSession.tries / secs,
          got: (G().cookieClicks - clickSession.clicks0) / secs });
      }
      return 'Clicking…';
    }
    if (S.lastClicks) return `Last combo clicks: ${fmt(S.lastClicks)} over ${Math.round(S.lastClicks.secs)}s`;
    return 'No combo clicks measured yet';
  }

  // ---------- UI: section in the game's Options menu ----------
  function setEnabled(on) {
    S.enabled = on;
    save();
    lastAction = on ? 'turned on' : 'turned off';
    paintOptions();
    updateClicker();
  }

  const TOGGLES = [
    ['enabled', 'Bot', 'Master switch: turns everything below on or off.'],
    ['popGolden', 'Pop golden cookies', 'Click golden cookies as they appear.'],
    ['popWrath', 'Pop wrath cookies', 'Also click wrath cookies (can give Clot, Ruin, Cursed finger).'],
    ['autoClick', 'Autoclick', 'Click the big cookie during click buffs.'],
    ['showClicks', 'Show bot clicks', 'Bot clicks show their numbers on the big cookie and make it bounce.'],
    ['doubleCast', 'Double cast', 'Sell wizard towers after the first cast to afford a second.'],
    ['rebuy', 'Rebuy', 'Buy sold buildings back after the combo.'],
    ['useForecast', 'Cast forecast', 'Only cast Force the Hand of Fate when the predicted result is worth it.'],
    ['burnBadCasts', 'Skip bad casts', "Use up dud results with Haggler's Charm outside combos."],
    ['godzamok', 'Godzamok sales', 'With Godzamok slotted, sell cheap low-CpS buildings during click buffs.'],
  ];
  const NUMBERS = [
    ['clicksPerSecond', 'Clicks per second'],
    ['minScore', 'Min CpS combo ×'],
    ['minSecondsLeft', 'Min seconds left on buffs'],
    ['minTowers', 'Min wizard towers kept'],
    ['godzMaxBankPct', 'Godzamok max % of bank'],
    ['godzMaxSharePct', 'Godzamok: never sell a building making over this % of CpS'],
  ];

  function optionsHTML() {
    const toggles = TOGGLES.map(([k, name, desc]) =>
      `<div class="listing"><a class="smallFancyButton prefButton option" data-fthof-toggle="${k}" data-name="${name}"></a>` +
      `<label>(${desc})</label></div>`).join('');
    const numbers = NUMBERS.map(([k, name]) =>
      `<div class="listing"><input type="number" data-fthof-num="${k}" value="${S[k]}" ` +
      `style="width:70px;margin-right:6px;background:#111;color:#fff;border:1px solid #666;padding:2px 4px">` +
      `<label>${name}</label></div>`).join('');
    return `<div class="title">FtHoF Combo Bot</div>${toggles}${numbers}` +
      `<div class="listing"><div id="fthof-status" style="line-height:1.6;opacity:.9"></div></div>`;
  }

  function paintOptions() {
    for (const a of document.querySelectorAll('[data-fthof-toggle]')) {
      const on = !!S[a.dataset.fthofToggle];
      a.textContent = `${a.dataset.name} ${on ? 'ON' : 'OFF'}`;
      a.classList.toggle('off', !on);
    }
  }

  function injectOptions() {
    const g = G();
    const menu = document.getElementById('menu');
    if (g.onMenu !== 'prefs' || !menu || document.getElementById('fthof-options')) return;
    const sec = document.createElement('div');
    sec.className = 'subsection';
    sec.id = 'fthof-options';
    sec.innerHTML = optionsHTML();
    const first = menu.querySelector('.subsection');   // put the bot first so no scrolling is needed
    if (first) first.parentNode.insertBefore(sec, first); else menu.appendChild(sec);
    sec.addEventListener('click', e => {
      const a = e.target.closest('[data-fthof-toggle]');
      if (!a) return;
      const k = a.dataset.fthofToggle;
      if (typeof window.PlaySound === 'function') window.PlaySound('snd/tick.mp3');
      if (k === 'enabled') return setEnabled(!S.enabled);
      S[k] = !S[k];
      if (k === 'useForecast' && S.useForecast) forecastBroken = false;   // re-enable after a mismatch
      save();
      paintOptions();
    });
    sec.addEventListener('change', e => {
      const k = e.target.dataset.fthofNum;
      if (!k) return;
      const v = Number(e.target.value);
      if (Number.isFinite(v)) { S[k] = v; save(); } else e.target.value = S[k];
    });
    paintOptions();
    renderStatus();
  }

  // The game rebuilds the Options menu from scratch whenever it redraws it, so re-add our section each time.
  function hookMenu() {
    const g = G();
    if (g.__fthofMenuHooked || typeof g.UpdateMenu !== 'function') return;
    const orig = g.UpdateMenu;
    g.UpdateMenu = function () {
      const out = orig.apply(this, arguments);
      try { injectOptions(); } catch (e) { /* never break the game's menu */ }
      return out;
    };
    g.__fthofMenuHooked = true;
    if (g.onMenu === 'prefs') g.UpdateMenu();
  }

  function forecastLine() {
    if (!S.useForecast) return 'Forecast off';
    if (forecastBroken) return '<span style="color:#f88">Forecast was wrong – disabled. Re-tick to retry.</span>';
    if (!fc || !fc[0]) return 'Forecast unavailable';
    const mark = f => isGood(f) ? ' ✓' : '';
    return `Next: ${label(fc[0])}${mark(fc[0])} → ${label(fc[1])}${mark(fc[1])}` +
      (S.fcHits + S.fcMisses ? ` · ${S.fcHits}/${S.fcHits + S.fcMisses} correct` : '');
  }

  function godzStatus() {
    if (!S.godzamok) return 'Godzamok sales off';
    const slot = godSlot();
    if (!slot) return 'Godzamok not slotted';
    const mode = S.devMode === 'unknown' ? '' : ` · sales ${S.devMode}`;
    return (godzLine || `Godzamok ready (slot ${slot})`) + mode;
  }

  function renderStatus() {
    const el = document.getElementById('fthof-status');
    if (!el) return;
    const M = grimoire();
    const st = buffStats();
    let magicLine = 'Grimoire not unlocked';
    if (M) {
      const spell = M.spells['hand of fate'];
      const k = towersForSecondCast(spell, M.magicM - M.getSpellCost(spell));
      magicLine =
        `Magic ${Math.floor(M.magic)}/${Math.floor(M.magicM)} · cost ${M.getSpellCost(spell)}<br>` +
        `Towers ${WT().amount}` +
        (k === null ? ' · double cast not possible' : ` · #2 needs selling ${WT().amount - k}`) +
        (Object.keys(S.rebuyMap).length
          ? `<br>Waiting to rebuy ${Object.entries(S.rebuyMap).map(([k, v]) => `${v} ${k}`).join(', ')}` : '') +
        '<br>' + forecastLine();
    }
    el.innerHTML =
      `CpS combo ×${st.score >= 1000 ? st.score.toExponential(2) : Math.round(st.score)}` +
      (st.names.length ? ` (${st.names.join(', ')})` : '') +
      (st.click > 1 ? `<br>Click buff ×${Math.round(st.click)}` + (S.enabled && S.autoClick ? ' – autoclicking' : '') : '') + '<br>' +
      magicLine + '<br>' + godzStatus() + '<br>' + clickLine() + '<br>Last: ' + lastAction;
  }

  // ---------- Main loop ----------
  function tick() {
    const g = G();
    if (!g || !g.ready) return;
    hookMenu();
    if (S.enabled) popShimmers();
    fc = forecastOn() && grimoire() ? [forecast(0), forecast(1)] : null;
    if (S.enabled) {
      tryCombo();
      tryGodzamok();
      rebuyAll();
    }
    updateClicker();
    renderStatus();
  }

  if (window.__fthofBotLoaded) return;   // don't start twice
  window.__fthofBotLoaded = true;
  if (window.Game && Game.registerMod) {
    Game.registerMod('fthofbot', { init() { setInterval(tick, 200); } });
  } else {
    setInterval(tick, 200);
  }
})();

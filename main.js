// ==UserScript==
// @name         Cookie Clicker – FtHoF Double-Cast Combo Bot
// @namespace    https://example.local/
// @version      3.0
// @description  Forecasts Force the Hand of Fate, double-casts it (selling wizard towers) on CpS buff stacks, autoclicks at 100/s during click buffs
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
    minScore: 50,           // combined CpS multiplier needed (Frenzy ×7 × building special); click buffs don't count
    minSecondsLeft: 10,     // every CpS buff in the stack needs at least this long left
    doubleCast: true,       // sell wizard towers after cast #1 so cast #2 is affordable
    minTowers: 1,           // never sell below this many wizard towers
    rebuy: true,            // buy the sold towers back once the combo is over
    useForecast: true,      // only cast FtHoF when the predicted result is worth it
    burnBadCasts: true,     // when the next FtHoF is a dud, use it up with a cheap spell (outside combos)
    toRebuy: 0,             // towers sold and not yet bought back (internal)
    minimized: false,       // panel collapsed to its title bar
    magicClampsOnSell: false, // learned: game caps magic to the new max right after selling (internal)
    fcHits: 0,              // forecasts that matched the real cast (internal)
    fcMisses: 0,            // forecasts that didn't (internal)
  };
  const S = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}'));
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));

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
  let forecastBroken = false;   // set when a prediction doesn't match reality
  let fc = null;                // [next cast, the one after], refreshed every tick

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
    if (S.rebuy && S.toRebuy > 0) return;            // wait until towers are restored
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

    const sell = WT().amount - k;
    WT().sell(sell);
    S.toRebuy += sell;
    save();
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

  function rebuyTowers() {
    if (!S.rebuy || S.toRebuy <= 0) return;
    const st = buffStats();
    if (st.click > 1 || st.score >= S.minScore) return;   // let the combo finish first

    const g = G(), wt = WT();
    const before = wt.amount;
    const mode = g.buyMode;
    g.buyMode = 1;                                        // make sure buy() buys, not sells
    wt.buy(S.toRebuy);
    g.buyMode = mode;
    const bought = wt.amount - before;
    if (bought > 0) {
      S.toRebuy -= bought;
      save();
      lastAction = `rebought ${bought} towers`;
    }
  }

  // ---------- Autoclicker ----------
  function updateClicker() {
    const want = S.enabled && S.autoClick && buffStats().click > 1;
    const rate = Math.max(1, Math.min(250, S.clicksPerSecond));
    if (clickTimer && (!want || rate !== clickRate)) {
      clearInterval(clickTimer);
      clickTimer = null;
    }
    if (want && !clickTimer) {
      clickRate = rate;
      clickTimer = setInterval(() => G().ClickCookie(), 1000 / rate);
    }
  }

  // ---------- UI ----------
  function buildPanel() {
    const p = document.createElement('div');
    p.id = 'fthof-bot';
    Object.assign(p.style, {
      position: 'fixed', left: '8px', bottom: '8px', zIndex: 100000000,
      background: 'rgba(0,0,0,.8)', color: '#fff', font: '12px sans-serif',
      padding: '8px', borderRadius: '6px', minWidth: S.minimized ? '0' : '220px', lineHeight: '1.6',
    });
    const box = (k, label) =>
      `<label><input type="checkbox" data-k="${k}" ${S[k] ? 'checked' : ''}> ${label}</label><br>`;
    const num = (k, label) =>
      `${label} <input type="number" data-k="${k}" value="${S[k]}" style="width:55px"><br>`;
    p.innerHTML =
      `<div style="display:flex;align-items:center;gap:8px">` +
      `<b style="flex:1">FtHoF Double-Cast Bot</b>` +
      `<button id="fthof-min" title="Minimize" style="width:22px;height:20px;padding:0;border:none;` +
      `border-radius:3px;background:#555;color:#fff;cursor:pointer;font:bold 14px/20px sans-serif">` +
      `${S.minimized ? '+' : '–'}</button></div>` +
      `<div id="fthof-body" style="display:${S.minimized ? 'none' : 'block'}">` +
      box('enabled', 'Enabled') +
      box('popGolden', 'Pop golden cookies') +
      box('popWrath', 'Pop wrath cookies') +
      box('autoClick', 'Autoclick in click buffs') +
      box('doubleCast', 'Double cast (sell towers)') +
      box('rebuy', 'Rebuy towers after combo') +
      box('useForecast', 'Use cast forecast') +
      box('burnBadCasts', "Skip bad casts (Haggler's Charm)") +
      num('clicksPerSecond', 'Clicks/sec') +
      num('minScore', 'Min CpS combo ×') +
      num('minSecondsLeft', 'Min secs left') +
      num('minTowers', 'Min towers kept') +
      `<div id="fthof-status" style="opacity:.85;margin-top:4px"></div>` +
      `</div>`;
    p.addEventListener('change', e => {
      const k = e.target.dataset.k;
      if (!k) return;
      S[k] = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
      if (k === 'useForecast' && S.useForecast) forecastBroken = false;   // re-enable after a mismatch
      save();
    });
    p.querySelector('#fthof-min').addEventListener('click', () => {
      S.minimized = !S.minimized;
      p.querySelector('#fthof-body').style.display = S.minimized ? 'none' : 'block';
      const btn = p.querySelector('#fthof-min');
      btn.textContent = S.minimized ? '+' : '–';
      btn.title = S.minimized ? 'Expand' : 'Minimize';
      p.style.minWidth = S.minimized ? '0' : '220px';
      save();
    });
    document.body.appendChild(p);
  }

  function forecastLine() {
    if (!S.useForecast) return 'Forecast off';
    if (forecastBroken) return '<span style="color:#f88">Forecast was wrong – disabled. Re-tick to retry.</span>';
    if (!fc || !fc[0]) return 'Forecast unavailable';
    const mark = f => isGood(f) ? ' ✓' : '';
    return `Next: ${label(fc[0])}${mark(fc[0])} → ${label(fc[1])}${mark(fc[1])}` +
      (S.fcHits + S.fcMisses ? ` · ${S.fcHits}/${S.fcHits + S.fcMisses} correct` : '');
  }

  function renderStatus() {
    const el = document.getElementById('fthof-status');
    if (!el || S.minimized) return;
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
        (S.toRebuy > 0 ? `<br>Waiting to rebuy ${S.toRebuy} towers` : '') +
        '<br>' + forecastLine();
    }
    el.innerHTML =
      `CpS combo ×${st.score >= 1000 ? st.score.toExponential(2) : Math.round(st.score)}` +
      (st.names.length ? ` (${st.names.join(', ')})` : '') +
      (st.click > 1 ? `<br>Click buff ×${Math.round(st.click)} – autoclicking` : '') + '<br>' +
      magicLine + '<br>Last: ' + lastAction;
  }

  // ---------- Main loop ----------
  function tick() {
    const g = G();
    if (!g || !g.ready) return;
    if (!document.getElementById('fthof-bot')) buildPanel();
    if (S.enabled) popShimmers();
    fc = forecastOn() && grimoire() ? [forecast(0), forecast(1)] : null;
    if (S.enabled) {
      tryCombo();
      rebuyTowers();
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

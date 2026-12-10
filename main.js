// ==UserScript==
// @name         Cookie Clicker – FtHoF Double-Cast Combo Bot
// @namespace    https://example.local/
// @version      2.3
// @description  Pops golden cookies, double-casts Force the Hand of Fate (selling wizard towers) on buff stacks, autoclicks at 100/s during click buffs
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
    minScore: 50,           // combined CpS×click multiplier needed (Frenzy ×7 × building special)
    minSecondsLeft: 10,     // every multiplying buff needs at least this long left
    doubleCast: true,       // sell wizard towers after cast #1 so cast #2 is affordable
    minTowers: 1,           // never sell below this many wizard towers
    rebuy: true,            // buy the sold towers back once the combo is over
    toRebuy: 0,             // towers sold and not yet bought back (internal)
    minimized: false,       // panel collapsed to its title bar
    magicClampsOnSell: false, // learned: game caps magic to the new max right after selling (internal)
  };
  const S = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}'));
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));

  let lastAction = 'waiting for game…';
  let clickTimer = null;
  let clickRate = 0;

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

  function buffStats() {
    const g = G();
    let cps = 1, click = 1, minLeft = Infinity;
    const names = [];
    for (const name in g.buffs) {
      const b = g.buffs[name];
      const mC = typeof b.multCpS === 'number' && b.multCpS > 0 ? b.multCpS : 1;
      const mK = typeof b.multClick === 'number' && b.multClick > 0 ? b.multClick : 1;
      if (mC > 1 || mK > 1) {
        cps *= mC;
        click *= mK;
        minLeft = Math.min(minLeft, b.time / g.fps);
        names.push(name);
      }
    }
    return { cps, click, score: cps * click, minLeft, names };
  }

  function popShimmers() {
    if (!S.popGolden) return;
    for (const s of G().shimmers.slice()) {
      if (s.type !== 'golden') continue;
      if (s.wrath && !S.popWrath) continue;
      s.pop();
    }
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

  // ---------- Casting ----------
  function tryCombo() {
    const M = grimoire();
    if (!M) return;
    if (S.rebuy && S.toRebuy > 0) return;            // wait until towers are restored
    if (G().hasBuff('Magic inept')) return;          // 5× backfire chance – skip
    if (M.magic < M.magicM - 0.001) return;          // wait for full magic

    const st = buffStats();
    if (st.score < S.minScore || st.minLeft < S.minSecondsLeft) return;

    const spell = M.spells['hand of fate'];
    M.castSpell(spell);
    popShimmers();
    lastAction = `cast #1 at ×${Math.round(st.score)}`;

    if (!S.doubleCast) return;

    const k = towersForSecondCast(spell, M.magic);
    if (k === null) { lastAction += ' – not enough magic for #2'; return; }

    const sell = WT().amount - k;
    WT().sell(sell);
    S.toRebuy += sell;
    save();
    if (typeof M.computeMagicM === 'function') M.computeMagicM();

    if (M.magic >= M.getSpellCost(spell)) {
      M.castSpell(spell);
      popShimmers();
      lastAction = `double cast (sold ${sell} towers)`;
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
      num('clicksPerSecond', 'Clicks/sec') +
      num('minScore', 'Min combo ×') +
      num('minSecondsLeft', 'Min secs left') +
      num('minTowers', 'Min towers kept') +
      `<div id="fthof-status" style="opacity:.85;margin-top:4px"></div>` +
      `</div>`;
    p.querySelector('#fthof-min').addEventListener('click', () => {
      S.minimized = !S.minimized;
      p.querySelector('#fthof-body').style.display = S.minimized ? 'none' : 'block';
      const btn = p.querySelector('#fthof-min');
      btn.textContent = S.minimized ? '+' : '–';
      btn.title = S.minimized ? 'Expand' : 'Minimize';
      p.style.minWidth = S.minimized ? '0' : '220px';
      save();
    });
    p.addEventListener('change', e => {
      const k = e.target.dataset.k;
      if (!k) return;
      S[k] = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
      save();
    });
    document.body.appendChild(p);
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
        (S.toRebuy > 0 ? `<br>Waiting to rebuy ${S.toRebuy} towers` : '');
    }
    el.innerHTML =
      `Combo ×${st.score >= 1000 ? st.score.toExponential(2) : Math.round(st.score)}` +
      (st.names.length ? ` (${st.names.join(', ')})` : '') + '<br>' +
      magicLine + '<br>Last: ' + lastAction;
  }

  // ---------- Main loop ----------
  function tick() {
    const g = G();
    if (!g || !g.ready) return;
    if (!document.getElementById('fthof-bot')) buildPanel();
    if (S.enabled) {
      popShimmers();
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

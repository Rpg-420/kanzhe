/* Kanzhe mobile UI prototype — standalone router + interactions (not connected to app code) */
(() => {
  'use strict';

  const FRAGMENTS = [
    'screens/start.html',
    'screens/main-home.html',
    'screens/main-lib.html',
    'screens/content.html',
    'screens/player.html',
    'screens/account.html',
    'screens/extras.html',
  ];

  const NO_DOCK = new Set(['setup', 'auth', 'otp', 'player', 'car']);
  const TABS = ['home', 'explore', 'library', 'podcasts', 'profile'];

  const viewport = document.getElementById('viewport');
  const phone = document.getElementById('phone');
  const sheetLayer = document.getElementById('sheetLayer');
  const toastEl = document.getElementById('toast');

  const TRACKS = [
    { title: 'تنهایی', artist: 'بند و', album: 'آلبوم تنهایی', year: '۱۴۰۴', g: 'g1', amb: '#e11d48', dur: 228, pct: 56 },
    { title: 'باران', artist: 'بند و', album: 'آلبوم تنهایی', year: '۱۴۰۴', g: 'g3', amb: '#4f46e5', dur: 192, pct: 28 },
    { title: 'کوچه‌های خیس', artist: 'سینا', album: 'تک‌آهنگ', year: '۱۴۰۳', g: 'g4', amb: '#d97706', dur: 245, pct: 42 },
    { title: 'دریا', artist: 'مریم اسدی', album: 'آلبوم دریا', year: '۱۴۰۴', g: 'g7', amb: '#0284c7', dur: 241, pct: 64 },
    { title: 'شب‌گرد', artist: 'بند و', album: 'آلبوم شب‌گرد', year: '۱۴۰۱', g: 'g2', amb: '#9333ea', dur: 262, pct: 19 },
  ];

  const EQ_PRESETS = {
    flat: [0, 0, 0, 0, 0],
    pop: [4, 2, 0, -1, 3],
    rock: [5, 2, -1, 3, 5],
    jazz: [3, 1, 2, 2, 4],
    classic: [2, 1, 0, 2, 3],
    bass: [8, 5, 1, -1, 0],
  };

  const screens = new Map();
  const trail = [];
  let current = null;
  let toastTimer = 0;
  let isPlaying = true;
  let trackIdx = 0;
  let currentPct = TRACKS[0].pct;
  let wfBars = [];
  let wfScrubbing = false;

  const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
  const faDigits = (value) => String(value).replace(/\d/g, (d) => FA_DIGITS[+d]);
  const faTime = (sec) => {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${faDigits(m)}:${faDigits(String(r).padStart(2, '0'))}`;
  };
  const faSigned = (value) => {
    const n = Number(value);
    if (n === 0) return '۰';
    return (n > 0 ? '+' : '−') + faDigits(Math.abs(n));
  };

  /* ---------- Toast ---------- */
  function showToast(message) {
    if (!message) return;
    toastEl.querySelector('span').textContent = message;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2200);
  }

  /* ---------- Sheets ---------- */
  function openSheet(id) {
    const target = document.getElementById(id);
    if (!target || !sheetLayer.contains(target)) return;
    sheetLayer.querySelectorAll('.sheet').forEach((sheet) => {
      sheet.hidden = sheet !== target;
    });
    sheetLayer.classList.add('is-open');
    sheetLayer.setAttribute('aria-hidden', 'false');
  }

  function closeSheet() {
    if (!sheetLayer.classList.contains('is-open')) return;
    sheetLayer.classList.remove('is-open');
    sheetLayer.setAttribute('aria-hidden', 'true');
    setTimeout(() => {
      if (!sheetLayer.classList.contains('is-open')) {
        sheetLayer.querySelectorAll('.sheet').forEach((sheet) => {
          sheet.hidden = true;
        });
      }
    }, 260);
  }

  /* ---------- Router ---------- */
  function setMapState(id) {
    document.querySelectorAll('.map-btn').forEach((btn) => {
      btn.classList.toggle('is-on', btn.dataset.go === id);
    });
  }

  function navigate(id, { push = true } = {}) {
    const target = screens.get(id);
    if (!target) return;
    if (current !== id) {
      if (push && current) trail.push(current);
      if (current) screens.get(current).hidden = true;
      current = id;
      target.hidden = false;
      // restart entrance animation
      target.style.animation = 'none';
      void target.offsetWidth;
      target.style.animation = '';
      viewport.scrollTop = 0;
    }
    phone.classList.toggle('no-dock', NO_DOCK.has(id));
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.classList.toggle('is-on', tab.dataset.tab === id);
    });
    setMapState(id);
    closeSheet();
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    const title = target.dataset.title;
    document.title = title ? `${title} — نمونهٔ موبایل کانژه` : 'نمونهٔ موبایل کانژه';
  }

  function goBack() {
    const prev = trail.pop();
    if (prev && screens.has(prev)) navigate(prev, { push: false });
    else navigate(TABS.includes(current) ? 'home' : 'home', { push: false });
  }

  /* ---------- Playback & likes ---------- */
  function setIcon(button, symbol) {
    const use = button && button.querySelector('svg use');
    if (use) use.setAttribute('href', symbol);
  }

  function buildWaveformPeaks(seedIndex, count = 44) {
    let h = (seedIndex + 1) * 2654435761;
    const peaks = [];
    for (let i = 0; i < count; i++) {
      h = Math.imul(h ^ (h >>> 15), 2246822507);
      const r = ((h >>> 0) % 100) / 100;
      const env = 0.35 + 0.65 * Math.sin((i / (count - 1)) * Math.PI);
      peaks.push(Math.round((0.2 + r * 0.8 * env) * 100));
    }
    return peaks;
  }

  function renderWaveform(forceRebuild = false) {
    const wf = document.getElementById('waveform');
    if (!wf) return;
    if (forceRebuild || wfBars.length === 0) {
      const peaks = buildWaveformPeaks(trackIdx);
      wf.replaceChildren();
      wfBars = peaks.map((p, i) => {
        const bar = document.createElement('span');
        bar.className = 'wf-bar';
        bar.style.height = `${Math.max(18, Math.min(100, p))}%`;
        if (i >= 21 && i <= 29) bar.classList.add('is-hot');
        wf.appendChild(bar);
        return bar;
      });
    }
    const headIdx = Math.min(wfBars.length - 1, Math.max(0, Math.round((currentPct / 100) * (wfBars.length - 1))));
    wfBars.forEach((bar, i) => {
      bar.classList.toggle('is-played', i < headIdx);
      bar.classList.toggle('is-head', i === headIdx);
    });
    wf.setAttribute('aria-valuenow', String(Math.round(currentPct)));
  }

  function updateProgressUI() {
    const t = TRACKS[trackIdx];
    const elSec = (currentPct / 100) * t.dur;
    const remSec = t.dur - elSec;
    const miniProg = document.getElementById('miniProgressBar');
    const carProg = document.getElementById('carProgressBar');
    const pEl = document.getElementById('playerElapsed');
    const pRem = document.getElementById('playerRemain');
    if (miniProg) miniProg.style.width = `${currentPct}%`;
    if (carProg) carProg.style.width = `${currentPct}%`;
    if (pEl) pEl.textContent = faTime(elSec);
    if (pRem) pRem.textContent = `−${faTime(remSec)}`;
    renderWaveform(false);
  }

  function renderTrack() {
    const t = TRACKS[trackIdx];
    phone.style.setProperty('--amb', t.amb);
    phone.classList.toggle('is-paused', !isPlaying);

    const miniTitle = document.getElementById('miniTitle');
    const miniSub = document.getElementById('miniSub');
    const miniArt = document.getElementById('miniArt');
    if (miniTitle) miniTitle.textContent = t.title;
    if (miniSub) miniSub.textContent = `${t.artist} · ${isPlaying ? 'در حال پخش' : 'متوقف'}`;
    if (miniArt) miniArt.className = `mini-art art ${t.g}`;

    const pTitle = document.getElementById('playerTitle');
    const pSub = document.getElementById('playerSub');
    const pSource = document.getElementById('playerSource');
    const pArt = document.getElementById('playerArt');
    const vLabel = document.getElementById('vinylLabel');
    const vDisc = document.getElementById('vinylDisc');
    const arm = document.getElementById('tonearm');
    const pYear = document.getElementById('playerYear');
    if (pTitle) pTitle.textContent = t.title;
    if (pSub) pSub.textContent = `${t.artist} · ${t.album}`;
    if (pSource) pSource.textContent = `در حال پخش از «${t.album.replace(/^آلبوم\s+/, '')}»`;
    if (pArt) pArt.className = `art player-art ${t.g}`;
    if (vLabel) vLabel.className = `vinyl-label art ${t.g}`;
    if (vDisc) vDisc.classList.toggle('is-spinning', isPlaying);
    if (arm) arm.classList.toggle('is-playing', isPlaying);
    if (pYear) pYear.textContent = t.year;

    const cArt = document.getElementById('carArt');
    const cTitle = document.getElementById('carTitle');
    const cSub = document.getElementById('carSub');
    if (cArt) cArt.className = `art car-art ${t.g}`;
    if (cTitle) cTitle.textContent = t.title;
    if (cSub) cSub.textContent = `${t.artist} · ${t.album}`;

    renderWaveform(true);
    updateProgressUI();
  }

  function stepTrack(delta) {
    trackIdx = (trackIdx + delta + TRACKS.length) % TRACKS.length;
    currentPct = TRACKS[trackIdx].pct;
    isPlaying = true;
    document.querySelectorAll('.mini-btn.play, #scr-player .play-xl, #scr-car .car-play').forEach((btn) => setIcon(btn, '#i-pause'));
    renderTrack();
    showToast(`پخش «${TRACKS[trackIdx].title}» — ${TRACKS[trackIdx].artist}`);
  }

  function togglePlay(button) {
    isPlaying = !isPlaying;
    const symbol = isPlaying ? '#i-pause' : '#i-play';
    document.querySelectorAll('.mini-btn.play, #scr-player .play-xl, #scr-car .car-play').forEach((btn) => setIcon(btn, symbol));
    const isTransport = button.matches('.mini-btn, .play-xl, .car-play');
    if (!isTransport) {
      setIcon(button, symbol);
      const use = button.querySelector('svg use');
      if (use) button.dataset.playIcon = symbol;
    }
    renderTrack();
    showToast(isPlaying ? 'پخش ادامه پیدا کرد.' : 'پخش متوقف شد.');
  }

  function toggleLike(button, silent) {
    const on = button.classList.toggle('is-on');
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    // keep mini-player heart and player heart loosely in sync
    if (!button.closest('.mini') && !button.closest('#scr-player')) {
      document.querySelectorAll('.mini [data-like]').forEach((b) => b.classList.toggle('is-on', on));
    }
    if (!silent) showToast(on ? 'به پسندیده‌ها اضافه شد.' : 'از پسندیده‌ها حذف شد.');
  }

  /* ---------- Library tabs ---------- */
  function switchLibTab(button) {
    const wrap = button.closest('.screen');
    if (!wrap) return;
    wrap.querySelectorAll('[data-lib-tab]').forEach((b) => b.classList.toggle('is-on', b === button));
    wrap.querySelectorAll('[data-lib-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.libPanel !== button.dataset.libTab;
    });
    viewport.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- Settings helpers ---------- */
  function toggleSwitch(sw) {
    const on = sw.classList.toggle('is-on');
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
  }

  function applyTheme(theme) {
    if (!theme) return;
    phone.dataset.theme = theme;
  }

  function renderEqCurve() {
    const inputs = [...document.querySelectorAll('#sheet-eq [data-eq]')];
    if (inputs.length === 0) return;
    const vals = inputs.map((el) => Number(el.value));
    const xs = [18, 89, 160, 231, 302];
    const pts = vals.map((v, i) => ({ x: xs[i], y: 46 - (v / 12) * 34 }));
    let line = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const cx = (pts[i].x + pts[i + 1].x) / 2;
      line += ` C ${cx} ${pts[i].y}, ${cx} ${pts[i + 1].y}, ${pts[i + 1].x} ${pts[i + 1].y}`;
    }
    const linePath = document.getElementById('eqLinePath');
    const areaPath = document.getElementById('eqAreaPath');
    const dots = document.getElementById('eqDots');
    if (linePath) linePath.setAttribute('d', line);
    if (areaPath) areaPath.setAttribute('d', `${line} L ${pts[pts.length - 1].x} 92 L ${pts[0].x} 92 Z`);
    if (dots) {
      dots.innerHTML = pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4.2" fill="#fff" stroke="#e11d48" stroke-width="2.2"/>`).join('');
    }
    inputs.forEach((el) => {
      const fader = el.closest('.eq-fader');
      const label = fader && fader.querySelector('.eq-val');
      if (label) label.textContent = faSigned(el.value);
    });
  }

  function updateEqLabel() {
    renderEqCurve();
  }

  function openPosterModal(lineText) {
    const modal = document.getElementById('posterModal');
    const card = document.getElementById('posterCard');
    const quote = document.getElementById('posterQuote');
    const title = document.getElementById('posterTitle');
    const artist = document.getElementById('posterArtist');
    if (!modal || !card) return;
    const t = TRACKS[trackIdx];
    card.className = `poster-card art ${t.g}`;
    if (quote) quote.textContent = lineText;
    if (title) title.textContent = t.title;
    if (artist) artist.textContent = `${t.artist} · ${t.album}`;
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
  }

  function closePosterModal() {
    const modal = document.getElementById('posterModal');
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
  }

  function scrubWaveformFromClientX(clientX) {
    const wf = document.getElementById('waveform');
    if (!wf) return;
    const rect = wf.getBoundingClientRect();
    if (!rect.width) return;
    currentPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    updateProgressUI();
  }

  /* ---------- Fake QR (demo only) ---------- */
  function buildQr(el) {
    const n = 21;
    const seedStr = el.dataset.qr || 'kanzhe-2fa-demo';
    let h = 2166136261;
    for (let i = 0; i < seedStr.length; i++) {
      h ^= seedStr.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const rnd = () => {
      h += 0x6d2b79f5;
      let t = Math.imul(h ^ (h >>> 15), 1 | h);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    let dark = '';
    let light = '';
    const finder = (r, c) => {
      // 7x7 outer + 3x3 center, with white ring between
      const ring = (rr, cc, size) => `M${cc} ${rr}h${size}v${size}h${-size}z`;
      dark += ring(r, c, 7) + ring(r + 2, c + 2, 3);
      light += ring(r + 1, c + 1, 5);
      return '';
    };
    // clear separators + finders
    light += `M0 0h8v8h-8zM${n - 8} 0h8v8h-8zM0 ${n - 8}h8v8h-8z`;
    finder(0, 0);
    finder(0, n - 7);
    finder(n - 7, 0);
    // data modules
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const inFinderBox = (r < 8 && c < 8) || (r < 8 && c >= n - 8) || (r >= n - 8 && c < 8);
        if (inFinderBox) continue;
        // timing patterns
        if (r === 6 || c === 6) {
          if ((r + c) % 2 === 0) dark += `M${c} ${r}h1v1h-1z`;
          continue;
        }
        if (rnd() > 0.52) dark += `M${c} ${r}h1v1h-1z`;
      }
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'کد QR نمونه برای ورود دومرحله‌ای');
    svg.innerHTML =
      `<rect width="${n}" height="${n}" fill="#ffffff"/>` +
      `<path d="${light}" fill="#ffffff"/>` +
      `<path d="${dark}" fill="#0b0d10"/>`;
    el.replaceChildren(svg);
  }

  /* ---------- OTP inputs ---------- */
  function bindOtpRow(row) {
    const inputs = [...row.querySelectorAll('.otp-input')];
    inputs.forEach((input, index) => {
      input.addEventListener('input', () => {
        const raw = input.value.replace(/[^0-9۰-۹]/g, '');
        const latin = raw.replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
        input.value = latin.slice(-1);
        if (input.value && index < inputs.length - 1) inputs[index + 1].focus();
        const form = row.closest('form');
        const submit = form && form.querySelector('button[type="submit"]');
        if (submit) submit.disabled = inputs.some((i) => !i.value);
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace' && !input.value && index > 0) {
          inputs[index - 1].focus();
          inputs[index - 1].value = '';
        }
        if (event.key === 'ArrowLeft' && index < inputs.length - 1) inputs[index + 1].focus();
        if (event.key === 'ArrowRight' && index > 0) inputs[index - 1].focus();
      });
      input.addEventListener('paste', (event) => {
        const text = (event.clipboardData || window.clipboardData).getData('text') || '';
        const digits = text.replace(/[^0-9۰-۹]/g, '').replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
        if (!digits) return;
        event.preventDefault();
        digits.slice(0, inputs.length).split('').forEach((d, i) => {
          inputs[i].value = d;
        });
        const next = Math.min(digits.length, inputs.length - 1);
        inputs[next].focus();
        inputs[inputs.length - 1].dispatchEvent(new Event('input'));
      });
    });
    const submit = row.closest('form') && row.closest('form').querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
  }

  /* ---------- Copy helper ---------- */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) {
      /* fall through */
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (err) {
      return false;
    }
  }

  /* ---------- Interactions (delegated) ---------- */
  function onClick(event) {
    const origin = event.target instanceof Element ? event.target : null;
    if (!origin) return;

    // close sheet
    if (origin.closest('[data-close-sheet]')) {
      closeSheet();
      return;
    }

    // close poster lyrics modal
    if (origin.closest('#posterClose') || origin === document.getElementById('posterModal')) {
      closePosterModal();
      return;
    }
    if (origin.closest('#posterShareBtn')) {
      closePosterModal();
      showToast('کارت پوستری آمادهٔ اشتراک در استوری شد.');
      return;
    }

    // player Cover / Vinyl mode switch
    const pmBtn = origin.closest('[data-player-mode]');
    if (pmBtn) {
      const scr = document.getElementById('scr-player');
      const mode = pmBtn.dataset.playerMode;
      if (scr && mode) {
        scr.dataset.mode = mode;
        scr.querySelectorAll('[data-player-mode]').forEach((b) => b.classList.toggle('is-on', b === pmBtn));
      }
      return;
    }

    // clickable lyric line -> Poster Lyrics modal
    const lyricLine = origin.closest('.lyric-line');
    if (lyricLine) {
      openPosterModal(lyricLine.textContent.trim());
      return;
    }

    // EQ preset buttons
    const eqPresetBtn = origin.closest('[data-eq-presets] [data-preset]');
    if (eqPresetBtn) {
      const preset = EQ_PRESETS[eqPresetBtn.dataset.preset];
      if (preset) {
        eqPresetBtn.parentElement.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('is-on', b === eqPresetBtn));
        document.querySelectorAll('#sheet-eq [data-eq]').forEach((input, i) => {
          input.value = String(preset[i] ?? 0);
        });
        renderEqCurve();
      }
      return;
    }

    // EQ FX pills
    const eqFx = origin.closest('[data-eq-fx]');
    if (eqFx) {
      const on = eqFx.classList.toggle('is-on');
      const label = eqFx.textContent.trim();
      showToast(`${label} ${on ? 'فعال' : 'غیرفعال'} شد.`);
      return;
    }

    // Connected devices switcher
    const devRow = origin.closest('[data-devices] .dev-row');
    if (devRow) {
      const devName = devRow.dataset.dev || 'این گوشی';
      devRow.parentElement.querySelectorAll('.dev-row').forEach((r) => {
        const active = r === devRow;
        r.classList.toggle('is-on', active);
        const existingWave = r.querySelector('.dev-wave');
        if (active && !existingWave) {
          const wave = document.createElement('span');
          wave.className = 'dev-wave';
          wave.setAttribute('aria-hidden', 'true');
          wave.innerHTML = '<i></i><i></i><i></i>';
          r.appendChild(wave);
        } else if (!active && existingWave) {
          existingWave.remove();
        }
      });
      const pill = document.getElementById('activeDevicePill');
      const sDev = document.getElementById('settingsDevice');
      if (pill) pill.textContent = devName;
      if (sDev) sDev.textContent = devName;
      showToast(`خروجی صدا به «${devName}» منتقل شد.`);
      return;
    }

    // open sheet
    const sheetTrigger = origin.closest('[data-sheet]');
    if (sheetTrigger) {
      openSheet(sheetTrigger.dataset.sheet);
      return;
    }

    // chips / seg / timer / eq presets (single-select inside [data-chips])
    const chipWrap = origin.closest('[data-chips]');
    if (chipWrap) {
      const chipBtn = origin.closest('button');
      if (chipBtn && chipBtn.parentElement === chipWrap) {
        [...chipWrap.children].forEach((child) => {
          if (child.tagName === 'BUTTON') child.classList.toggle('is-on', child === chipBtn);
        });
        if (chipBtn.dataset.setTheme) applyTheme(chipBtn.dataset.setTheme);
        if (chipBtn.closest('#sheet-timer') && chipBtn.hasAttribute('data-timer-off')) {
          showToast('تایمر خواب خاموش شد.');
        }
        return;
      }
    }

    // like
    const likeBtn = origin.closest('[data-like]');
    if (likeBtn) {
      toggleLike(likeBtn);
      return;
    }

    // prev / next track (mini-player & full player)
    const prevBtn = origin.closest('[data-prev]');
    if (prevBtn) {
      stepTrack(-1);
      return;
    }
    const nextBtn = origin.closest('[data-next]');
    if (nextBtn) {
      stepTrack(1);
      return;
    }

    // playback
    const playBtn = origin.closest('[data-play-toggle]');
    if (playBtn) {
      togglePlay(playBtn);
      return;
    }

    // lyrics toggle in player
    const lyricsBtn = origin.closest('[data-lyrics-toggle]');
    if (lyricsBtn) {
      const panel = document.getElementById('lyricsPanel');
      if (panel) {
        const open = panel.classList.toggle('is-open');
        lyricsBtn.classList.toggle('is-on', open);
        setTimeout(() => panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 30);
      }
      return;
    }

    // fullscreen transport toggles (shuffle / repeat)
    const toggleBtn = origin.closest('[data-toggle-on]');
    if (toggleBtn) {
      const on = toggleBtn.classList.toggle('is-on');
      showToast(on ? 'فعال شد.' : 'غیرفعال شد.');
      return;
    }

    // tabs
    const tabBtn = origin.closest('[data-tab]');
    if (tabBtn) {
      trail.length = 0;
      navigate(tabBtn.dataset.tab, { push: false });
      return;
    }

    // follow button
    const followBtn = origin.closest('[data-follow]');
    if (followBtn) {
      const on = followBtn.classList.toggle('is-on');
      const label = followBtn.querySelector('[data-follow-label]');
      if (label) label.textContent = on ? 'دنبال می‌کنی' : 'دنبال کردن';
      const use = followBtn.querySelector('svg use');
      if (use) use.setAttribute('href', on ? '#i-check' : '#i-plus');
      showToast(on ? 'دنبال شد.' : 'از دنبال‌شده‌ها حذف شد.');
      return;
    }

    // library segmented tabs
    const libTab = origin.closest('[data-lib-tab]');
    if (libTab) {
      switchLibTab(libTab);
      return;
    }

    // 2FA switcher
    const tfaSwitch = origin.closest('[data-toggle-2fa]');
    if (tfaSwitch) {
      const setup = document.getElementById('tfaSetup');
      const offText = document.getElementById('tfaOffText');
      const badge = tfaSwitch.closest('.card') && tfaSwitch.closest('.card').previousElementSibling;
      const enable = !tfaSwitch.classList.contains('is-on');
      tfaSwitch.classList.toggle('is-on', enable);
      tfaSwitch.setAttribute('aria-checked', enable ? 'true' : 'false');
      if (setup) setup.classList.toggle('hidden', !enable);
      if (offText) offText.classList.toggle('hidden', enable);
      if (badge && badge.classList.contains('status-grid')) {
        const mini = [...badge.querySelectorAll('.status-mini')].find((m) => m.textContent.includes('دومرحله'));
        if (mini) {
          mini.classList.toggle('on', enable);
          const small = mini.querySelector('small');
          if (small) small.textContent = enable ? 'روشن' : 'خاموش';
        }
      }
      if (!enable) showToast('ورود دومرحله‌ای خاموش شد.');
      return;
    }

    // 2FA confirm code
    const tfaConfirm = origin.closest('[data-tfa-confirm]');
    if (tfaConfirm) {
      const codeInput = document.querySelector('[data-tfa-code]');
      const code = codeInput ? codeInput.value.replace(/\D/g, '') : '';
      if (code.length < 6) {
        showToast('کد ۶ رقمی را کامل وارد کن.');
        if (codeInput) codeInput.focus();
        return;
      }
      showToast('ورود دومرحله‌ای فعال شد.');
      const setup = document.getElementById('tfaSetup');
      if (setup) setup.classList.add('hidden');
      const offText = document.getElementById('tfaOffText');
      if (offText) {
        offText.classList.remove('hidden');
        offText.textContent = 'ورود دومرحله‌ای فعال است. برای ورود روی دستگاه‌های جدید کد ۶ رقمی خواسته می‌شود.';
      }
      return;
    }

    // copy buttons
    const copyBtn = origin.closest('[data-copy]');
    if (copyBtn) {
      const row = copyBtn.closest('.copy-row');
      const codeEl = row && row.querySelector('[data-copy-code]');
      const text = codeEl ? codeEl.textContent.trim() : '';
      copyText(text).then((ok) => showToast(ok ? 'کلید کپی شد.' : 'کپی نشد؛ کلید را دستی انتخاب کن.'));
      return;
    }

    // notifications read
    const readBtn = origin.closest('[data-read]');
    if (readBtn) {
      if (readBtn.classList.contains('unread')) {
        readBtn.classList.remove('unread');
        updateUnreadCount();
      }
      return;
    }
    const readAll = origin.closest('[data-read-all]');
    if (readAll) {
      document.querySelectorAll('.notif-item.unread').forEach((item) => item.classList.remove('unread'));
      updateUnreadCount();
      showToast('همهٔ اعلان‌ها خوانده شدند.');
      return;
    }

    // explicit toast
    const toastTrigger = origin.closest('[data-toast]');
    if (toastTrigger) {
      showToast(toastTrigger.dataset.toast);
      return;
    }

    // switches
    const sw = origin.closest('.switch');
    if (sw) {
      toggleSwitch(sw);
      return;
    }

    // placeholder anchors
    const anchor = origin.closest('a[href="#"]');
    if (anchor) {
      event.preventDefault();
      return;
    }

    // back
    const backBtn = origin.closest('[data-back]');
    if (backBtn) {
      goBack();
      return;
    }

    // navigation
    const goBtn = origin.closest('[data-go]');
    if (goBtn) {
      navigate(goBtn.dataset.go);
      return;
    }
  }

  function updateUnreadCount() {
    const count = document.querySelectorAll('.notif-item.unread').length;
    const sub = document.querySelector('#scr-notifications .s-head small');
    if (sub) sub.textContent = count ? `${faDigits(count)} اعلان ناخوانده` : 'همه خوانده شده‌اند';
    const rowSmall = document.querySelector('#scr-settings [data-go="notifications"] small');
    if (rowSmall) rowSmall.textContent = count ? `${faDigits(count)} اعلان ناخوانده` : 'اعلانی نداری';
  }

  function onInput(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches('[data-eq]')) {
      document.querySelectorAll('[data-eq-presets] [data-preset]').forEach((b) => b.classList.remove('is-on'));
      updateEqLabel(target);
      return;
    }
    if (target.id === 'devVol') {
      const valEl = document.getElementById('devVolVal');
      if (valEl) valEl.textContent = `${faDigits(target.value)}٪`;
    }
  }

  function onSubmit(event) {
    const form = event.target;
    if (!(form instanceof Element)) return;

    if (form.hasAttribute('data-auth-form')) {
      event.preventDefault();
      trail.length = 0;
      navigate('home', { push: false });
      showToast('خوش آمدی، احمد!');
      return;
    }

    if (form.hasAttribute('data-otp-form')) {
      event.preventDefault();
      trail.length = 0;
      navigate('home', { push: false });
      showToast('شمارهٔ موبایل تأیید شد.');
      return;
    }

    if (form.hasAttribute('data-save-form')) {
      event.preventDefault();
      showToast(form.dataset.saveForm || 'ذخیره شد.');
      return;
    }

    if (form.hasAttribute('data-chat-form')) {
      event.preventDefault();
      const input = form.querySelector('input');
      const text = input ? input.value.trim() : '';
      if (!text) {
        if (input) input.focus();
        return;
      }
      const screen = form.closest('.screen');
      const list = screen && screen.querySelector('.chat-list');
      if (list) {
        const msg = document.createElement('div');
        msg.className = 'chat-msg';
        const ava = document.createElement('span');
        ava.className = 'member-ava';
        ava.style.background = 'linear-gradient(135deg,#e11d48,#7c3aed)';
        ava.textContent = 'ا';
        const bubble = document.createElement('div');
        bubble.className = 'chat-bubble self';
        const author = document.createElement('b');
        author.textContent = 'احمد (تو)';
        bubble.append(author, document.createTextNode(text));
        msg.append(ava, bubble);
        list.append(msg);
        msg.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      if (input) input.value = '';
    }
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      const modal = document.getElementById('posterModal');
      if (modal && !modal.hidden) {
        closePosterModal();
        return;
      }
      closeSheet();
      return;
    }
    if (event.target instanceof Element && event.target.id === 'waveform') {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        currentPct = Math.min(100, currentPct + 5);
        updateProgressUI();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        currentPct = Math.max(0, currentPct - 5);
        updateProgressUI();
        return;
      }
    }
    // Allow Enter/Space on role=button cards (hero-card, mini)
    if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
      const roleBtn = event.target.closest('.hero-card[role="button"], .mini[role="button"]');
      if (roleBtn && event.target === roleBtn) {
        event.preventDefault();
        const id = roleBtn.dataset.go;
        if (id) navigate(id);
      }
    }
  }

  function bind() {
    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('submit', onSubmit);
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('pointerdown', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && target.closest('#waveform')) {
        wfScrubbing = true;
        scrubWaveformFromClientX(event.clientX);
      }
    });
    document.addEventListener('pointermove', (event) => {
      if (wfScrubbing) scrubWaveformFromClientX(event.clientX);
    });
    document.addEventListener('pointerup', () => {
      wfScrubbing = false;
    });
    document.addEventListener('pointercancel', () => {
      wfScrubbing = false;
    });
    viewport.querySelectorAll('[data-otp]').forEach(bindOtpRow);
    viewport.querySelectorAll('[data-qr]').forEach(buildQr);
    updateUnreadCount();
    // reflect initial playback icon, track metadata & studio EQ curve
    document.querySelectorAll('.mini-btn.play, #scr-player .play-xl, #scr-car .car-play').forEach((btn) => setIcon(btn, '#i-pause'));
    renderTrack();
    renderEqCurve();
  }

  async function boot() {
    try {
      const parts = await Promise.all(
        FRAGMENTS.map(async (src) => {
          const response = await fetch(src, { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status} for ${src}`);
          return response.text();
        }),
      );
      viewport.innerHTML = parts.join('\n');
      viewport.querySelectorAll('.screen[id]').forEach((node) => {
        screens.set(node.id.replace(/^scr-/, ''), node);
        node.hidden = true;
      });
      bind();
      const fromHash = decodeURIComponent(location.hash.replace(/^#/, ''));
      navigate(screens.has(fromHash) ? fromHash : 'home', { push: false });
      window.addEventListener('hashchange', () => {
        const id = decodeURIComponent(location.hash.replace(/^#/, ''));
        if (screens.has(id) && id !== current) navigate(id);
      });
    } catch (error) {
      viewport.innerHTML =
        '<div style="padding:28px 20px;text-align:center;color:#9aa2ae;font-size:12px;line-height:2">' +
        'بارگذاری صفحه‌ها ناموفق بود. این نمونه باید از طریق یک سرور محلی HTTP باز شود ' +
        '(مثلاً <code style="direction:ltr;display:inline-block">npx http-server . -p 4173</code> از ریشهٔ پروژه).' +
        '</div>';
      console.error('[kanzhe-prototype]', error);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

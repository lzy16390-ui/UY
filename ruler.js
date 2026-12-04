/*!
 * Ruler scrollbar — точный порт «линейки» с getartcraft.com
 * без React / GSAP / Lenis, на чистом JS.
 *
 * Что воспроизведено построчно из оригинала:
 *  - деления каждые minorPct% с цифрами каждые labelPct%, дрейф вместе со скроллом
 *  - игла + барабан-счётчик процентов (три колонки 0-9)
 *  - зум рейки при наведении/перетаскивании (карта страницы + рамка видимой области)
 *  - клик = плавный прыжок (easeOutExpo, длительность зависит от дистанции), драг = скролл
 *  - линия-призрак под курсором, velocity-stretch делений у центра
 *  - подписи разделов: КАЖДАЯ БУКВА летит по своей квадратичной кривой (arc),
 *    со своим stagger-ом и eased-прогрессом; три состояния: вертикально на рейке ->
 *    горизонтальная строка -> стопка сверху; внизу очередь в порядке разделов
 *  - перекраска букв в hover/клик, размытые «пулы» под стопками, затухание цифр
 *    делений рядом с вертикальными словами (yield)
 *
 * Настройки: Ruler.init({ ... });  см. DEFAULTS ниже.
 */
(function (global) {
  'use strict';

  const NAV_H = 64;   // высота шапки сайта
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const easeInOutCubic = (e) => (e < 0.5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2);
  const easeOutExpo = (e) => (e >= 1 ? 1 : 1 - Math.pow(2, -10 * e));

  // «процент скролла -> Y на экране»
  const rulerMap = (vh, pad) => {
    const base = NAV_H + pad;
    return { base, span: Math.max(1, vh - NAV_H - 2 * pad), drift: (f) => base - f * (NAV_H + 2 * pad) };
  };

  const DEFAULTS = {
    side: 'right',
    sections: [],                 // [{ id, label }] в порядке документа; первый = «HOME»
    // --- layout (дефолты тюнеров с сайта) ---
    edgePad: 12, railW: 60, minorPct: 1, labelPct: 5, thresholdPct: 12,
    headingPx: 34, ridingPx: 20, queuePx: 16, topPad: 28, currentGap: 26,
    queueSlot: 20, queuePad: 36, textPad: 0,
    // --- motion ---
    flipZone: 200, detachZone: 240, stagger: 0.16, arc: 28,
    jumpDur: 1.25, snapDelay: 400, snapDur: 0.7,
    introDur: 1, introStagger: 0.01,
    velRadius: 180, velMax: 0.6,
    zoomInDelay: 150, zoomOutDelay: 150, zoomLerp: 10, dragLerp: 0.18,
    heroLead: 100, heroZone: 320,
    // --- look ---
    minorAlpha: 0.4, majorAlpha: 0.8, labelAlpha: 0.5, minorLen: 10, majorLen: 20,
    ghostAlpha: 1, ghostThick: 3, queueAlpha: 0.35, yieldPad: 24,
    needleFadePct: 3, bracketAlpha: 0.1, mapAlpha: 0.85, poolAlpha: 1,
    frostSolid: 40, frostGamma: 2.2, poolPad: 64,
    // --- типографика подписей ---
    fontFamily: 'Unbounded, system-ui, sans-serif',
    fontWeight: 500,
    uppercase: false,
    // --- прочее ---
    needleColor: '#ED6840',
    smooth: true,                 // лёгкая инерция колеса (аналог Lenis lerp .12)
    smoothLerp: 0.12,
  };

  // «матовое стекло» у края рейки
  function frostMask(side, solid, gamma) {
    const stops = [`black ${solid.toFixed(0)}%`];
    for (let i = 1; i < 8; i++) {
      const k = i / 8;
      stops.push(`rgba(0,0,0,${Math.pow(1 - k, gamma).toFixed(3)}) ${(solid + k * (100 - solid)).toFixed(1)}%`);
    }
    stops.push('transparent 100%');
    return `linear-gradient(${side === 'right' ? 'to left' : 'to right'}, ${stops.join(', ')})`;
  }
  // радиальный «пул» под стопками подписей
  const poolMask = (side) =>
    `radial-gradient(100% 100% at ${side === 'right' ? '100%' : '0%'} 0%, black 38%, rgba(0,0,0,0.82) 56%, rgba(0,0,0,0.48) 72%, rgba(0,0,0,0.2) 86%, rgba(0,0,0,0.05) 94%, transparent 97%)`;
  const poolMaskBottom = (side) =>
    `radial-gradient(100% 100% at ${side === 'right' ? '100%' : '0%'} 100%, black 38%, rgba(0,0,0,0.82) 56%, rgba(0,0,0,0.48) 72%, rgba(0,0,0,0.2) 86%, rgba(0,0,0,0.05) 94%, transparent 97%)`;

  function init(userOpts) {
    const o = Object.assign({}, DEFAULTS, userOpts || {});
    const sectionsIn = (o.sections || []).filter((s) => s && s.id);
    if (!sectionsIn.length) return null;

    const fine = matchMedia('(pointer: fine) and (hover: hover) and (min-width: 1024px)').matches;
    if (!fine) return null;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let dead = false;                              // после destroy() кадровый цикл и обработчики не работают

    const side = o.side === 'left' ? 'left' : 'right';
    const isRight = side === 'right';
    const F = isRight ? -1 : 1;                    // «внутрь страницы»
    const root = document.documentElement;
    root.dataset.ruler = 'on';
    root.dataset.rulerSide = side;
    root.style.setProperty('--ruler-rail', o.railW + 'px');
    root.style.setProperty('--ruler-needle', o.needleColor);

    // ---------------- DOM ----------------
    const div = (cls) => { const d = document.createElement('div'); if (cls) d.className = cls; return d; };

    const rail = div();
    rail.id = 'ruler';
    rail.dataset.side = side;
    rail.setAttribute('role', 'scrollbar');
    rail.setAttribute('aria-controls', 'main');
    rail.setAttribute('aria-orientation', 'vertical');
    rail.setAttribute('aria-valuemin', '0');
    rail.setAttribute('aria-valuemax', '100');
    rail.setAttribute('aria-valuenow', '0');
    rail.setAttribute('aria-label', 'Положение на странице');
    rail.style.width = o.railW + 'px';
    rail.style[isRight ? 'right' : 'left'] = '0';

    const frost = div('r-frost');
    const mask = frostMask(side, o.frostSolid, o.frostGamma);
    frost.style.maskImage = frost.style.webkitMaskImage = mask;

    const ticksLayer = div('r-ticks');
    const bracket = div('r-bracket');
    const needle = div('r-needle');

    const readout = document.createElement('span');
    readout.className = 'r-readout';
    const digitsWrap = document.createElement('span');
    digitsWrap.className = 'ruler-digits';
    const digitCols = [];
    for (let i = 0; i < 3; i++) {
      const col = document.createElement('span');
      col.className = 'ruler-digit-col';
      for (const d of '0123456789') { const s = document.createElement('span'); s.textContent = d; col.appendChild(s); }
      digitsWrap.appendChild(col); digitCols.push(col);
    }
    const pctSign = document.createElement('span');
    pctSign.textContent = '%'; pctSign.style.marginLeft = '2px';
    readout.append(digitsWrap, pctSign);
    needle.append(document.createElement('hr'), readout);

    rail.append(frost, ticksLayer, bracket, needle);
    document.body.appendChild(rail);

    const ghost = div();
    ghost.id = 'ruler-ghost';
    ghost.style[isRight ? 'right' : 'left'] = '0';
    ghost.style.width = o.railW + 'px';
    const ghostLine = document.createElement('i');
    ghostLine.style.height = o.ghostThick + 'px';
    ghostLine.style.top = -o.ghostThick / 2 + 'px';
    ghostLine.style.opacity = o.ghostAlpha;
    ghost.appendChild(ghostLine);
    document.body.appendChild(ghost);

    // пулы (размытые подложки под стопками подписей)
    const pools = div('r-pools');
    const poolTop = div('r-pool r-pool-top');
    const poolBottom = div('r-pool r-pool-bottom');
    for (const p of [poolTop, poolBottom]) {
      p.style[isRight ? 'right' : 'left'] = '0';
      p.style.width = '0px';
      p.style.height = '0px';
      p.style.backdropFilter = p.style.webkitBackdropFilter = 'blur(9px)';
      p.style.backgroundColor = 'color-mix(in srgb, var(--bg) 80%, transparent)';
    }
    poolTop.style.top = '0';
    poolTop.style.maskImage = poolTop.style.webkitMaskImage = poolMask(side);
    poolBottom.style.bottom = '0';
    poolBottom.style.maskImage = poolBottom.style.webkitMaskImage = poolMaskBottom(side);
    pools.append(poolTop, poolBottom);
    document.body.appendChild(pools);

    // слой подписей
    const labelLayer = div('r-labels');
    document.body.appendChild(labelLayer);

    const S = {
      docH: 0, vh: 0, vw: 0,
      metrics: {},
      sections: [],
      items: [],            // { el, hit, section, letters[] }
      ticks: [],
      lastY: scrollY, vel: 0,
      prevPct: -1, prevDigits: [-1, -1, -1], readoutAbove: false,
      zoomIntent: false, zoomP: 0, zoomTimer: 0,
      dragging: false, dragMoved: 0, dragStartY: 0, dragTargetY: 0, dragPos: 0,
      ghostActive: false, ghostY: 0,
      hover: -1, hoverK: [], flash: [],
      introDone: false, armed: true, jumping: false, snapSince: null, snapping: false,
      wheel: { cur: scrollY, target: scrollY, active: false },
      tween: null,
      spaced: [],           // занятость рейки вертикальными словами – чтобы гасить цифры
    };

    // ---------------- измерение ширин букв ----------------
    function measureTexts() {
      S.metrics = {};
      const probe = document.createElement('div');
      probe.style.cssText =
        'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:pre;line-height:1;' +
        'font-size:100px;letter-spacing:0;font-weight:' + o.fontWeight + ';font-family:' + o.fontFamily;
      document.body.appendChild(probe);
      for (const s of S.sections) {
        const chars = [...s.text];
        probe.textContent = '';
        const spans = chars.map((ch) => { const sp = document.createElement('span'); sp.textContent = ch; probe.appendChild(sp); return sp; });
        const adv = spans.map((sp) => sp.getBoundingClientRect().width / 100);
        const cum = [];
        let total = 0;
        for (const a of adv) { cum.push(total); total += a; }
        S.metrics[s.text] = { adv, cum, total };
      }
      probe.remove();
    }

    // ---------------- построение ----------------
    function build() {
      if (dead) return;
      S.docH = root.scrollHeight;
      S.vh = innerHeight;
      S.vw = innerWidth;

      // разделы: якорь + низ, в координатах документа
      S.sections = sectionsIn.map((s, i) => {
        const el = document.getElementById(s.id);
        const r = el ? el.getBoundingClientRect() : null;
        return {
          id: s.id,
          label: s.label || s.id,
          text: o.uppercase ? (s.label || s.id).toUpperCase() : (s.label || s.id),
          anchor: r ? r.top + scrollY : 0,
          bottom: r ? r.bottom + scrollY : 0,
          isFirst: i === 0,
        };
      });

      measureTexts();
      buildLetters();
      buildTicks();
      layoutPools();
    }

    function buildTicks() {
      ticksLayer.textContent = '';
      ticksLayer.style.height = S.docH + 'px';
      S.ticks = [];
      for (let p = 0; p <= 100 + 1e-6; p += o.minorPct) {
        const pct = Math.round(p * 100) / 100;
        const major = Math.abs(pct % o.labelPct) < 1e-6;
        const wrap = div('r-tick');
        wrap.style.top = (pct / 100) * S.docH + 'px';
        const line = document.createElement('i');
        line.style.width = (major ? o.majorLen : o.minorLen) + 'px';
        const alpha = major ? o.majorAlpha : o.minorAlpha;
        line.style.opacity = String(reduced ? alpha : 0);
        line.style.transform = reduced ? '' : 'scaleX(0)';
        wrap.appendChild(line);
        let lab = null;
        if (major) {
          lab = document.createElement('b');
          lab.textContent = String(pct);
          lab.style[isRight ? 'right' : 'left'] = o.majorLen + 4 + 'px';
          lab.style.opacity = String(o.labelAlpha);
          wrap.appendChild(lab);
        }
        ticksLayer.appendChild(wrap);
        S.ticks.push({ pct, docY: (pct / 100) * S.docH, major, alpha, wrap, line, lab });
      }
      if (S.introRan) {
        S.ticks.forEach((t) => { t.line.style.opacity = String(t.alpha); t.line.style.transform = 'scaleX(1)'; });
        return;
      }
      S.introRan = true;
      intro();
    }

    function intro() {
      if (reduced) { S.introDone = true; return; }
      S.introDone = false;
      let last;
      S.ticks.forEach((t, i) => {
        t.line.style.opacity = String(t.alpha);
        t.line.style.transform = 'scaleX(1)';
        last = t.line.animate(
          [{ transform: 'scaleX(0)', opacity: 0 }, { transform: 'scaleX(1)', opacity: t.alpha }],
          { duration: o.introDur * 1000, delay: i * o.introStagger * 1000, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' }
        );
      });
      if (last) last.finished.then(() => { S.ticks.forEach((t) => t.line.getAnimations().forEach((a) => a.cancel())); S.introDone = true; }).catch(() => { S.introDone = true; });
    }

    function buildLetters() {
      // при ресайзе буквы не пересоздаём, если подписи и размер те же: новые буквы до первого кадра стояли в (0,0) и мелькали в левом верхнем углу
      const sig = S.sections.map((x) => x.text).join('|') + '|' + o.headingPx;
      if (S.lettersSig === sig && S.items && S.items.length === S.sections.length) {
        S.items.forEach((it, i) => { it.section = S.sections[i]; });
        return;
      }
      S.lettersSig = sig;
      labelLayer.textContent = '';
      S.items = [];
      S.hoverK = [];
      S.flash = [];
      S.sections.forEach((sec, i) => {
        const hit = document.createElement('a');
        hit.className = 'rl-hit';
        hit.href = '#' + sec.id;
        hit.setAttribute('aria-label', 'Перейти: ' + sec.label);
        hit.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          S.flash[i] = performance.now() + 350;
          S.armed = false; S.jumping = true;
          const el = document.getElementById(sec.id);
          const top = sec.isFirst ? 0 : (el ? el.getBoundingClientRect().top + scrollY - NAV_H : sec.anchor - NAV_H);
          jumpTo(top, o.jumpDur, () => { S.jumping = false; });
        });
        hit.addEventListener('pointerenter', () => { S.hover = i; });
        hit.addEventListener('pointerleave', () => { if (S.hover === i) S.hover = -1; });
        labelLayer.appendChild(hit);

        const letters = [];
        {
          for (const ch of sec.text) {
            const sp = document.createElement('span');
            sp.className = 'rl-letter';
            sp.setAttribute('aria-hidden', 'true');
            sp.textContent = ch;
            sp.style.fontSize = o.headingPx + 'px';
            sp.style.fontWeight = o.fontWeight;
            sp.style.fontFamily = o.fontFamily;
            sp.style.opacity = '0';                 // показывается, когда кадр поставит букву на место
            labelLayer.appendChild(sp);
            letters.push(sp);
          }
        }
        S.hoverK[i] = 0;
        S.flash[i] = 0;
        S.items.push({ hit, section: sec, letters });
      });
    }

    function layoutPools() {
      let maxW = 0;
      for (const s of S.sections) {
        const m = S.metrics[s.text];
        if (m) maxW = Math.max(maxW, m.total * o.headingPx);
      }
      const w = maxW + o.railW + o.textPad + o.poolPad;
      const hTop = NAV_H + o.topPad + Math.max(0, S.sections.length - 1) * o.queueSlot + o.currentGap + o.headingPx + o.poolPad;
      const hBottom = o.queuePad + S.sections.length * o.queueSlot + o.poolPad;
      poolTop.style.width = poolBottom.style.width = w + 'px';
      poolTop.style.height = hTop + 'px';
      poolBottom.style.height = hBottom + 'px';
    }

    // ---------------- скролл ----------------
    const maxScroll = () => Math.max(0, root.scrollHeight - innerHeight);
    const syncScroll = (y) => { S.wheel.cur = y; S.wheel.target = y; };

    function jumpTo(target, dur, done, easing) {
      cancelAnimationFrame(S.tween && S.tween.raf);
      S.wheel.active = false;
      const ease = easing || easeOutExpo;
      const from = scrollY;
      const dist = target - from;
      if (reduced || !dur || Math.abs(dist) < 1) { scrollTo(0, target); syncScroll(target); S.tween = null; done && done(); return; }
      const t0 = performance.now();
      const tw = (S.tween = { raf: 0 });
      const step = (now) => {
        const k = clamp01((now - t0) / (dur * 1000));
        const y = from + dist * ease(k);
        scrollTo(0, y);
        syncScroll(y);
        if (k < 1) tw.raf = requestAnimationFrame(step);
        else { if (S.tween === tw) S.tween = null; done && done(); }
      };
      tw.raf = requestAnimationFrame(step);
    }

    const yToScroll = (clientY) => {
      const m = rulerMap(S.vh, o.edgePad);
      return clamp01((clientY - m.base) / m.span) * maxScroll();
    };

    // ---------------- события рейки ----------------
    function setZoom(on) {
      clearTimeout(S.zoomTimer);
      S.zoomTimer = setTimeout(() => { S.zoomIntent = on; }, on ? o.zoomInDelay : o.zoomOutDelay);
    }

    rail.addEventListener('pointerenter', () => setZoom(true));
    rail.addEventListener('pointerleave', () => {
      S.ghostActive = false;
      if (!S.dragging) setZoom(false);
    });
    rail.addEventListener('pointermove', (e) => {
      const m = rulerMap(S.vh, o.edgePad);
      const y = clamp(e.clientY, m.base, m.base + m.span);
      S.ghostActive = true;
      S.ghostY = y;
      if (S.dragging) {
        S.dragMoved = Math.max(S.dragMoved, Math.abs(e.clientY - S.dragStartY));
        S.dragTargetY = clamp01((y - m.base) / m.span) * maxScroll();
      }
    });
    rail.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      S.dragging = true; S.dragMoved = 0; S.dragStartY = e.clientY;
      S.dragTargetY = scrollY; S.dragPos = scrollY; S.armed = true;
      cancelAnimationFrame(S.tween && S.tween.raf);
      S.wheel.active = false;
      rail.setPointerCapture(e.pointerId);
    });
    const endDrag = () => { if (!S.dragging) return; S.dragging = false; syncScroll(scrollY); setZoom(false); };
    rail.addEventListener('pointerup', endDrag);
    rail.addEventListener('pointercancel', endDrag);
    rail.addEventListener('click', (e) => {
      if (S.dragMoved > 4) return;
      const target = yToScroll(e.clientY);
      const dist = Math.abs(target - scrollY);
      S.armed = true;
      jumpTo(target, o.jumpDur * (0.4 + 0.6 * Math.min(1, dist / (2.5 * S.vh))), () => { S.armed = true; });
      ghostLine.animate([{ opacity: 1 }, { opacity: o.ghostAlpha * 0.4 }], { duration: 350 });
    });

    // инерция колеса
    const onWheelSmooth = (e) => {
        if (e.ctrlKey || S.dragging) return;
        cancelAnimationFrame(S.tween && S.tween.raf);
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
        S.wheel.target = clamp(S.wheel.target + e.deltaY * unit, 0, maxScroll());
        S.wheel.active = true;
        S.armed = true;
    };
    if (o.smooth && !reduced) addEventListener('wheel', onWheelSmooth, { passive: true });
    const arm = () => { S.armed = true; };
    addEventListener('wheel', arm, { passive: true });
    addEventListener('touchmove', arm, { passive: true });
    addEventListener('keydown', arm);

    const ro = new ResizeObserver(() => build());
    ro.observe(document.body);
    addEventListener('resize', build);
    build();
    if (document.fonts && document.fonts.load) {
      document.fonts.load(o.fontWeight + ' 40px Unbounded', sectionsIn.map((s) => s.label).join('')).catch(() => {}).then(() => document.fonts.ready).then(build).catch(() => {});
    }

    // ---------------- кадр ----------------
    let prevT = performance.now();
    function frame(now) {
      if (dead) return;
      const dt = Math.min((now - prevT) / 1000, 0.1) || 0.016;
      prevT = now;
      if (!S.docH) { requestAnimationFrame(frame); return; }

      // управляемый скролл
      if (S.dragging) {
        S.dragPos += (S.dragTargetY - S.dragPos) * (1 - Math.exp(-o.dragLerp * 60 * dt));
        if (Math.abs(S.dragTargetY - S.dragPos) < 0.1) S.dragPos = S.dragTargetY;
        scrollTo(0, S.dragPos);
        S.wheel.cur = scrollY; S.wheel.target = scrollY;
      } else if (S.wheel.active) {
        S.wheel.cur += (S.wheel.target - S.wheel.cur) * (1 - Math.exp(-o.smoothLerp * 60 * dt));
        if (Math.abs(S.wheel.target - S.wheel.cur) < 0.5) {
          S.wheel.cur = S.wheel.target;
          S.wheel.active = false;
        }
        scrollTo(0, S.wheel.cur);
      } else if (Math.abs(scrollY - S.wheel.cur) > 2 && !S.tween) {
        syncScroll(scrollY);
      }

      const y = scrollY;
      const docH = S.docH, vh = S.vh, vw = S.vw;
      const maxY = Math.max(1, docH - vh);
      const f = clamp01(y / maxY);
      const m = rulerMap(vh, o.edgePad);
      const drift = m.drift(f);

      const rawVel = (y - S.lastY) / dt;
      S.vel += (rawVel - S.vel) * (1 - Math.exp(-6 * dt));
      S.lastY = y;

      // ---- рейка ----
      ticksLayer.style.transform = `translate3d(0,${-y + drift}px,0)`;

      const ny = m.base + f * m.span;
      needle.style.transform = `translate3d(0,${ny}px,0)`;
      needle.style.opacity = String(clamp01(f / Math.max(0.001, o.needleFadePct / 100)));
      const above = ny > vh - 26;
      if (above !== S.readoutAbove) { S.readoutAbove = above; readout.style.top = above ? '-14px' : '4px'; }

      const pct = Math.round(f * 100);
      if (pct !== S.prevPct) {
        S.prevPct = pct;
        rail.setAttribute('aria-valuenow', String(pct));
        const str = String(pct).padStart(3, '0');
        for (let i = 0; i < 3; i++) {
          const d = str.charCodeAt(i) - 48;
          if (d !== S.prevDigits[i]) { S.prevDigits[i] = d; digitCols[i].style.transform = `translateY(${-d}em)`; }
        }
      }

      const zt = (S.zoomIntent || S.dragging) && !reduced ? 1 : 0;
      S.zoomP += (zt - S.zoomP) * (1 - Math.exp(-o.zoomLerp * dt));
      if (zt === 0 && S.zoomP < 0.001) S.zoomP = 0;
      const Z = easeInOutCubic(S.zoomP);

      bracket.style.transform = `translate3d(0,${m.base + (y / docH) * m.span}px,0)`;
      bracket.style.height = (vh / docH) * m.span + 'px';
      bracket.style.opacity = String(Z);

      if (S.ghostActive) {
        ghost.style.transform = `translate3d(0,${S.ghostY}px,0)`;
        ghost.style.opacity = String(o.ghostAlpha * (0.2 + 0.8 * Z));
      } else ghost.style.opacity = '0';

      // ---- деления: зум + velocity stretch + yield под вертикальными словами ----
      if (S.introDone) {
        const centerDoc = f * docH;
        const vk = clamp01(Math.abs(S.vel) / 3000);
        for (const t of S.ticks) {
          const cur = t.docY - y + drift;
          const tgt = m.base + (t.pct / 100) * m.span;
          t.wrap.style.transform = Z > 0 ? `translate3d(0,${Z * (tgt - cur)}px,0)` : '';
          const dd = Math.abs(t.docY - centerDoc);
          if (dd < o.velRadius && o.velRadius > 0) {
            const k = 1 - dd / o.velRadius;
            const r = vk * k * k;
            t.line.style.transform = `scaleX(${1 + o.velMax * r})`;
            t.line.style.opacity = String(Math.min(1, t.alpha + 0.6 * r));
          } else {
            t.line.style.transform = 'scaleX(1)';
            t.line.style.opacity = String(t.alpha);
          }
          if (t.lab) {
            const my = cur + Z * (tgt - cur);
            let k = 1;
            if (o.yieldPad > 0 && Z < 1) {
              for (const sp of S.spaced) {
                const gap = my < sp.top ? sp.top - my : my > sp.bottom ? my - sp.bottom : 0;
                if (gap < o.yieldPad) {
                  const kk = 1 - sp.k * (1 - gap / o.yieldPad);
                  if (kk < k) k = kk;
                }
              }
            }
            t.lab.style.opacity = String(o.labelAlpha * (1 - (1 - k) * (1 - Z)));
          }
        }
      }

      layoutLabels(y, drift, f, Z, dt);
      maybeSnap(y, drift);
      requestAnimationFrame(frame);
    }

    // ---------------- подписи: буква за буквой ----------------
    function layoutLabels(y, drift, f, Z, dt) {
      const vh = S.vh, vw = S.vw, docH = S.docH;
      const m = rulerMap(vh, o.edgePad);
      const line = (o.thresholdPct / 100) * vh;          // линия «переворота»
      const pileTop = NAV_H + o.topPad;                  // верх стопки
      const queueBase = vh - o.queuePad;                 // низ очереди
      const D = o.headingPx;
      const rideS = o.ridingPx / D;
      const queueS = o.queuePx / D;
      const railX = isRight ? vw - o.railW / 2 : o.railW / 2;

      // 1) состояния разделов
      const st = S.items.map((it, i) => {
        const sec = it.section;
        const met = S.metrics[sec.text] || { adv: [], cum: [], total: 0 };
        const v = sec.anchor - y + drift;                // якорь на экране
        const rideLen = met.total * D * rideS;           // длина вертикального слова
        let flipP = 0, detachP = 0, scrollFlip = null;

        if (!sec.isFirst) {
          flipP = clamp01((line + o.flipZone - v) / o.flipZone);
          if (sec.anchor - (docH - vh) > line) {         // раздел не может доехать до линии — флип по низу документа
            const start = Math.min(sec.bottom - vh, docH - 24);
            const span = Math.max(24, docH - start);
            flipP = Math.max(flipP, clamp01((y - start) / span));
            scrollFlip = { start, end: docH };
          }
        } else {
          flipP = 1; detachP = 1;
        }
        return { v, rideLen, flipP, detachP, scrollFlip, yq: queueBase };
      });

      S.st = st;

      // 2) нижняя очередь — в порядке разделов: первый (ближайший) сверху, дальние ниже
      {
        let rank = 0;
        for (let t = st.length - 1; t >= 0; t--) {
          if (S.items[t].section.isFirst) continue;
          const s = st[t];
          s.yq = queueBase - o.queueSlot * rank;
          s.detachP = clamp01((s.yq + o.detachZone - (s.v + s.rideLen)) / o.detachZone);
          rank += 1 - s.detachP;
        }
      }

      // 3) сколько разделов уже в стопке
      let flipped = 0, partial = 0;
      for (const s of st) {
        if (s.flipP >= 1) flipped++;
        else if (s.flipP > 0) partial += s.flipP;
      }

      // 4) пулы под стопками
      let maxFlip = 0, maxDetach = 0;
      for (let i = 0; i < st.length; i++) {
        if (st[i].flipP > maxFlip) maxFlip = st[i].flipP;
        if (!S.items[i].section.isFirst) {
          const k = 1 - st[i].detachP;
          if (k > maxDetach) maxDetach = k;
        }
      }
      poolTop.style.opacity = String(o.poolAlpha * maxFlip);
      poolBottom.style.opacity = String(o.poolAlpha * maxDetach);

      // 5) горизонтальная строка / вертикальное слово
      const B = (met, i, yy, sc, alpha) => {
        const half = (met.cum[i] + met.adv[i] / 2) * D * sc;
        const fromEdge = o.railW + o.textPad + (isRight ? met.total * D * sc - half : half);
        return { x: isRight ? vw - fromEdge : fromEdge, y: yy, rot: 0, scale: sc, alpha };
      };
      const Zv = (met, i, yy) => ({
        x: railX,
        y: yy + (met.total - met.cum[i] - met.adv[i] / 2) * D * rideS,
        rot: -90,
        scale: rideS,
        alpha: o.queueAlpha,
      });
      S.spaced.length = 0;
      const now = performance.now();

      for (let idx = 0; idx < S.items.length; idx++) {
        const item = S.items[idx];
        const sec = item.section;
        const met = S.metrics[sec.text];
        if (!met) continue;
        const s = st[idx];
        const n = met.adv.length;

        // hover / click-перекраска
        S.hoverK[idx] += ((S.hover === idx ? 1 : 0) - S.hoverK[idx]) * (1 - Math.exp(-dt / 0.08));
        const hoverK = S.hoverK[idx];
        const flashK = clamp01((S.flash[idx] - now) / 350);

        // прогресс и функции позиции
        let t = 0, R = false, rideFn = null, targetFn = null;
        const rideAt = (i) => Zv(met, i, s.v);

        if (s.flipP > 0) {
          t = s.flipP; R = true;
          rideFn = rideAt;
          if (s.flipP >= 1) {
            const tailT = idx === flipped - 1 ? partial : 1;
            const slotY = pileTop + idx * o.queueSlot + o.currentGap * (1 - tailT);
            const sc = 1 - (1 - queueS) * tailT;
            const al = 1 - (1 - o.queueAlpha) * tailT;
            targetFn = (i) => B(met, i, slotY, sc, al);
          } else {
            targetFn = (i) => B(met, i, pileTop + idx * o.queueSlot + o.currentGap, 1, 1);
          }
        } else if (s.detachP < 1) {
          t = s.detachP; R = true;
          const yTop = s.yq - s.rideLen;                 // вертикальное слово «встаёт» низом на слот очереди
          targetFn = (i) => Zv(met, i, yTop);
          rideFn = (i) => B(met, i, s.yq, queueS, o.queueAlpha);
        } else {
          t = 1; R = false;
          rideFn = targetFn = rideAt;
        }

        const T = o.stagger;
        const totalStagger = 1 + (n - 1) * T;

        // geometry для hit-области
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxAlpha = 0;

        for (let i = 0; i < n; i++) {
          const el = item.letters[i];
          if (!el) continue;
          const ord = R ? n - 1 - i : i;
          const raw = clamp01(t * totalStagger - ord * T);
          const e = easeInOutCubic(raw);

          const A = rideFn(i);
          const Bp = targetFn(i);
          const cx = (A.x + Bp.x) / 2 + F * o.arc;   // квадратичная кривая: середина «вогнута» внутрь
          const cy = (A.y + Bp.y) / 2;
          const b = 1 - e;
          let x = b * b * A.x + 2 * b * e * cx + e * e * Bp.x;
          let yy = b * b * A.y + 2 * b * e * cy + e * e * Bp.y;
          let rot = A.rot + (Bp.rot - A.rot) * e;
          let sc = A.scale + (Bp.scale - A.scale) * e;
          let al = A.alpha + (Bp.alpha - A.alpha) * e;

          // зум: буквы сходятся к карте страницы
          if (Z > 0) {
            const mapY = m.base + (sec.anchor / docH) * m.span;
            const Bmap = B(met, i, mapY, queueS, o.mapAlpha);
            x += (Bmap.x - x) * Z;
            yy += (Bmap.y - yy) * Z;
            rot *= 1 - Z;
            sc += (Bmap.scale - sc) * Z;
            al += (Bmap.alpha - al) * Z;
          }

          el.style.transform = `translate3d(${x}px, ${yy}px, 0) translate(-50%, -50%) rotate(${rot}deg) scale(${sc})`;
          const a = al + (1 - al) * hoverK;
          el.style.opacity = '1';

          const base = a >= 0.995 ? 'var(--ink-strong)' : `color-mix(in srgb, var(--ink-strong) ${(100 * clamp01(a)).toFixed(1)}%, var(--bg))`;
          el.style.color = flashK > 0.01
            ? `color-mix(in srgb, var(--ruler-needle) ${(70 * flashK).toFixed(0)}%, ${base})`
            : base;

          if (al > maxAlpha) maxAlpha = al;
          const padX = met.adv[i] * D * sc / 2 + 2;
          const padY = D * sc / 2 + 2;
          const tilted = Math.abs(rot) > 45;
          const px = tilted ? padY : padX;
          const py = tilted ? padX : padY;
          if (x - px < minX) minX = x - px;
          if (x + px > maxX) maxX = x + px;
          if (yy - py < minY) minY = yy - py;
          if (yy + py > maxY) maxY = yy + py;
        }

        // hit-область подписи
        if (Number.isFinite(minX)) {
          const hit = item.hit;
          hit.style.left = (minX - 2) + 'px';
          hit.style.top = (minY - 2) + 'px';
          hit.style.width = (maxX - minX + 4) + 'px';
          hit.style.height = (maxY - minY + 4) + 'px';
          hit.style.pointerEvents = maxAlpha > 0.05 && (!sec.isFirst || s.flipP > 0.05) ? 'auto' : 'none';
        } else {
          item.hit.style.pointerEvents = 'none';
        }

        // занятость рейки (чтобы гасить цифры делений рядом с вертикальным словом)
        {
          const k = s.detachP * (1 - s.flipP);
          if (k > 0.02) S.spaced.push({ top: s.v, bottom: s.v + s.rideLen, k });
        }
      }
    }

    // ---------------- авто-дожим «полуперевёрнутого» перехода (порт 1:1) ----------------
    function maybeSnap(y, T) {
      const st = S.st; if (!st) return;
      const vh = S.vh, docH = S.docH;
      const M = Math.max(1, docH - vh);
      const L = (o.thresholdPct / 100) * vh;
      const now = performance.now();
      const X = st.findIndex((e) => e.flipP > 0.04 && e.flipP < 0.96);

      if (S.dragging) S.armed = true;
      if (S.snapping) { if (X < 0) S.snapping = false; return; }
      if (!(X >= 0 && S.armed && !S.jumping && Math.abs(S.vel) < 30 && !S.dragging && S.zoomP < 0.3)) { S.snapSince = null; return; }
      if (S.snapSince === null) { S.snapSince = now; return; }
      if (now - S.snapSince <= o.snapDelay) return;

      const t = st[X], sec = S.items[X].section;
      let e;
      if (t.scrollFlip) e = t.flipP >= 0.5 ? t.scrollFlip.end + 4 : t.scrollFlip.start - 4;
      else {
        const r = t.flipP >= 0.5 ? L - 4 : L + o.flipZone + 4;
        e = sec.anchor + T - r;
      }
      const bounds = (secn, tt) => {
        const r = secn.anchor + T - L - 0.04 * o.flipZone;
        const n = secn.anchor + T - L - 0.96 * o.flipZone;
        if (!tt.scrollFlip) return { yFlip: r, yUnflip: n };
        const i = tt.scrollFlip.end - tt.scrollFlip.start;
        const oo = tt.scrollFlip.start + 0.96 * i;
        const l = tt.scrollFlip.start + 0.04 * i;
        return secn.isFirst ? { yFlip: oo, yUnflip: l } : { yFlip: Math.min(r, oo), yUnflip: Math.min(n, l) };
      };
      let l = e;
      for (let k = 0; k < st.length; k++) {
        if (k === X) continue;
        const b = bounds(S.items[k].section, st[k]);
        if (st[k].flipP >= 0.96) l = Math.max(l, b.yFlip + 2);
        else if (st[k].flipP <= 0.04) l = Math.min(l, b.yUnflip - 2);
      }
      const sb = bounds(sec, t);
      const dest = Math.max(0, Math.min(M, (t.flipP >= 0.5 ? l >= sb.yFlip : l <= sb.yUnflip) ? l : e));
      S.snapping = true; S.armed = false; S.snapSince = null;
      jumpTo(dest, o.snapDur, () => { S.snapping = false; }, easeInOutCubic);
    }

    requestAnimationFrame(frame);

    return {
      refresh: build,
      destroy() {
        dead = true;
        ro.disconnect();
        removeEventListener('resize', build);
        removeEventListener('wheel', onWheelSmooth);
        removeEventListener('wheel', arm);
        removeEventListener('touchmove', arm);
        removeEventListener('keydown', arm);
        if (S.tween) { cancelAnimationFrame(S.tween.raf); S.tween = null; }
        rail.remove(); ghost.remove(); pools.remove(); labelLayer.remove();
        delete root.dataset.ruler; delete root.dataset.rulerSide;
        root.style.removeProperty('--ruler-rail');
        root.style.removeProperty('--ruler-needle');
      },
      _state: S,
    };
  }

  global.Ruler = { init };
})(window);

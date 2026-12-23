// The optional usage pill on claude.ai. It sits in a closed shadow root, knows
// only what background/pill.js hands out, and can only ask for a switch.
(() => {
  const TAG = 'hotswap-pill', EDGE = 16, SVG = 'http://www.w3.org/2000/svg';
  // This also runs when an older copy is still here, for example after an update.
  globalThis.hotswapPill?.stop();
  document.querySelectorAll(TAG).forEach(node => node.remove());

  const STYLE = `
    :host { all: initial; position: fixed; z-index: 30; display: block; font: 500 12px/1.4 ui-sans-serif, system-ui, 'Segoe UI', sans-serif; color: var(--ink); touch-action: none;
      --surface: color-mix(in srgb, var(--ink) 5%, var(--bg)); --raised: color-mix(in srgb, var(--ink) 11%, var(--bg)); --line: color-mix(in srgb, var(--ink) 15%, transparent); --muted: color-mix(in srgb, var(--ink) 64%, var(--bg));
      --out: cubic-bezier(.22, 1, .36, 1); --spring: cubic-bezier(.34, 1.36, .64, 1); }
    :host(.settle) { transition: left 420ms var(--spring), top 420ms var(--spring); }
    * { box-sizing: border-box; margin: 0; }
    [hidden] { display: none !important; }
    button { font: inherit; color: inherit; border: 0; background: none; cursor: pointer; text-align: start; }
    button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .pill { display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 12px 0 8px; border-radius: 99px; border: 1px solid var(--line); background: var(--surface); box-shadow: 0 6px 20px -10px rgb(0 0 0 / .45); white-space: nowrap; user-select: none; transition: background-color 200ms var(--out), transform 450ms var(--spring); }
    .pill:hover { background: var(--raised); }
    .pill:active { transform: scale(.97); transition-duration: 90ms; }
    .pill b { font-weight: 600; font-variant-numeric: tabular-nums; }
    .muted, .pill span { color: var(--muted); }
    svg { width: 18px; height: 18px; rotate: -90deg; fill: none; stroke-width: 2.5; stroke-linecap: round; }
    .track { stroke: var(--line); }
    .arc { stroke: currentColor; transition: stroke-dashoffset 700ms var(--out); }
    .full { color: var(--red); }
    .card { position: absolute; width: 264px; padding: 14px; border-radius: 14px; border: 1px solid var(--line); background: var(--surface); box-shadow: 0 24px 60px -24px rgb(0 0 0 / .6); font-weight: 400; animation: open 320ms var(--out); }
    .above { bottom: 40px; } .below { top: 40px; } .right { right: 0; } .left { left: 0; }
    @keyframes open { from { opacity: 0; transform: translateY(6px) scale(.98); } }
    h2 { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .limit { margin-top: 10px; }
    .limit p { display: flex; justify-content: space-between; gap: 8px; }
    .limit b { font-weight: 600; font-variant-numeric: tabular-nums; }
    .bar { height: 4px; margin: 5px 0 4px; border-radius: 9px; background: var(--raised); overflow: hidden; }
    .bar i { display: block; height: 100%; border-radius: 9px; background: currentColor; }
    .fresh .bar i { animation: fill 800ms var(--out); }
    @keyframes fill { from { transform: translateX(-100%); } }
    .note { font-size: 11px; color: var(--muted); }
    ul { margin: 12px -8px -8px; padding: 8px 0 0; list-style: none; border-top: 1px solid var(--line); max-height: 232px; overflow: auto; }
    li button { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 5px 8px; border-radius: 8px; font-weight: 500; transition: background-color 200ms var(--out); }
    li button:hover, li button:focus-visible { background: var(--raised); }
    li .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li small { font-size: 11px; font-weight: 400; color: var(--muted); font-variant-numeric: tabular-nums; }
    .problem { margin-top: 10px; color: var(--red); }
    @media (prefers-reduced-motion: reduce) { :host, * { animation: none !important; transition: none !important; } }`;

  const h = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) if (key.startsWith('on')) node.addEventListener(key.slice(2), value); else if (key in node) node[key] = value; else node.setAttribute(key, value);
    node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
    return node;
  };
  const percent = value => `${Math.round(value)}%`;

  const host = document.createElement(TAG), root = host.attachShadow({ mode: 'closed' });
  try { const sheet = new CSSStyleSheet(); sheet.replaceSync(STYLE); root.adoptedStyleSheets = [sheet]; } catch { root.append(h('style', { textContent: STYLE })); }
  host.hidden = true;

  const ring = document.createElementNS(SVG, 'svg'), [track, arc] = ['track', 'arc'].map(name => { const circle = document.createElementNS(SVG, 'circle'); for (const [key, value] of Object.entries({ class: name, cx: 9, cy: 9, r: 7, pathLength: 100, 'stroke-dasharray': 100 })) circle.setAttribute(key, value); return circle; });
  ring.setAttribute('viewBox', '0 0 18 18');
  ring.append(track, arc);
  const number = h('b'), label = h('span'), pill = h('button', { type: 'button', class: 'pill', ariaExpanded: 'false' }, ring, number, label);
  const card = h('section', { class: 'card', role: 'dialog', ariaLabel: 'HotSwap', hidden: true });
  root.append(pill, card);

  let state = null, place = { side: 'right', bottom: 24 }, problem = '', moving = '', drawn = null, timer = 0, stopped = false;
  // An updated or removed extension leaves this script behind without a line home.
  const alive = () => !stopped && !!chrome.runtime?.id;

  async function ask(cmd, args = {}) {
    if (!alive()) { stop(); return null; }
    try { return await chrome.runtime.sendMessage({ cmd, ...args }) || null; } catch { if (!alive()) stop(); return null; }
  }

  // Follows Claude's own light and dark mode by looking at the page.
  function tint() {
    const solid = [document.body, document.documentElement].map(node => getComputedStyle(node).backgroundColor).find(value => value && !/^(transparent|rgba\(.*, 0\))$/.test(value));
    const parts = (solid || '').match(/[\d.]+/g)?.map(Number), known = parts?.length >= 3 && solid.startsWith('rgb');
    const dark = known ? parts[0] * .3 + parts[1] * .59 + parts[2] * .11 < 128 : matchMedia('(prefers-color-scheme: dark)').matches;
    for (const [key, value] of Object.entries({ '--bg': known ? solid : dark ? '#262624' : '#faf9f5', '--ink': dark ? '#fff' : '#111', '--red': dark ? '#ff7b7b' : '#c2182b' })) host.style.setProperty(key, value);
  }

  const spot = () => ({ left: place.side === 'left' ? EDGE : Math.max(EDGE, innerWidth - pill.offsetWidth - EDGE), top: Math.min(Math.max(8, innerHeight - 32 - place.bottom), innerHeight - 40) });
  function settle() { const { left, top } = spot(); host.style.left = `${left}px`; host.style.top = `${top}px`; }

  function row(item) {
    const go = async event => {
      if (!event.isTrusted || moving) return;
      moving = item.name;
      problem = '';
      paint();
      const reply = await ask('pill.switch', { id: item.id });
      moving = '';
      problem = reply?.ok ? '' : reply?.error || 'HotSwap did not answer. Reload this page.';
      if (reply?.ok) open(false);
      await refresh();
    };
    return h('li', {}, h('button', { type: 'button', onclick: go }, h('span', { class: 'name' }, item.name), h('small', {}, item.room === null ? '' : `${percent(item.room)} left`)));
  }

  function paint() {
    if (!state) return;
    const top = [...state.limits].sort((a, b) => b.percent - a.percent)[0];
    number.textContent = top ? percent(top.percent) : '';
    label.textContent = moving ? `Switching to ${moving}…` : top ? top.label.toLowerCase() : state.name || 'Not saved';
    arc.setAttribute('stroke-dashoffset', String(100 - (top ? Math.max(1, top.percent) : 0)));
    pill.classList.toggle('full', top?.percent >= 100);
    pill.ariaLabel = `HotSwap: ${top ? `${percent(top.percent)} of the ${top.label.toLowerCase()} limit used` : label.textContent}`;
    // Built again only for news, so the keyboard keeps its place in the list.
    const wanted = JSON.stringify([state.name, state.limits, state.others, problem, moving]);
    if (!card.hidden && wanted !== drawn) {
      card.classList.toggle('fresh', drawn === null);
      drawn = wanted;
      card.replaceChildren(h('h2', {}, state.name || 'This account is not saved'),
        ...state.limits.map(item => { const bar = h('i'); bar.style.width = percent(item.percent); return h('div', { class: `limit ${item.percent >= 100 ? 'full' : ''}` }, h('p', {}, item.label, h('b', {}, percent(item.percent))), h('div', { class: 'bar' }, bar), h('div', { class: 'note' }, item.note)); }),
        ...(state.limits.length ? [] : [h('p', { class: 'limit note' }, 'No reading yet. It appears after the next answer.')]),
        ...(problem ? [h('p', { class: 'problem', role: 'alert' }, problem)] : []),
        ...(moving ? [h('p', { class: 'limit muted' }, `Switching to ${moving}…`)] : state.others.length ? [h('ul', { ariaLabel: 'Switch to' }, state.others.map(row))] : []));
    }
    host.hidden = false;
    settle();
  }

  async function refresh() {
    const reply = await ask('pill.state');
    if (reply?.code === 'off') return stop();
    if (!reply?.ok) return;
    state = reply.data;
    if (state.place && !dragging) place = state.place;
    tint();
    paint();
  }

  function open(on) {
    card.hidden = !on;
    pill.ariaExpanded = String(on);
    if (!on) return;
    const high = parseFloat(host.style.top) > innerHeight / 2;
    card.className = `card ${high ? 'above' : 'below'} ${place.side}`;
    drawn = null;
    paint();
    refresh();
  }

  // The pill can be dragged to either side, at any height.
  let dragging = null;
  pill.addEventListener('pointerdown', event => {
    if (event.button) return;
    const box = host.getBoundingClientRect();
    dragging = { x: event.clientX - box.left, y: event.clientY - box.top, fromX: event.clientX, fromY: event.clientY, moved: false };
    pill.setPointerCapture(event.pointerId);
    host.classList.remove('settle');
  });
  pill.addEventListener('pointermove', event => {
    if (!dragging || (!dragging.moved && Math.hypot(event.clientX - dragging.fromX, event.clientY - dragging.fromY) < 5)) return;
    if (!dragging.moved) { dragging.moved = true; open(false); }
    host.style.left = `${Math.min(Math.max(0, event.clientX - dragging.x), innerWidth - pill.offsetWidth)}px`;
    host.style.top = `${Math.min(Math.max(0, event.clientY - dragging.y), innerHeight - 32)}px`;
  });
  const drop = () => {
    const was = dragging;
    dragging = null;
    if (!was?.moved) return;
    const box = host.getBoundingClientRect();
    place = { side: box.left + box.width / 2 < innerWidth / 2 ? 'left' : 'right', bottom: Math.round(Math.max(8, innerHeight - box.bottom)) };
    host.classList.add('settle');
    settle();
    skip = true;
    ask('pill.move', place);
  };
  pill.addEventListener('pointerup', drop);
  pill.addEventListener('pointercancel', drop);
  let skip = false;
  pill.addEventListener('click', event => { if (skip) { skip = false; return; } if (event.isTrusted) { problem = ''; open(card.hidden); } });

  // Claude has shortcuts of its own. Keys pressed in here are not for it.
  root.addEventListener('keydown', event => { if (event.key === 'Escape' && !card.hidden) { open(false); pill.focus(); } event.stopPropagation(); });
  const outside = event => { if (!card.hidden && event.target !== host) open(false); };
  const seen = () => { if (!document.hidden) refresh(); };
  const onMessage = message => { if (message?.cmd === 'pill.off') stop(); else if (message?.cmd === 'pill.update' && !document.hidden) refresh(); };
  const look = new MutationObserver(() => { tint(); });
  const stay = new MutationObserver(() => { if (!host.isConnected && alive()) document.documentElement.append(host); });

  function stop() {
    stopped = true;
    clearInterval(timer);
    look.disconnect();
    stay.disconnect();
    removeEventListener('pointerdown', outside, true);
    removeEventListener('resize', settle);
    document.removeEventListener('visibilitychange', seen);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { /* the extension is gone */ }
    host.remove();
  }
  globalThis.hotswapPill = { stop };

  addEventListener('pointerdown', outside, true);
  addEventListener('resize', settle);
  document.addEventListener('visibilitychange', seen);
  chrome.runtime.onMessage.addListener(onMessage);
  look.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-mode', 'data-theme', 'style'] });
  stay.observe(document.documentElement, { childList: true });
  timer = setInterval(seen, 60000);
  document.documentElement.append(host);
  refresh();
})();

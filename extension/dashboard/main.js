// The dashboard. Each page is a file of its own, loaded the first time it is
// opened, and its address (#usage) works as a bookmark.
import { pickUp } from '../ui/actions.js';
import { slider } from '../ui/controls.js';
import { appear, icon, show } from '../ui/dom.js';
import { oops } from '../ui/overlay.js';
import { call } from '../ui/rpc.js';
import { follow, load, state } from '../ui/state.js';

const PAGES = { overview: () => import('./overview.js'), usage: () => import('./usage.js'), chats: () => import('./chats.js'), connections: () => import('./connections.js'), settings: () => import('./settings.js') };
const byId = id => document.getElementById(id);
const nav = byId('nav'), links = [...nav.querySelectorAll('a')], toggle = byId('menu'), built = new Map();
let shown = null;

const openNav = on => { nav.classList.toggle('open', on); toggle.setAttribute('aria-expanded', String(on)); };
const go = address => { location.hash = address; };

async function route() {
  const [name, id = ''] = location.hash.slice(1).split('/'), page = PAGES[name] ? name : 'overview', first = shown === null, same = shown === page;
  const place = placeOf(page), side = Math.sign(place - placeOf(shown));
  openNav(false);
  if (!same) {
    shown = page;
    mark(place);
    for (const link of links) { const on = link.hash === `#${page}`; if (on) { link.setAttribute('aria-current', 'page'); document.title = `${link.textContent}, HotSwap`; } else link.removeAttribute('aria-current'); }
    for (const item of Object.keys(PAGES)) show(byId(`page-${item}`), item === page);
  }
  if (!built.has(page)) {
    const code = await PAGES[page]();
    if (!built.has(page)) built.set(page, code.build(byId(`page-${page}`), { go }));
  }
  if (shown !== page) return;
  built.get(page).paint(state, decodeURIComponent(id));
  if (same || first) return;
  scrollTo(0, 0);
  // From below for a page further down in the menu, from above for the others.
  appear(byId(`page-${page}`), 0, side * 20);
  byId('main').focus({ preventScroll: true });
}

const placeOf = name => links.findIndex(link => link.hash === `#${name}`), mark = slider(nav, links.map(link => [icon(link.dataset.icon), link.textContent]));
for (const link of links) link.prepend(icon(link.dataset.icon));
toggle.append(icon('menu'));
toggle.addEventListener('click', () => openNav(!nav.classList.contains('open')));
document.querySelector('.skip').addEventListener('click', event => { event.preventDefault(); byId('main').focus(); });

await load();
await route();
follow(() => { built.get(shown)?.paint(state); });
addEventListener('hashchange', () => { route().catch(oops); });
document.body.dataset.ready = '';
pickUp();
call('app.opened').catch(oops);
(globalThis.requestIdleCallback || setTimeout)(() => { for (const page of Object.values(PAGES)) page(); });

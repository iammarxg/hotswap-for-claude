// What a page shows, straight from storage. Nothing here asks the worker, so a
// page can paint at once and then follows every change by itself.
import { cleanSettings } from '../core/settings.js';
import { perFrame } from './dom.js';

export const state = { view: null, settings: cleanSettings(), connections: [], channels: [], lastExport: null, meta: {}, exportJob: null, handoff: null, pendingLogin: null, removed: null };

const listeners = new Set();
const tell = perFrame(() => { for (const listener of listeners) listener(state); });

const listed = value => Array.isArray(value) ? value : [];
const READ = { settings: cleanSettings, meta: value => value || {}, connections: listed, channels: listed };

function take(values) {
  for (const [key, value] of Object.entries(values)) state[key] = READ[key] ? READ[key](value) : value ?? null;
  if ('settings' in values) globalThis.setLook?.(state.settings);
}

export async function load() {
  // ui/early.js asked for it before the modules were loaded.
  const { early } = globalThis, [local, session] = await early.answer;
  take({ ...local, ...session, ...early.changed });
  early.tell = values => { take(values); tell(); };
  // "Resets in 4 min" has to count down while nothing else changes.
  setInterval(() => { if (!document.hidden) tell(); }, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tell(); });
}

export function follow(listener) {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

export const accounts = () => state.view?.accounts || [];

// The browser's own claude.ai cookies. Switching only changes this local jar.
// Claude's logout address is never called, because that would end the session on
// the server and make the saved copy useless.
import { cookieKey, cookieUrl, isDeviceCookie, isExpired, planSwap, SESSION_COOKIE, sessionOf, toSetDetails } from '../core/cookies.js';
import { fail } from './serial.js';

export async function liveJar() {
  const cookies = await chrome.cookies.getAll({ domain: 'claude.ai' });
  return [...new Map(cookies.map(cookie => [cookieKey(cookie), cookie])).values()];
}

const remove = cookie => chrome.cookies.remove({ url: cookieUrl(cookie), name: cookie.name }).then(() => true, () => false);
const set = cookie => chrome.cookies.set(toSetDetails(cookie)).then(Boolean, () => false);

async function write(live, saved) {
  const plan = planSwap(live, saved);
  await Promise.all(plan.remove.map(remove));
  const done = await Promise.all(plan.set.map(set));
  return plan.set.filter((cookie, index) => !done[index]).map(cookie => cookie.name);
}

// Replaces the live jar. When the sign-in cookie does not take, the previous
// jar comes back, so a failed switch never leaves the browser signed out.
export async function useJar(live, saved) {
  if (!saved.some(cookie => cookie.name === SESSION_COOKIE && !isExpired(cookie))) throw fail('This account has no sign-in left to restore. Sign in to it again.', 'signed-out');
  const failed = await write(live, saved);
  if (failed.includes(SESSION_COOKIE) || sessionOf(await liveJar()) !== sessionOf(saved)) {
    await write(await liveJar(), live);
    throw fail('The browser did not accept this sign-in. Nothing was changed.', 'cookies');
  }
  return failed;
}

// Makes room for another sign-in. Browser check cookies stay.
export async function clearJar() {
  await Promise.all((await liveJar()).filter(cookie => !isDeviceCookie(cookie)).map(remove));
}

// Reads claude.ai as one saved account: withAccess(id, ({ profile, org }) => ...).
import { sessionOf, signInState } from '../core/cookies.js';
import { DAY } from '../core/limits.js';
import { claude } from './claude.js';
import { applyIdentity, identityOf, markSignedOut, orgOf } from './identity.js';
import { fail } from './serial.js';
import { read } from './store.js';

async function saved(id) {
  const profile = (await read('profiles')).profiles[id];
  if (!profile) throw fail('This account is no longer saved.', 'missing');
  return profile;
}

// Which workspace to ask for. Claude is asked who this is when that was never
// checked, not for a day, when the known workspace stopped working, or when the
// session was refused before: an answer takes that mark away again.
async function access(profile, { moved = false } = {}) {
  const known = moved ? null : profile.orgId || orgOf(profile.cookies);
  if (known && profile.accountId && !profile.signedOutAt && Date.now() - profile.checkedAt < DAY) return { profile, org: known };
  const identity = identityOf(await claude.account(profile), known || orgOf(profile.cookies));
  await applyIdentity(profile.id, identity);
  if (!identity.orgId) throw fail('This account has no Claude workspace.', 'missing');
  // That answer may have renewed the sign-in.
  return { profile: await saved(profile.id), org: identity.orgId };
}

// An account that left a team is looked up again once, and a session Claude has
// ended is marked, so every page shows it.
export async function withAccess(id, work) {
  let profile = await saved(id);
  try {
    if (!sessionOf(profile.cookies) || signInState(profile.cookies).state === 'expired') throw fail('This account has no valid sign-in any more. Sign in to it again.', 'signed-out');
    const first = await access(profile);
    profile = first.profile;
    try { return await work(first); } catch (error) {
      if (error.code !== 'missing' && error.code !== 'denied') throw error;
      const second = await access(await saved(id), { moved: true });
      if (second.org === first.org) throw error;
      profile = second.profile;
      return await work(second);
    }
  } catch (error) {
    if (error.code === 'signed-out') await markSignedOut(id, sessionOf(profile.cookies));
    throw error;
  }
}

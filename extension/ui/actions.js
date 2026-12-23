// What people do with accounts, with every question that can come up on the way.
// The worker refuses anything that could lose a session until it has an answer.
import { sortAccounts } from '../core/accounts.js';
import { MINUTE } from '../core/limits.js';
import { ask, askText, oops, toast } from './overlay.js';
import { call } from './rpc.js';
import { accounts, state } from './state.js';

const capital = value => value[0].toUpperCase() + value.slice(1);

const QUESTIONS = {
  'unsaved': (error, verb) => ask({
    title: 'Save the current account first?',
    body: `${error.who?.email || error.who?.name || 'The account in this browser'} is not saved in HotSwap. If you go on without saving, you need to sign in again to come back to it.`,
    actions: [{ id: 'saveUnsaved', label: `Save and ${verb}`, kind: 'primary' }, { id: 'force', label: 'Go on without saving', kind: 'danger' }],
  }),
  'export-running': (error, verb) => ask({
    title: 'An export is still running', body: 'It reads from the account you are leaving, so it has to stop.',
    actions: [{ id: 'stopExport', label: `Stop it and ${verb}`, kind: 'primary' }], cancel: 'Let it finish',
  }),
  'unverified': (error, verb) => ask({
    title: 'Claude did not answer', body: 'HotSwap could not check who is signed in right now. If that account is not saved, its sign-in would be lost.',
    actions: [{ id: 'force', label: `${capital(verb)} anyway`, kind: 'danger' }],
  }),
};

// Runs something that changes the account. Returns null when the person said no.
export async function decide(run, verb = 'switch') {
  const answers = {};
  for (;;) {
    try { return await run(answers); } catch (error) {
      if (error.code === 'signed-out' && error.id) { await offerSignIn(error.id); return null; }
      const answer = await QUESTIONS[error.code]?.(error, verb);
      if (answer === undefined) throw error;
      if (!answer) return null;
      answers[answer] = true;
    }
  }
}

async function offerSignIn(id) {
  const account = accounts().find(item => item.id === id), name = account?.label || 'This account';
  const answer = await ask({
    title: `${name} was signed out`, body: `Claude ended this session. Sign in${account?.email ? ` as ${account.email}` : ' again'} and HotSwap updates the saved account by itself.`,
    actions: [{ id: 'go', label: 'Sign in again', kind: 'primary' }],
  });
  if (answer) await signIn(id);
}

export async function switchAccount(account) {
  if (account.status === 'signed-out' || account.status === 'expired') return offerSignIn(account.id);
  try {
    const result = await decide(answers => call('accounts.switch', { id: account.id, ...answers }));
    if (result) toast(result.saved ? `Switched to ${result.label}. ${result.saved} is saved too.` : result.already ? `${result.label} is already active` : `Switched to ${result.label}`);
    return result;
  } catch (error) { oops(error); return null; }
}

export async function signIn(id = null) {
  try { await decide(answers => call('accounts.signIn', { id, ...answers }).then(() => true), 'go on'); } catch (error) { oops(error); }
}

// Leaves an unfinished sign-in and returns to the account used last.
export async function goBack() {
  const last = sortAccounts(accounts().filter(account => account.status !== 'signed-out' && account.status !== 'expired').map(account => ({ ...account, pinned: false })))[0];
  if (last) await switchAccount(last);
}

export async function saveAccount(label) {
  try {
    const result = await call('accounts.save', { label });
    toast(result.added ? `${result.label} is saved` : `${result.label} is up to date`);
    return result;
  } catch (error) { oops(error); return null; }
}

export async function renameAccount(account) {
  const label = await askText({ title: 'Rename account', label: 'Name', value: account.label });
  if (label && label !== account.label) await call('accounts.rename', { id: account.id, label }).catch(oops);
}

export const pinAccount = account => call('accounts.pin', { id: account.id, pinned: !account.pinned }).catch(oops);

// Undo is there for a few seconds. When that is over, the worker forgets the
// account for good.
let undoOffer = null;
function offerUndo(label) {
  undoOffer?.();
  undoOffer = toast(`${label} was removed`, {
    action: { label: 'Undo', run: async () => { try { toast(`${(await call('accounts.undo')).label} is back`); } catch (error) { oops(error); } } },
    gone: () => { call('app.dismiss', { what: 'removed' }).catch(() => {}); },
  });
}

export async function removeAccount(account) {
  try { offerUndo((await call('accounts.remove', { id: account.id })).label); } catch (error) { oops(error); }
}

// The popup closes with the first click next to it. The next page then offers
// what was still open there.
export function pickUp() {
  const { removed } = state;
  if (removed && Date.now() - removed.at < MINUTE) offerUndo(removed.label);
}

// Reads the usage of some or all accounts again and says what did not work.
export async function refreshAccounts(ids = null) {
  try {
    const { refreshed, failed } = await call('accounts.refresh', { ids, maxAge: 0 }), problem = failed[0];
    if (!problem) return toast(refreshed ? 'Usage is up to date' : 'There is nothing to refresh');
    const name = accounts().find(account => account.id === problem.id)?.label;
    toast(failed.length === 1 ? `${name || 'One account'}: ${problem.message}` : `${failed.length} accounts could not be read. ${problem.message}`, { bad: true });
  } catch (error) { oops(error); }
}

export function accountMenu(account) {
  const active = account.id === state.view?.activeId, ended = account.status === 'signed-out' || account.status === 'expired';
  return [
    ended && { label: 'Sign in again', icon: 'signin', run: () => signIn(account.id) },
    !active && !ended && { label: 'Switch to it', icon: 'swap', run: () => switchAccount(account) },
    { label: 'Rename', icon: 'edit', run: () => renameAccount(account) },
    { label: account.pinned ? 'Unpin' : 'Pin to the top', icon: 'pin', run: () => pinAccount(account) },
    { label: ended ? 'Check again' : 'Refresh usage', icon: 'refresh', run: () => refreshAccounts([account.id]) },
    null,
    { label: 'Remove', icon: 'remove', danger: true, run: () => removeAccount(account) },
  ].filter(item => item !== false);
}

// Changes settings. The page follows at once; storage confirms it a moment later.
export async function save(patch) {
  Object.assign(state.settings, patch);
  if ('theme' in patch || 'palette' in patch) globalThis.setLook(state.settings);
  try { await call('settings.patch', { patch }); } catch (error) { oops(error); }
}

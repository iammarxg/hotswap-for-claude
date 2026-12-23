// Everything that can wake HotSwap. Listeners are registered right away: a
// worker that was just started gets its event only then.
import { isRunning } from './export/status.js';
import { forget, keepAlive, reconcile } from './background/accounts.js';
import { adoptGemini, recoverHandoff } from './background/ai.js';
import { paintBadge } from './background/badge.js';
import { watchReplies, whenRenewed } from './background/claude.js';
import { buildMenu, menuKey, onCommand, onEnter, onMenu, onNotification, onType, openDashboard, tell } from './background/commands.js';
import { exportsJobs } from './background/exports.js';
import * as history from './background/history.js';
import { applyRenewed } from './background/identity.js';
import { afterTime } from './background/notify.js';
import { applyPill, tellPills } from './background/pill.js';
import { handle } from './background/router.js';
import { ALARM, planAll, planResets } from './background/schedule.js';
import { read, settings } from './background/store.js';
import { afterReply, refresh } from './background/usage.js';

const quiet = promise => { Promise.resolve(promise).catch(error => { console.warn('HotSwap', error?.code || error?.name); }); };

whenRenewed(applyRenewed);
watchReplies();

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  handle(message, sender).then(reply);
  return true;
});

// After an install, an update or a browser start.
async function begin() {
  await adoptGemini();
  await Promise.allSettled([planAll(), buildMenu(), paintBadge(), settings().then(({ pagePill }) => applyPill(pagePill))]);
  await reconcile();
  await afterTime();
}
chrome.runtime.onInstalled.addListener(({ reason }) => {
  quiet(begin());
  if (reason === 'install') quiet(openDashboard());
});
chrome.runtime.onStartup.addListener(() => quiet(begin()));

// Somebody signed in or out, or chose another workspace. Claude writes several
// cookies at once, so wait until they have settled.
let settling = null;
chrome.cookies.onChanged.addListener(({ cookie }) => {
  if (!['sessionKey', 'lastActiveOrg'].includes(cookie.name) || cookie.domain.replace(/^\./, '') !== 'claude.ai') return;
  clearTimeout(settling);
  settling = setTimeout(() => quiet((async () => {
    const result = await reconcile();
    if (result.signedIn) await tell(`${result.label} is saved`, 'You can switch to this account any time now.');
  })()), 700);
});

chrome.webRequest.onCompleted.addListener(details => {
  if (/\/(retry_)?completion$/.test(new URL(details.url).pathname)) afterReply();
}, { urls: ['https://claude.ai/api/organizations/*completion*'], types: ['xmlhttprequest'] });

async function poll() {
  const { activeProfileId } = await read('activeProfileId');
  if (activeProfileId) await refresh({ ids: [activeProfileId], maxAge: 5 * 60000 });
  await refresh({ maxAge: 2 * 3600000 });
  await afterTime();
}
const TIMED = {
  [ALARM.reset]: async () => { await afterTime(); await Promise.all([planResets(), paintBadge(), tellPills()]); },
  [ALARM.poll]: poll,
  [ALARM.keepAlive]: keepAlive,
  [ALARM.forget]: forget,
  [ALARM.daily]: async () => { await history.prune(Object.keys((await read('profiles')).profiles)); },
};
chrome.alarms.onAlarm.addListener(({ name }) => { if (TIMED[name]) quiet(TIMED[name]()); });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.view) return;
  if (menuKey(changes.view.oldValue) !== menuKey(changes.view.newValue)) quiet(buildMenu());
  quiet(tellPills());
});

chrome.tabs.onRemoved.addListener(tabId => quiet(exportsJobs.onTabRemoved(tabId)));
chrome.commands.onCommand.addListener(name => quiet(onCommand(name)));
chrome.contextMenus.onClicked.addListener((info, tab) => quiet(onMenu(info, tab)));
chrome.omnibox.onInputChanged.addListener((text, suggest) => quiet(onType(text, suggest)));
chrome.omnibox.onInputEntered.addListener(text => quiet(onEnter(text)));
chrome.notifications.onClicked.addListener(id => quiet(onNotification(id)));
chrome.notifications.onButtonClicked?.addListener(id => quiet(onNotification(id)));

// A worker that was stopped mid-way leaves unfinished work behind.
quiet(recoverHandoff());
quiet((async () => { if (isRunning(await exportsJobs.load())) await exportsJobs.recover(); })());

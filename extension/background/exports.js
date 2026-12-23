// The one export manager, wired to this browser's live account.
import { createExportJobs } from '../export/jobs.js';
import { orgOf } from './identity.js';
import { liveJar } from './jar.js';
import { change } from './store.js';

export const exportsJobs = createExportJobs({
  liveOrg: async () => orgOf(await liveJar()),
  onSaved: saved => change(['lastExport'], draft => { draft.lastExport = saved; }),
});

export async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

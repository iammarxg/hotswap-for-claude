// What HotSwap asks for before anything goes to a service: its address and, in
// Firefox, the kind of data. Firefox shows both in its own question and lists
// them under "Permissions and data". Other browsers only know addresses.
const KINDS = { chat: ['websiteContent', 'personalCommunications'], alert: ['personallyIdentifyingInfo'] };
const declares = () => !!chrome.runtime.getManifest().browser_specific_settings?.gecko?.data_collection_permissions?.optional;

export const wish = (origin, kind) => ({ origins: [origin], ...(declares() ? { data_collection: KINDS[kind] } : {}) });

// Takes back what nothing uses any more. The manifest itself asks for some
// addresses; those stay.
export async function giveBack({ origin = null, kind = null }) {
  if (origin) await chrome.permissions.remove({ origins: [origin] }).catch(() => {});
  if (kind && declares()) await chrome.permissions.remove({ data_collection: KINDS[kind] }).catch(() => {});
}

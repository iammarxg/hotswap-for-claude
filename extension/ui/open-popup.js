// Some things only the popup may do. A page can open it at the right place.
import { toast } from './overlay.js';

export async function openPopupAt(name, section) {
  localStorage.setItem('hotswap-tab', JSON.stringify({ name, section, at: Date.now() }));
  try { await chrome.action.openPopup(); } catch { toast('Click the HotSwap button in the toolbar to go on there.'); }
}

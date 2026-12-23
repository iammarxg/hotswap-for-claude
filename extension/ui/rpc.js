// Talks to the worker. An error carries its code, so a page can offer the right
// way out instead of only showing a message.
export async function call(cmd, args = {}) {
  let reply;
  try { reply = await chrome.runtime.sendMessage({ cmd, ...args }); } catch { /* handled below */ }
  if (!reply) throw Object.assign(new Error('HotSwap did not answer. Close this page and open it again.'), { code: 'offline' });
  if (reply.ok) return reply.data;
  throw Object.assign(new Error(reply.error), { code: reply.code, who: reply.who, id: reply.id });
}

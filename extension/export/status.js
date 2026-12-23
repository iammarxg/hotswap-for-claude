// Rules the worker and the pages share: when an export is over, and which
// address shows a conversation.
export const ENDED = new Set(['complete', 'incomplete', 'cancelled', 'error']);
export const isRunning = job => !!job && !ENDED.has(job.status);

const CHAT = /^https:\/\/claude\.ai\/chat\/([a-zA-Z0-9_-]+)(?:[?#]|$)/;
export const chatIdOf = url => CHAT.exec(url || '')?.[1] || null;

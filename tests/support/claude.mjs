// The pretend claude.ai that Node tests and real browsers both talk to. It
// answers for whichever account the request's cookies belong to, the way the
// live site was seen to do. All data is synthetic.
export const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

// One synthetic Claude account: number 1 -> person1@example.com and so on.
export function person(number, { plan = 'claude_pro', session = 20, weekly = 10, team = false, org = 100 + number, name = `Person ${number}`, tier = 'default_claude_ai', sessionHours = 3, weeklyHours = 80, scoped = [] } = {}) {
  const inHours = hours => new Date(Date.now() + hours * 3600000).toISOString();
  return {
    session: `synthetic-session-${number}`, org: uuid(org),
    account: { uuid: uuid(number), email_address: `person${number}@example.com`, full_name: name, display_name: `P${number}`, memberships: [{ organization: { uuid: uuid(org), name: team ? `Team ${number}` : `person${number}@example.com's Organization`, capabilities: ['chat', ...(plan ? [plan] : [])], rate_limit_tier: tier, raven_type: team ? 'team' : null } }] },
    usage: plan ? { limits: [
      { kind: 'session', percent: session, percent_precise: session, resets_at: session ? inHours(sessionHours) : null, is_active: true }, { kind: 'weekly_all', percent: weekly, percent_precise: weekly, resets_at: inHours(weeklyHours) },
      ...scoped.map(([model, percent]) => ({ kind: 'weekly_scoped', percent, percent_precise: percent, resets_at: inHours(weeklyHours), scope: { model: { display_name: model } } })),
    ] } : { limits: [] },
    chats: [],
  };
}

export const conversation = (number, name, { updated = Date.now() - number * 3600000, starred = false, project = null, model = 'claude-opus-5-6' } = {}) => ({ uuid: uuid(number), name, created_at: new Date(updated - 86400000).toISOString(), updated_at: new Date(updated).toISOString(), model, is_starred: starred, is_archived: false, project: project ? { name: project } : null });

// A full conversation as the site returns it: a tree with the branch in use.
export function full(chat, turns, { files = [], made = [] } = {}) {
  const id = index => uuid(Number(chat.uuid.slice(-12)) * 10000 + index);
  const messages = turns.map((text, index) => ({
    uuid: id(index + 1), parent_message_uuid: index ? id(index) : uuid(0), sender: index % 2 ? 'assistant' : 'human', created_at: chat.created_at,
    content: [{ type: 'text', text }], files: index === 0 ? files : [],
  }));
  if (made.length) messages.at(-1).content.push({ type: 'tool_result', content: made.map(file_path => ({ type: 'local_resource', file_path, mime_type: 'application/octet-stream' })) });
  return { ...chat, current_leaf_message_uuid: messages.at(-1).uuid, chat_messages: messages };
}

const reply = (json, status = 200) => ({ status, json });
const INVALID = reply({ type: 'error', error: { type: 'permission_error', message: 'Invalid authorization', details: { error_code: 'account_session_invalid' } } }, 403);
const MISSING = reply({ type: 'error', error: { type: 'not_found_error', message: 'Not found' } }, 404);
export const sessionIn = header => /(?:^|; )sessionKey=([^;]+)/.exec(header || '')?.[1] || null;

// people: the accounts that exist. Returns { status, json } for an API request.
export function answer(people, { url, cookie, body }) {
  const { pathname, searchParams } = new URL(url), who = people.find(item => item.session === sessionIn(cookie));
  if (!who || who.ended) return INVALID;
  if (pathname === '/api/account') return reply(who.account);
  const org = /^\/api\/organizations\/([^/]+)\/(.*)$/.exec(pathname);
  if (!org || !who.account.memberships.some(item => item.organization.uuid === org[1])) return MISSING;
  if (org[2] === 'usage') return reply(who.usage);
  if (org[2] === 'chat_conversations_v2') { const offset = Number(searchParams.get('offset')), limit = Number(searchParams.get('limit')); return reply({ data: who.chats.slice(offset, offset + limit), has_more: who.chats.length > offset + limit }); }
  if (org[2] === 'conversation/search/v2') { const { query } = JSON.parse(body); return reply({ data: who.chats.filter(chat => chat.name.toLowerCase().includes(query.toLowerCase())).map(chat => ({ conversation: chat, matched_snippet: { text: `about ${query}`, matches: [] }, title_matches: [] })) }); }
  const chat = /^chat_conversations\/([^/]+)$/.exec(org[2]);
  return chat && who.full?.[chat[1]] ? reply(who.full[chat[1]]) : MISSING;
}

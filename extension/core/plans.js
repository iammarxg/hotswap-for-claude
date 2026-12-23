// Claude does not map capability flags to plan names one to one, and its own
// display name is often empty, so read several signals in a fixed order.
export const PLAN_NAMES = { free: 'Free', pro: 'Pro', max_5x: 'Max 5x', max_20x: 'Max 20x', max: 'Max', team: 'Team', enterprise: 'Enterprise' };

export function planOf(org) {
  if (!org || typeof org !== 'object') return null;
  const flags = Array.isArray(org.capabilities) ? org.capabilities.filter(item => typeof item === 'string') : [];
  const tier = typeof org.rate_limit_tier === 'string' ? org.rate_limit_tier : '';
  let id = 'free';
  if (org.raven_type) id = /enterprise/i.test(String(org.raven_type)) ? 'enterprise' : 'team';
  else if (flags.includes('claude_max')) id = tier.includes('5x') ? 'max_5x' : tier.includes('20x') ? 'max_20x' : 'max';
  else if (flags.includes('claude_pro')) id = 'pro';
  const shown = [org.plan_display_name, org.plan_display_label].find(value => typeof value === 'string' && value.trim());
  // A generic "Max" says less than the tier we can read ourselves.
  const name = shown && !(id.startsWith('max_') && !/\d/.test(shown)) ? shown.trim().replace(/^Claude\s+/i, '').slice(0, 32) : PLAN_NAMES[id];
  return { id, name };
}

// 1.x also wrote "free" when it could not find out, so that says nothing.
const LEGACY = { claude_pro: 'pro', claude_max_5x: 'max_5x', claude_max_20x: 'max_20x', claude_team: 'team' };
export function planFromLegacy(tier) {
  const id = LEGACY[tier];
  return id ? { id, name: PLAN_NAMES[id] } : null;
}

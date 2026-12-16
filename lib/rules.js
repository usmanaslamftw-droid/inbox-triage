// Deterministic tag rules derived from the user's Inbox Management assignment (30 classified emails).
// Used as a fallback when Gemini has not triaged an email yet, so every inbox email still lands
// in a tag section. First match wins.
export const TAG_ORDER = ['Priority', 'Lead', 'Internal', 'Recruitment', 'PR', 'Networking', 'Invoice', 'Personal', 'Spam', 'Other'];

const RULES = [
  // Spam / cold outreach / newsletters
  { from: ['noreply@randomcrypto.biz', 'noreply@producthunt.com', 'noreply@saastools.com', 'noreply@linkedin.com'], tag: 'Spam' },
  { from: ['dealflow@randomstartup.ai'], tag: 'Spam' },
  { subj: [/double your money/i, /top 5 plugins/i, /12 new connection/i], tag: 'Spam' },
  // PR / press
  { from: ['press@techcrunch.com', 'press@cityam.com'], tag: 'PR' },
  // Invoices / billing / receipts / travel
  { from: ['support@aws.amazon.com'], tag: 'Invoice' },
  { from: ['noreply@justeat.co.uk', 'noreply@airbnb.com'], tag: 'Invoice' },
  { subj: [/receipt/i, /cloud spend/i, /reservation details/i, /monthly.*bill/i], tag: 'Invoice' },
  // Networking / events
  { from: ['noreply@conferencenews.com', 'events@founderforum.com', 'noreply@eventbrite.com', 'noreply@zoom.us'], tag: 'Networking' },
  { subj: [/invit/i, /webinar/i, /roundtable/i, /ticket confirmation/i, /expo/i], tag: 'Networking' },
  // Recruitment
  { from: ['recruitment@scaleteam.io', 'hr@scaleteam.io'], tag: 'Recruitment' },
  { subj: [/candidate/i, /interview slots/i, /backend engineer/i], tag: 'Recruitment' },
  // Personal
  { from: ['family@mum.co.uk', 'uncle@familymail.co.uk'], tag: 'Personal' },
  { subj: [/sunday roast/i, /mortgage/i], tag: 'Personal' },
  // Priority: board / urgent / escalation / architecture
  { from: ['hannah@archboard.co.uk', 'janet@finteam.co.uk', 'tom@engteam.io', 'sophie@clientco.com'], tag: 'Priority' },
  { subj: [/urgent/i, /board agenda/i, /board deck/i, /escalat/i, /audit/i, /architecture review/i, /account cancelled/i, /complaint/i, /data migration/i], tag: 'Priority' },
  // Internal
  { from: ['emily@eucompliance.org', 'caroline@eucompliance.org', 'alex@engteam.io', 'priya@customerhq.com'], tag: 'Internal' },
  { subj: [/data residency/i, /compliance/i, /latency/i, /onboarding/i, /privacy filing/i], tag: 'Internal' },
  // Leads (investors / prospects)
  { from: ['james@peakvc.com', 'lucas@customerhq.com'], tag: 'Lead' },
  { subj: [/series b/i, /funding/i, /account cancelled/i, /partnership proposal/i, /feedback:/i], tag: 'Lead' },
];

export function tagFor(msg) {
  const from = ((msg.from || '') + '').toLowerCase();
  const subj = ((msg.subject || '') + '').toLowerCase();
  for (const r of RULES) {
    if (r.from && r.from.some(f => from.includes(f))) return r.tag;
    if (r.subj && r.subj.some(re => re.test(subj))) return r.tag;
  }
  return '';
}
export function normalizeTag(tag) {
  const t = String(tag || '').trim();
  if (!t) return '';
  const map = { invoices: 'Invoice', spam: 'Spam', priority: 'Priority', lead: 'Lead', internal: 'Internal', pr: 'PR', networking: 'Networking', personal: 'Personal', recruitment: 'Recruitment' };
  const key = t.toLowerCase();
  if (map[key]) return map[key];
  const found = TAG_ORDER.find(x => x.toLowerCase() === key);
  return found || (TAG_ORDER.includes(t) ? t : 'Other');
}

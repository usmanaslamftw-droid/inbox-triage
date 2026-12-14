// Identify the person behind an email by the name they sign with, and write a
// short rule-based summary of the relationship. No model, no API key.

const SIGNOFF = String.raw`(?:best regards|best wishes|kind regards|warm regards|warmest regards|many thanks|thanks again|thanks so much|thanks a lot|thank you so much|thank you|all the best|with thanks|take care|talk soon|sincerely yours|yours sincerely|yours truly|sincerely|respectfully|regards|cheers|thanks|thx|best)`;
const SIGNOFF_LINE_RE = new RegExp('^' + SIGNOFF + String.raw`\s*[,.!\-–—]*\s*(.*)$`, 'i');
const SIGNOFF_INLINE_RE = new RegExp(String.raw`(?:^|[.!?]\s+|\s[-–—]\s)` + SIGNOFF + String.raw`\s*[,!\-–—]\s*([^,.!?]{1,40})[.!]?\s*$`, 'i');
const GENERIC_WORDS = new Set(['all', 'everyone', 'team', 'you', 'me', 'us', 'again', 'guys', 'folks', 'sir', 'madam', 'hi', 'hello', 'thanks', 'regards', 'best', 'cheers', 'there', 'in', 'advance', 'the']);
const TITLE_RE = /\b(?:manager|director|engineer|founder|co-?founder|ceo|cto|cfo|coo|vp|vice president|lead|head|designer|developer|consultant|analyst|officer|president|intern|student|recruiter|coordinator|specialist|partner|associate|professor|teacher|instructor|administrator|admin|assistant|executive|owner|representative|support|advisor|architect|scientist|researcher|editor|writer|accountant)\b/i;
const ORG_RE = /\b(?:inc|llc|ltd|limited|co|corp|corporation|company|group|labs|studio|agency|university|college|school|institute|bank|technologies|solutions|systems|partners)\.?$/i;
const FREE_MAIL = /^(?:gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|aol|proton|protonmail|gmx|zoho|mail|yandex)\./i;

export function stripQuoted(body) {
  let text = (body || '').replace(/\r/g, '');
  const cuts = [
    /\n?\s*On [^\n]{0,240}?wrote:/i,          // Gmail / Apple Mail reply header (may be one long line)
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\n_{5,}/,
    /\nFrom:\s.*\n(?:Sent|Date):\s/i,          // Outlook reply header
    /\n>/,                                     // quoted lines
  ];
  for (const re of cuts) {
    const m = text.match(re);
    if (m && m.index > 0) text = text.slice(0, m.index);
  }
  return text.trim();
}

function cleanName(raw) {
  let n = (raw || '').replace(/[“”"*_]/g, '').replace(/\s+/g, ' ').trim().replace(/[.,;:!]+$/, '').trim();
  n = n.replace(/^(?:[-–—~]+\s*)/, '');
  if (!n || n.length > 40 || /[@\d]|https?:|www\./i.test(n)) return '';
  const words = n.split(' ');
  if (words.length > 4) return '';
  if (words.length === 1 && GENERIC_WORDS.has(words[0].toLowerCase())) return '';
  for (const w of words) {
    if (!/^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’.\-]*$/.test(w)) return '';
    const small = /^(?:the|of|and|de|van|von|da|bin|al|el|la|le)$/i.test(w);
    if (!small && !/^[A-ZÀ-Þ]/.test(w)) return '';   // names are capitalised; "IT" / "HR" also pass
  }
  return n;
}

function isContactLine(l) {
  return /@|https?:|www\.|\+?\d[\d\s().\-]{6,}|^sent from my|^get outlook|^confidential/i.test(l);
}

function parseRole(lines) {
  let title = '', org = '';
  for (const l of lines.slice(0, 3)) {
    if (!l || isContactLine(l) || l.length > 80) continue;
    const parts = l.split(/\s*(?:\||·|•|,|\s[-–—]\s|\sat\s|\s@\s)\s*/).filter(Boolean);
    for (const p of parts) {
      if (!title && TITLE_RE.test(p)) title = p;
      else if (!org && (ORG_RE.test(p) || (parts.length > 1 && /^[A-Z]/.test(p) && !TITLE_RE.test(p)))) org = p;
    }
    if (!title && !org && ORG_RE.test(l)) org = l;
  }
  return { title: title.slice(0, 60), org: org.slice(0, 60) };
}

// Returns { name, title, org } from the sign-off at the bottom, or null.
export function extractSignature(body) {
  const text = stripQuoted(body);
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const tail = lines.slice(-10);
  const off = lines.length - tail.length;

  // 1) "-- " signature delimiter followed by a name line
  for (let i = tail.length - 1; i >= 0; i--) {
    if (/^-{2,3}$/.test(tail[i]) && tail[i + 1]) {
      const name = cleanName(tail[i + 1]);
      if (name) return { name, ...parseRole(lines.slice(off + i + 2)) };
    }
  }
  // 2) a sign-off line ("Best,", "Thanks, Sarah") with the name on it or below it
  for (let i = tail.length - 1; i >= 0; i--) {
    const m = tail[i].match(SIGNOFF_LINE_RE);
    if (!m) continue;
    const rest = m[1].trim();
    if (rest) {
      const name = cleanName(rest);
      if (name) return { name, ...parseRole(lines.slice(off + i + 1)) };
      if (rest.split(' ').length > 4) continue; // "Thanks for the update ..." is a sentence, not a sign-off
    }
    if (tail[i + 1]) {
      const name = cleanName(tail[i + 1]);
      if (name) return { name, ...parseRole(lines.slice(off + i + 2)) };
    }
  }
  // 3) a bare name on its own last line, after a blank line: "...\n\nSarah"
  const raw = text.split('\n').map(l => l.trim());
  while (raw.length && !raw[raw.length - 1]) raw.pop();
  if (raw.length >= 3 && raw[raw.length - 2] === '') {
    const last = raw[raw.length - 1];
    const name = last.split(' ').length <= 3 ? cleanName(last) : '';
    if (name) return { name, title: '', org: '' };
  }
  // 4) sign-off at the end of the last sentence: "All set. Regards, IT."
  for (const l of tail.slice(-2).reverse()) {
    const m = l.match(SIGNOFF_INLINE_RE);
    if (m) { const name = cleanName(m[1]); if (name) return { name, title: '', org: '' }; }
  }
  return null;
}

// Body text without the quoted thread and without the signature block.
export function excerptOf(body) {
  const lines = stripQuoted(body).split('\n').map(l => l.trim());
  let end = lines.length;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 10); i--) {
    const m = lines[i].match(SIGNOFF_LINE_RE);
    const isSignoff = m && (!m[1].trim() || cleanName(m[1]));
    if (isSignoff || /^-{2,3}$/.test(lines[i])) { end = i; break; }
  }
  const kept = lines.slice(0, end);
  while (kept.length && !kept[kept.length - 1]) kept.pop();
  if (end === lines.length && kept.length >= 3 && kept[kept.length - 2] === '' && kept[kept.length - 1].split(' ').length <= 3 && cleanName(kept[kept.length - 1])) kept.pop();
  return kept.join(' ').replace(/\s+/g, ' ').replace(SIGNOFF_INLINE_RE, '').trim().slice(0, 600);
}

export function orgFromDomain(email) {
  const domain = (email.split('@')[1] || '').toLowerCase();
  if (!domain || FREE_MAIL.test(domain)) return '';
  const label = domain.split('.').slice(-2, -1)[0] || '';
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
}

export function personKey(name, email) {
  const n = (name || '').toLowerCase().replace(/[^a-z0-9À-ÿ ]+/g, '').replace(/\s+/g, ' ').trim();
  return n ? 'n:' + n : 'e:' + (email || '').toLowerCase();
}

// ---- relationship summary ----

const KINDS = [
  ['customer', /\b(?:log ?in|locked out|charged|refund|cancel(?:l?ing|led)?|not working|broken|bug|error|export|my account|subscription|billing|support ticket|help me|please help)\b/gi,
    'a customer who comes to you for help with their account'],
  ['vendor', /\b(?:invoice|quote|quotation|pricing|contract|renewal|proposal|purchase order|payment terms|vendor|supplier)\b/gi,
    'a vendor or business contact you handle contracts and billing with'],
  ['service', /\b(?:laptop|equipment|it team|access to|accounts? (?:set ?up|created)|set up the|new starter|password reset|hardware)\b/gi,
    'an internal team that supports your work, such as IT or operations'],
  ['recruiting', /\b(?:interview|candidate|resume|cv|position|job offer|offer letter|hiring|application)\b/gi,
    'a recruiting contact, around candidates and interviews'],
  ['learning', /\b(?:course|assignment|bootcamp|class|lecture|mentor|homework|grade|module|cohort)\b/gi,
    'someone from your studies or training'],
  ['partner', /\b(?:investor|investment|funding|partnership|collaborat\w*|pilot)\b/gi,
    'a potential partner or investor'],
  ['personal', /\b(?:dinner|birthday|family|weekend|vacation|holiday|coffee|catch up)\b/gi,
    'a personal contact'],
  ['colleague', /\b(?:team|meeting|sync|standup|project|deck|review|office|onboarding|deadline|sprint|roadmap|party|agenda|slides|report)\b/gi,
    'a colleague you work with'],
];

function cleanSubject(s) { return (s || '').replace(/^(?:\s*(?:re|fwd?|fw)\s*:\s*)+/i, '').trim(); }
function fmtDay(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
function daysAgo(iso, now) {
  const d = Date.parse(iso);
  return Number.isFinite(d) ? Math.max(0, Math.floor((now - d) / 86400000)) : null;
}
function list(items) {
  return items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

// person: { name, title, org, emails[] }, msgs: newest first [{ date, subject, excerpt, category, next_step, crucial, urgent }]
export function relationshipSummary(person, msgs, { ownEmail = '', now = Date.now() } = {}) {
  if (!msgs.length) return '';
  const first = person.name.split(' ')[0];
  const isTeam = /^[A-Z]{2,4}$/.test(person.name) || /\bteam\b/i.test(person.name);
  const who = isTeam ? person.name : first;

  const hay = msgs.map(m => m.subject + ' ' + (m.excerpt || '')).join(' \n ');
  let best = null;
  for (const [kind, re, phrase] of KINDS) {
    const hits = (hay.match(re) || []).length;
    if (hits && (!best || hits > best.hits)) best = { kind, hits, phrase };
  }
  let kindPhrase = best ? best.phrase : 'a professional contact';
  const ownOrg = orgFromDomain(ownEmail);
  const theirOrg = person.org || orgFromDomain(person.emails[0] || '');
  if (ownOrg && theirOrg && ownOrg.toLowerCase() === theirOrg.toLowerCase() && (!best || best.kind === 'colleague')) {
    kindPhrase = 'a colleague at ' + theirOrg;
  }
  const role = [person.title, person.org].filter(Boolean).join(', ');
  const s = [];
  s.push(`${person.name}${role ? ' (' + role + ')' : ''} looks like ${kindPhrase}.`);

  const n = msgs.length;
  const cats = {};
  for (const m of msgs) cats[m.category] = (cats[m.category] || 0) + 1;
  const top = Object.entries(cats).sort((a, b) => b[1] - a[1])[0][0];
  const many = {
    action: 'mostly sends requests that need you to act',
    reply: 'mostly asks you questions',
    wait: 'usually owes you an update',
    fyi: 'mostly keeps you in the loop',
  };
  const one = {
    action: 'it asks you to do something',
    reply: 'it asks you a question',
    wait: 'it promises an update',
    fyi: 'it is for your information',
  };
  const oldest = msgs[msgs.length - 1].date;
  const urgentCount = msgs.filter(m => m.urgent).length;
  if (n === 1) {
    s.push(`You have one email from ${who} so far (${fmtDay(oldest)}), and ${urgentCount ? 'it is urgent' : (one[top] || 'it is a general note')}.`);
  } else {
    s.push(`You have ${n} emails from ${who} since ${fmtDay(oldest)}. ${who} ${many[top] || 'writes to you now and then'}${urgentCount / n >= 0.3 ? ', often with urgency' : ''}.`);
  }

  const subjects = [...new Set(msgs.map(m => cleanSubject(m.subject)).filter(Boolean))].slice(0, 3);
  if (subjects.length) s.push(`${subjects.length === 1 ? 'Thread' : 'Recent threads'}: ${list(subjects.map(x => '“' + x + '”'))}.`);

  const open = msgs.find(m => m.crucial);
  if (open && open.next_step) {
    const step = open.next_step.replace(/^Do:\s*/i, '').replace(/^Reply:\s*answer the question/i, `reply to “${cleanSubject(open.subject)}”`);
    s.push(`Open item: ${step.charAt(0).toLowerCase() + step.slice(1)}.`);
  }

  const ago = daysAgo(msgs[0].date, now);
  if (ago !== null) {
    if (ago === 0) s.push('Last contact was today.');
    else if (ago <= 30) s.push(`Last contact was ${ago} day${ago === 1 ? '' : 's'} ago.`);
    else s.push(`It has been ${ago} days since you last heard from ${who}, so it may be a good time to check in.`);
  }
  return s.join(' ');
}

// Formats the morning summary (Slack mrkdwn) from triaged emails.
// Structured by tag (Priority, Lead, Internal, ...) and kept brief.
export const AREA_LABEL = { Priority: 'Priority', Lead: 'Lead', Internal: 'Internal', Recruitment: 'Recruitment', PR: 'PR', Networking: 'Networking', Invoice: 'Invoice', Personal: 'Personal', Spam: 'Spam', Other: 'Other' };
export const AREA_ORDER = ['Priority', 'Lead', 'Internal', 'Recruitment', 'PR', 'Networking', 'Invoice', 'Personal', 'Spam', 'Other'];

export function buildMorningSummary(raw, insights = []) {
  // Defensive dedupe: identical message ids appear once.
  const seen = new Set();
  const emails = [];
  for (const e of raw) {
    const k = e.id || (String(e.subject || '') + '|' + String(e.from_raw || e.who || ''));
    if (seen.has(k)) continue;
    seen.add(k); emails.push(e);
  }
  const counts = { action: 0, reply: 0, wait: 0, fyi: 0, noise: 0 };
  for (const e of emails) counts[e.category] = (counts[e.category] || 0) + 1;
  const needs = emails.filter(e => e.category === 'action' || e.category === 'reply');
  const urgent = emails.filter(e => e.urgent);
  const head = emails.length + ' emails · ' + needs.length + ' need your action' + (urgent.length ? ' · ' + urgent.length + ' urgent' : '');
  const text = ['*Morning inbox summary*', head, ''];
  if (needs.length) {
    text.push('*Needs your action*');
    let shown = 0;
    const NEED_CAP = 15;
    for (const tag of AREA_ORDER) {
      const g = needs.filter(e => (e.tag || 'Other') === tag);
      if (!g.length) continue;
      text.push('*' + AREA_LABEL[tag] + '*');
      for (const e of g) {
        if (shown >= NEED_CAP) break;
        const pfx = e.urgent ? '🔴 ' : '';
        const due = e.due ? '  _(due ' + e.due + ')_' : '';
        text.push('• ' + pfx + e.who + ' — ' + (e.subject || '(no subject)'));
        text.push('  ' + (e.nextStep || e.oneLine) + due);
        shown++;
      }
    }
    if (needs.length > shown) text.push('_… and ' + (needs.length - shown) + ' more need your action — see the tags in Gmail._');
    text.push('');
  }
  const rest = emails.filter(e => e.category !== 'action' && e.category !== 'reply' && e.category !== 'noise');
  if (rest.length) {
    text.push('*By category*');
    for (const tag of AREA_ORDER) {
      const g = rest.filter(e => (e.tag || 'Other') === tag);
      if (!g.length) continue;
      const names = [...new Set(g.map(e => e.who).filter(Boolean))].slice(0, 4).join(', ');
      text.push('• ' + AREA_LABEL[tag] + ' ' + g.length + (names ? ' — ' + names : ''));
    }
    text.push('');
  }
  const noise = emails.filter(e => e.category === 'noise').length;
  if (noise) text.push('_' + noise + ' noise ' + (noise === 1 ? 'email' : 'emails') + ' filtered out._');
  const notes = insights.filter(Boolean).slice(0, 3);
  if (notes.length) { text.push(''); text.push('*Insights*'); for (const n of notes) text.push('• ' + n); }
  text.push('');
  text.push('_' + counts.action + ' action, ' + counts.reply + ' reply, ' + counts.wait + ' wait, ' + counts.fyi + ' FYI, ' + counts.noise + ' noise._');
  return { text: text.join('\n'), needs: needs.length, urgent: urgent.length, insights: insights.filter(Boolean).slice(0, 3) };
}

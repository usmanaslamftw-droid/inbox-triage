// Formats the morning summary (Slack mrkdwn) from triaged emails.
export const AREA_LABEL = { client: 'Clients', lead: 'Leads', sales: 'Sales', partner: 'Partners', internal: 'Internal', marketing: 'Marketing', vendor: 'Vendors', recruiting: 'Recruiting', personal: 'Personal', other: 'Other' };
export const AREA_ORDER = ['client', 'lead', 'sales', 'partner', 'internal', 'marketing', 'vendor', 'recruiting', 'personal', 'other'];

export function buildMorningSummary(emails, insights = []) {
  const counts = { action: 0, reply: 0, wait: 0, fyi: 0, noise: 0 };
  for (const e of emails) counts[e.category] = (counts[e.category] || 0) + 1;
  const needs = emails.filter(e => (e.category === 'action' || e.category === 'reply'));
  const urgent = emails.filter(e => e.urgent);
  const head = emails.length + ' emails · ' + needs.length + ' need your action' + (urgent.length ? ' · ' + urgent.length + ' urgent' : '');
  const text = ['*Morning inbox summary*', head, ''];
  if (needs.length) {
    text.push('*Needs your action*');
    for (const e of needs) {
      text.push('• ' + (e.urgent ? '🔴 ' : '') + '*' + e.who + '* — ' + (e.subject || '(no subject)') + '\n  ' + (e.nextStep || e.oneLine) + (e.due ? '  _(due ' + e.due + ')_' : ''));
    }
    text.push('');
  }
  const rest = emails.filter(e => !needs.includes(e) && e.category !== 'noise');
  if (rest.length) {
    text.push('*Everything else, by relationship*');
    for (const area of AREA_ORDER) {
      const group = rest.filter(e => (e.area || 'other') === area);
      if (!group.length) continue;
      text.push('_' + AREA_LABEL[area] + '_');
      for (const e of group.slice(0, 6)) text.push('• ' + e.who + ' — ' + (e.oneLine || e.subject || '(no subject)') + '  _(' + e.category + ')_');
    }
    text.push('');
  }
  const noise = emails.filter(e => e.category === 'noise').length;
  if (noise) text.push('_' + noise + ' noise ' + (noise === 1 ? 'email' : 'emails') + ' filtered out._');
  const notes = insights.filter(Boolean).slice(0, 4);
  if (notes.length) { text.push(''); text.push('*Insights*'); for (const n of notes) text.push('• ' + n); }
  text.push('');
  text.push('_' + counts.action + ' action, ' + counts.reply + ' reply, ' + counts.wait + ' wait, ' + counts.fyi + ' FYI, ' + counts.noise + ' noise._');
  return { text: text.join('\n'), needs: needs.length, urgent: urgent.length, insights: insights.filter(Boolean).slice(0, 4) };
}

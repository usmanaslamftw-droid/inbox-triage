// Formats the morning summary (Slack mrkdwn) from triaged emails.
export function buildMorningSummary(emails) {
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
  const rest = emails.filter(e => !needs.includes(e));
  if (rest.length) {
    text.push('*Everything else (' + rest.length + ')*');
    for (const e of rest.slice(0, 12)) text.push('• ' + e.who + ' — ' + (e.oneLine || e.subject || '(no subject)') + '  _(' + e.category + ')_');
    if (rest.length > 12) text.push('_…and ' + (rest.length - 12) + ' more._');
  }
  text.push('');
  text.push('_' + counts.action + ' action, ' + counts.reply + ' reply, ' + counts.wait + ' wait, ' + counts.fyi + ' FYI, ' + counts.noise + ' noise._');
  return { text: text.join('\n'), needs: needs.length, urgent: urgent.length };
}

// Small text helpers: trim emails before they are sent to the AI, and parse senders.

// Drop the quoted thread under a reply so only the new message is sent.
export function stripQuoted(body) {
  let text = (body || '').replace(/\r/g, '');
  const cuts = [
    /\n?\s*On [^\n]{0,240}?wrote:/i,          // Gmail / Apple Mail reply header
    /\n-{2,}\s*Original Message\s*-{2,}/i,
    /\n_{5,}/,
    /\nFrom:\s.*\n(?:Sent|Date):\s/i,          // Outlook reply header
    /\n>/,                                     // quoted lines
  ];
  for (const re of cuts) {
    const m = text.match(re);
    if (m && m.index > 0) text = text.slice(0, m.index);
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

export function parseSender(from) {
  const angle = (from || '').match(/<([^>]+)>/);
  const email = (angle ? angle[1] : (from || '').trim()).toLowerCase().replace(/^mailto:/, '');
  let name = (from || '').replace(/<[^>]+>/, '').trim().replace(/^["']|["']$/g, '').trim();
  if (!name || name.includes('@')) name = '';
  return { email, name: name.slice(0, 80) };
}

export function personKey(name, email) {
  const n = (name || '').toLowerCase().replace(/[^a-z0-9À-ÿ ]+/g, '').replace(/\s+/g, ' ').trim();
  return n ? 'n:' + n : 'e:' + (email || '').toLowerCase();
}

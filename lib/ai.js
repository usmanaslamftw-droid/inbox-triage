// Optional AI relationship summaries via Google's Gemini API (free tier key from
// https://aistudio.google.com/apikey). The rule-based summary is always kept as
// the fallback; any AI error leaves it in place.

const API_BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
export const MODEL = (process.env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim();
const BATCH = 12;            // people per request
const MAX_REQUESTS = 3;      // per run, to stay well inside free-tier daily limits
const MSGS_PER_PERSON = 8;
const EXCERPT_CHARS = 400;

function promptFor(people, ownEmail) {
  const lines = [
    `You write short relationship notes for a personal CRM. The inbox owner is ${ownEmail || 'the user'}; address them as "you".`,
    'For each person below, write 2-4 plain sentences: who they likely are to the owner (colleague, client, vendor, recruiter, friend, IT team, etc.), what they usually email about or want, and anything still open. Only use what the emails show; say "likely" when guessing. No greetings, no bullet points, no markdown.',
    'Return JSON only: an array of {"id": <number>, "summary": "<text>"} with one entry per person.',
    '',
  ];
  for (const p of people) {
    const role = [p.title, p.org].filter(Boolean).join(', ');
    lines.push(`### Person id=${p.id}: ${p.name}${role ? ' (' + role + ')' : ''} <${p.emails.join(', ')}>, ${p.count} emails`);
    for (const m of p.msgs) {
      lines.push(`- ${String(m.date).slice(0, 10)} | ${m.subject} | ${(m.excerpt || m.snippet || '').replace(/\s+/g, ' ').slice(0, EXCERPT_CHARS)}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function callGemini(apiKey, prompt) {
  const r = await fetch(`${API_BASE}/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = body?.error?.message || ('HTTP ' + r.status);
    const err = new Error(r.status === 429 ? 'Free-tier limit reached for now (' + msg.slice(0, 120) + ')' : msg.slice(0, 200));
    err.status = r.status;
    throw err;
  }
  const text = (body?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  return text;
}

function parseSummaries(text) {
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const arr = JSON.parse(clean);
  if (!Array.isArray(arr)) throw new Error('AI reply was not a list');
  return arr.filter(x => x && Number.isInteger(Number(x.id)) && typeof x.summary === 'string' && x.summary.trim())
    .map(x => ({ id: Number(x.id), summary: x.summary.trim().slice(0, 1200) }));
}

// Quick key check: one tiny request.
export async function testKey(apiKey) {
  const text = await callGemini(apiKey, 'Return JSON only: [{"id": 1, "summary": "ok"}]');
  parseSummaries(text);
  return true;
}

// candidates: [{ id, name, title, org, emails, count, sig, msgs }]
// Returns { done: [{id, summary, sig}], error }
export async function summarizePeople(apiKey, candidates, ownEmail) {
  const done = [];
  let error = '';
  for (let i = 0, req = 0; i < candidates.length && req < MAX_REQUESTS; i += BATCH, req++) {
    const batch = candidates.slice(i, i + BATCH).map(p => ({ ...p, msgs: p.msgs.slice(0, MSGS_PER_PERSON) }));
    try {
      const got = parseSummaries(await callGemini(apiKey, promptFor(batch, ownEmail)));
      for (const g of got) {
        const p = batch.find(b => b.id === g.id);
        if (p) done.push({ id: p.id, summary: g.summary, sig: p.sig });
      }
    } catch (e) {
      error = e.message;
      break; // stop on quota/auth errors; rules summaries stay in place
    }
  }
  return { done, error };
}

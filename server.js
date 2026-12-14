import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { triageAll, buildMorningSummary } from './public/triage.js';
import { extractSignature, excerptOf, personKey, relationshipSummary } from './lib/people.js';
import { summarizePeople, testKey, MODEL as AI_MODEL } from './lib/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// $DATA_DIR is the durable writable location on the platform; fall back to a
// writable local folder, then to a temp folder if the app root is read-only.
function pickDataDir() {
  const candidates = [process.env.DATA_DIR, '/data', '/root/inbox-triage-data', path.join(__dirname, 'data'), path.join(os.tmpdir(), 'inbox-triage-data')].filter(Boolean);
  for (const dir of candidates) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '.probe'), 'ok'); fs.rmSync(path.join(dir, '.probe')); return dir; } catch {}
  }
  return os.tmpdir();
}
const DATA_DIR = pickDataDir();
console.log('[data] using ' + DATA_DIR);
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const REVOKE_URL = process.env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke';
const GMAIL_API = process.env.GMAIL_API_BASE || 'https://gmail.googleapis.com';
const SLACK_BASE = process.env.SLACK_RELAY_BASE || ''; // test hook: rewrites hooks.slack.com for local mocks
// The public callback URL registered in Google Cloud. Behind the platform proxy
// the Host header can be an internal name, so never build it from Host alone.
const ENV_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const ENV_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://inbox-triage-summary.apps.argus.hermessi.com').replace(/\/$/, '');
function redirectUri(req) {
  if (process.env.OAUTH_REDIRECT) return process.env.OAUTH_REDIRECT;
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  if (/^localhost(:\d+)?$|^127\.0\.0\.1(:\d+)?$/.test(host)) return 'http://' + host + '/oauth2callback';
  return PUBLIC_URL + '/oauth2callback';
}
const app = express();
const PORT = process.env.PORT || 8080;

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec(`CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  client_id TEXT DEFAULT '',
  refresh_token TEXT DEFAULT '',
  access_token TEXT DEFAULT '',
  access_expires_at INTEGER DEFAULT 0,
  gmail_email TEXT DEFAULT '',
  slack_webhook TEXT DEFAULT '',
  daily_enabled INTEGER DEFAULT 0,
  schedule_time TEXT DEFAULT '08:00',
  timezone TEXT DEFAULT 'Asia/Karachi',
  last_run_at TEXT DEFAULT '',
  last_run_status TEXT DEFAULT '',
  last_summary TEXT DEFAULT '',
  last_run_emails INTEGER DEFAULT 0,
  last_run_needs INTEGER DEFAULT 0,
  last_success_date TEXT DEFAULT '',
  oauth_state TEXT DEFAULT '',
  oauth_verifier TEXT DEFAULT '',
  oauth_client_id TEXT DEFAULT '',
  oauth_client_secret TEXT DEFAULT ''
)`);
db.exec(`CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  last_contact_at TEXT DEFAULT '',
  first_seen_at TEXT DEFAULT '',
  email_count INTEGER DEFAULT 0,
  crucial_count INTEGER DEFAULT 0,
  topics TEXT DEFAULT '[]',
  last_subject TEXT DEFAULT '',
  updated_at TEXT DEFAULT ''
)`);
db.exec(`CREATE TABLE IF NOT EXISTS contact_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  gmail_msg_id TEXT NOT NULL UNIQUE,
  date TEXT DEFAULT '',
  subject TEXT DEFAULT '',
  snippet TEXT DEFAULT '',
  category TEXT DEFAULT '',
  next_step TEXT DEFAULT '',
  crucial INTEGER DEFAULT 0,
  ingested_at TEXT DEFAULT ''
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_contact_messages_contact ON contact_messages(contact_id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_contact_messages_date ON contact_messages(date)');
// People are keyed by the name they sign with (falling back to the sender).
// The older email-keyed contacts tables above are left in place but unused.
db.exec(`CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  signed INTEGER DEFAULT 0,
  title TEXT DEFAULT '',
  org TEXT DEFAULT '',
  emails TEXT DEFAULT '[]',
  first_contact_at TEXT DEFAULT '',
  last_contact_at TEXT DEFAULT '',
  email_count INTEGER DEFAULT 0,
  crucial_count INTEGER DEFAULT 0,
  topics TEXT DEFAULT '[]',
  last_subject TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  updated_at TEXT DEFAULT ''
)`);
db.exec(`CREATE TABLE IF NOT EXISTS person_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES people(id),
  gmail_msg_id TEXT NOT NULL UNIQUE,
  from_email TEXT DEFAULT '',
  signed_name TEXT DEFAULT '',
  date TEXT DEFAULT '',
  subject TEXT DEFAULT '',
  snippet TEXT DEFAULT '',
  excerpt TEXT DEFAULT '',
  category TEXT DEFAULT '',
  next_step TEXT DEFAULT '',
  crucial INTEGER DEFAULT 0,
  urgent INTEGER DEFAULT 0,
  ingested_at TEXT DEFAULT ''
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_person_messages_person ON person_messages(person_id)');
for (const col of ['ai_summary TEXT DEFAULT \'\'', 'ai_sig TEXT DEFAULT \'\'', 'ai_at TEXT DEFAULT \'\'']) {
  try { db.exec('ALTER TABLE people ADD COLUMN ' + col); } catch {} // already added
}
db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT DEFAULT \'\')');
const kvGet = (k) => (db.prepare('SELECT value FROM kv WHERE key = ?').get(k) || {}).value || '';
const kvSet = (k, v) => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const ENV_GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();
const aiKey = () => ENV_GEMINI_KEY || kvGet('gemini_api_key');

const getRow = () => db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
const save = (patch) => {
  const row = getRow();
  const next = { ...row, ...patch };
  db.prepare(`INSERT INTO settings (id, client_id, refresh_token, access_token, access_expires_at, gmail_email, slack_webhook, daily_enabled, schedule_time, timezone, last_run_at, last_run_status, last_summary, last_run_emails, last_run_needs, last_success_date, oauth_state, oauth_verifier, oauth_client_id, oauth_client_secret)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      client_id=excluded.client_id, refresh_token=excluded.refresh_token, access_token=excluded.access_token,
      access_expires_at=excluded.access_expires_at, gmail_email=excluded.gmail_email, slack_webhook=excluded.slack_webhook,
      daily_enabled=excluded.daily_enabled, schedule_time=excluded.schedule_time, timezone=excluded.timezone,
      last_run_at=excluded.last_run_at, last_run_status=excluded.last_run_status, last_summary=excluded.last_summary,
      last_run_emails=excluded.last_run_emails, last_run_needs=excluded.last_run_needs, last_success_date=excluded.last_success_date,
      oauth_state=excluded.oauth_state, oauth_verifier=excluded.oauth_verifier, oauth_client_id=excluded.oauth_client_id, oauth_client_secret=excluded.oauth_client_secret`)
    .run(next.client_id || '', next.refresh_token || '', next.access_token || '', next.access_expires_at || 0,
      next.gmail_email || '', next.slack_webhook || '', next.daily_enabled ? 1 : 0, next.schedule_time || '08:00',
      next.timezone || 'Asia/Karachi', next.last_run_at || '', next.last_run_status || '', next.last_summary || '',
      next.last_run_emails || 0, next.last_run_needs || 0, next.last_success_date || '', next.oauth_state || '', next.oauth_verifier || '', next.oauth_client_id || '', next.oauth_client_secret || '');
  return getRow();
};

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const b64urlDecode = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}
function walkText(payload, out) {
  if (!payload) return out;
  if (payload.mimeType === 'text/plain' && payload.body && payload.body.data) out.push(b64urlDecode(payload.body.data));
  else if (payload.mimeType === 'text/html' && payload.body && payload.body.data) out.push(stripHtml(b64urlDecode(payload.body.data)));
  for (const part of payload.parts || []) walkText(part, out);
  return out;
}
function headerOf(payload, name) {
  return (payload.headers || []).find(h => h.name && h.name.toLowerCase() === name.toLowerCase())?.value || '';
}
function cleanSnippet(s) {
  return (s || '').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim().slice(0, 320);
}
function messageFromFull(full) {
  const payload = full.payload || {};
  return {
    id: full.id,
    from: headerOf(payload, 'from'),
    to: headerOf(payload, 'to'),
    subject: headerOf(payload, 'subject'),
    date: headerOf(payload, 'date'),
    snippet: cleanSnippet(full.snippet),
    body: walkText(payload, []).join('\n').slice(0, 20000),
  };
}
function msgText(msg) {
  return 'From: ' + msg.from + (msg.to ? '\nTo: ' + msg.to : '') + '\nSubject: ' + msg.subject + (msg.date ? '\nDate: ' + msg.date : '') + '\n\n' + msg.body;
}
function isoDate(headerDate, fallback) {
  const d = headerDate ? Date.parse(headerDate) : NaN;
  return Number.isFinite(d) ? new Date(d).toISOString() : fallback;
}

async function gmailToken() {
  const row = getRow();
  if (!row.refresh_token && !row.access_token) throw new Error('Gmail not connected');
  if (Date.now() < (row.access_expires_at || 0) && row.access_token) return row.access_token;
  if (!row.refresh_token) throw new Error('Gmail session expired — reconnect in Settings');
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: row.refresh_token, client_id: row.client_id, ...((row.oauth_client_secret || (row.client_id === ENV_CLIENT_ID && ENV_CLIENT_SECRET)) ? { client_secret: row.oauth_client_secret || ENV_CLIENT_SECRET } : {}), grant_type: 'refresh_token' }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Gmail refresh failed: ' + (d.error_description || d.error || r.status));
  save({ access_token: d.access_token, access_expires_at: Date.now() + (d.expires_in || 3600) * 1000 - 60000 });
  return d.access_token;
}

async function fetchInboxMessages(maxResults = 100) {
  const access = await gmailToken();
  const q = new URLSearchParams({ maxResults: String(maxResults), q: 'in:inbox' });
  const listResp = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + q, {
    headers: { Authorization: 'Bearer ' + access },
  });
  if (listResp.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
  if (!listResp.ok) throw new Error('Gmail list failed: ' + listResp.status);
  const list = await listResp.json().catch(() => ({}));
  const out = [];
  for (const m of (list.messages || []).slice(0, maxResults)) {
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + m.id + '?format=full', {
      headers: { Authorization: 'Bearer ' + access },
    });
    if (!r.ok) continue;
    const full = await r.json().catch(() => ({}));
    const msg = messageFromFull(full);
    if (!msg.from && !msg.subject && !msg.body) continue;
    out.push(msg);
  }
  return out;
}

function parseContact(from) {
  const angle = from.match(/<([^>]+)>/);
  const email = (angle ? angle[1] : from.trim()).toLowerCase().replace(/^mailto:/, '');
  let name = from.replace(/<[^>]+>/, '').trim().replace(/^["']|["']$/g, '').trim();
  const hasName = !!name && !name.includes('@');
  if (!hasName) name = email.split('@')[0].replace(/[._-]+/g, ' ');
  name = name.replace(/\b\w/g, c => c.toUpperCase());
  return { email, name: name.slice(0, 80), hasName };
}

const STOPWORDS = new Set("the,to,and,for,of,a,in,on,at,by,with,from,as,is,are,be,been,was,were,this,that,these,those,it,its,you,your,we,our,us,they,their,them,he,she,his,her,i,me,my,have,has,had,will,would,can,could,should,do,does,did,not,no,or,so,if,but,please,re,hi,hello,dear,thanks,thank,regards,reply,re,fw,fwd,meeting,update,email,emails,see,get,let,know,good,great,new,week,tomorrow,today,etc,just,one,time,day,work,going,morning,afternoon,night,i'm,i've,we're,it's,about,what,how,out,any,all,also,need,want,via,here".split(","));
function topicsFor(subjects) {
  const counts = {};
  for (const s of subjects) {
    for (const w of s.toLowerCase().split(/[^a-z0-9']+/)) {
      if (w.length < 3 || STOPWORDS.has(w)) continue;
      counts[w] = (counts[w] || 0) + 1;
    }
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w]) => w);
}

// ---- CRM ingest ----
// A person is identified by the name signed at the bottom of the email. With
// no sign-off, the sender's display name (or address) is used instead.
function identify(msg) {
  const c = parseContact(msg.from);
  const sig = extractSignature(msg.body);
  let name = sig ? sig.name : c.name;
  // "Sarah" signed by "Sarah Malik <...>" keeps the fuller name.
  if (sig && !sig.name.includes(' ') && c.hasName && c.name.toLowerCase().startsWith(sig.name.toLowerCase() + ' ')) name = c.name;
  // A first name alone joins the one person with that first name who wrote from the same address.
  if (sig && !name.includes(' ')) {
    const like = db.prepare(`SELECT name FROM people WHERE lower(name) LIKE ? AND emails LIKE ?`).all(name.toLowerCase() + ' %', '%"' + c.email + '"%');
    if (like.length === 1) name = like[0].name;
  }
  const key = (sig || c.hasName) ? personKey(name, c.email) : personKey('', c.email);
  return { key, name, email: c.email, signed: sig ? 1 : 0, signedName: sig ? sig.name : '', title: sig ? sig.title : '', org: sig ? sig.org : '' };
}

function ingestMessages(msgs, runAt) {
  const upsert = db.prepare(`INSERT INTO people (key, name, signed, title, org, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      name = CASE WHEN excluded.signed >= people.signed AND length(excluded.name) >= length(people.name) THEN excluded.name ELSE people.name END,
      signed = MAX(people.signed, excluded.signed),
      title = COALESCE(NULLIF(excluded.title, ''), people.title),
      org = COALESCE(NULLIF(excluded.org, ''), people.org),
      updated_at = excluded.updated_at`);
  const getPerson = db.prepare('SELECT id FROM people WHERE key = ?');
  const insMsg = db.prepare(`INSERT OR IGNORE INTO person_messages (person_id, gmail_msg_id, from_email, signed_name, date, subject, snippet, excerpt, category, next_step, crucial, urgent, ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  let added = 0;
  for (const msg of msgs) {
    if (!msg.from) continue;
    const t = triageAll(msgText(msg))[0];
    if (!t || t.category === 'noise') continue;
    const who = identify(msg);
    upsert.run(who.key, who.name, who.signed, who.title, who.org, runAt);
    const personId = getPerson.get(who.key).id;
    db.prepare(`UPDATE people SET emails = json_insert(emails, '$[#]', ?) WHERE id = ? AND NOT EXISTS (SELECT 1 FROM json_each(people.emails) WHERE value = ?)`).run(who.email, personId, who.email);
    const res = insMsg.run(personId, msg.id, who.email, who.signedName, isoDate(msg.date, runAt), msg.subject.slice(0, 300), msg.snippet,
      excerptOf(msg.body), t.category, t.nextStep, t.needsYou ? 1 : 0, t.urgent ? 1 : 0, runAt);
    if (res.changes > 0) added++;
  }
  refreshPeople(runAt);
  return added;
}

function refreshPeople(runAt) {
  const ownEmail = getRow().gmail_email || '';
  const msgsOf = db.prepare('SELECT * FROM person_messages WHERE person_id = ? ORDER BY date DESC LIMIT 60');
  const agg = db.prepare('SELECT COUNT(*) n, SUM(crucial) c, MIN(date) first FROM person_messages WHERE person_id = ?');
  // Fold "Hamza" into "Hamza Raza" when exactly one full name matches and they share an address,
  // whichever email arrived first.
  const people = db.prepare('SELECT id, name, emails FROM people').all();
  for (const p of people) {
    if (p.name.includes(' ')) continue;
    const mine = JSON.parse(p.emails || '[]');
    const full = people.filter(o => o.id !== p.id && o.name.toLowerCase().startsWith(p.name.toLowerCase() + ' ')
      && JSON.parse(o.emails || '[]').some(e => mine.includes(e)));
    if (full.length !== 1) continue;
    db.prepare('UPDATE person_messages SET person_id = ? WHERE person_id = ?').run(full[0].id, p.id);
    db.prepare(`UPDATE people SET email_count = 0, crucial_count = 0 WHERE id = ?`).run(p.id);
  }
  const upd = db.prepare(`UPDATE people SET emails = ?, first_contact_at = ?, last_contact_at = ?, email_count = ?, crucial_count = ?,
    topics = ?, last_subject = ?, summary = ?, updated_at = ? WHERE id = ?`);
  for (const p of db.prepare('SELECT * FROM people').all()) {
    const msgs = msgsOf.all(p.id);
    if (!msgs.length) continue;
    const a = agg.get(p.id);
    const emails = [...new Set(msgs.map(m => m.from_email).filter(Boolean))];
    const topics = topicsFor(msgs.map(m => m.subject + ' ' + m.excerpt));
    const summary = relationshipSummary({ name: p.name, title: p.title, org: p.org, emails }, msgs, { ownEmail });
    upd.run(JSON.stringify(emails), a.first || '', msgs[0].date, a.n, a.c || 0, JSON.stringify(topics), msgs[0].subject, summary, runAt, p.id);
  }
}

// Optional AI summaries: only people whose emails changed since their last AI summary,
// newest first; capped per run so a free-tier key lasts. Rules summary stays as fallback.
let aiRunning = false;
async function refreshAiSummaries(force = false) {
  const key = aiKey();
  if (!key || aiRunning) return { skipped: true };
  aiRunning = true;
  try {
    const msgsOf = db.prepare('SELECT date, subject, snippet, excerpt FROM person_messages WHERE person_id = ? ORDER BY date DESC LIMIT 8');
    const rows = db.prepare('SELECT * FROM people WHERE email_count > 0 ORDER BY last_contact_at DESC').all();
    const candidates = [];
    for (const r of rows) {
      const sig = `${r.email_count}|${r.last_contact_at}|${r.name}`;
      if (!force && r.ai_sig === sig && r.ai_summary) continue;
      candidates.push({ id: r.id, name: r.name, title: r.title, org: r.org, emails: JSON.parse(r.emails || '[]'), count: r.email_count, sig, msgs: msgsOf.all(r.id) });
    }
    if (!candidates.length) return { updated: 0, pending: 0 }; // nothing changed; keep the last status
    const { done, error } = await summarizePeople(key, candidates, getRow().gmail_email || '');
    const upd = db.prepare('UPDATE people SET ai_summary = ?, ai_sig = ?, ai_at = ? WHERE id = ?');
    const at = new Date().toISOString();
    for (const d of done) upd.run(d.summary, d.sig, at, d.id);
    const st = { at, updated: done.length, pending: candidates.length - done.length, error };
    kvSet('ai_status', JSON.stringify(st));
    console.log('[ai] updated=' + st.updated + ' pending=' + st.pending + (error ? ' err=' + error : ''));
    return st;
  } finally { aiRunning = false; }
}
const aiStatus = () => { try { return JSON.parse(kvGet('ai_status') || '{}'); } catch { return {}; } };

let scanState = null;
async function scanHistory(max = 1000) {
  if (scanState && scanState.running) return scanState;
  scanState = { running: true, fetched: 0, total: 0, added: 0, startedAt: new Date().toISOString(), doneAt: '', error: '' };
  try {
    const access = await gmailToken();
    const runAt = new Date().toISOString();
    let pageToken = '';
    let collected = [];
    while (scanState.fetched < max) {
      const params = new URLSearchParams({ q: 'in:inbox', maxResults: '200' });
      if (pageToken) params.set('pageToken', pageToken);
      const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + params, { headers: { Authorization: 'Bearer ' + access } });
      if (r.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
      if (!r.ok) throw new Error('Gmail list failed: ' + r.status);
      const d = await r.json().catch(() => ({}));
      const batch = d.messages || [];
      if (!batch.length) break;
      for (const b of batch) {
        const id = b.id;
        if (!id || scanState.fetched >= max) break;
        try {
          const mr = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + id + '?format=full', { headers: { Authorization: 'Bearer ' + access } });
          if (mr.ok) {
            const full = await mr.json().catch(() => ({}));
            const msg = messageFromFull(full);
            if (msg.from || msg.subject || msg.body) collected.push(msg);
          }
        } catch {}
        scanState.fetched++;
        if (scanState.fetched % 50 === 0) console.log('[scan] fetched', scanState.fetched);
      }
      pageToken = d.nextPageToken || '';
      if (!pageToken) break;
    }
    const before = db.prepare('SELECT COUNT(*) c FROM person_messages').get().c;
    scanState.added = ingestMessages(collected, runAt);
    try { await refreshAiSummaries(); } catch (e) { console.error('[ai]', e.message); }
    const after = db.prepare('SELECT COUNT(*) c FROM person_messages').get().c;
    scanState.total = after;
    scanState.doneAt = new Date().toISOString();
  } catch (err) {
    scanState.error = err.message;
    scanState.doneAt = new Date().toISOString();
  } finally {
    scanState.running = false;
    console.log('[scan] done added=' + scanState.added + ' total=' + scanState.total + (scanState.error ? ' err=' + scanState.error : ''));
  }
  return scanState;
}

function localNow(tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
    const g = (t) => parts.find(p => p.type === t)?.value || '';
    return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}`, iso: new Date().toISOString() };
  } catch { return { date: new Date().toISOString().slice(0, 10), time: new Date().toISOString().slice(11, 16), iso: new Date().toISOString() }; }
}

async function runJob(manual = false) {
  const row = getRow();
  const status = {};
  const stamps = { started: new Date().toISOString() };
  try {
    const msgs = await fetchInboxMessages(100);
    const sorted = [...msgs].sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
    const text = sorted.slice(0, 25).map(msgText).join('\n\n');
    const emails = triageAll(text);
    const summary = buildMorningSummary(emails);
    const needs = emails.filter(e => e.needsYou && e.category !== 'noise').length;
    const urgent = emails.filter(e => e.urgent && e.category !== 'noise').length;
    if (row.slack_webhook) {
      const blocks = [{ type: 'header', text: { type: 'plain_text', text: '☀️ Morning inbox summary' } }];
      const s = summary.text;
      const intro = s.split('\n').slice(0, 2).join('\n');
      const needsText = s.split('\n\n')[1] || '';
      if (needsText.trim()) {
        blocks.push({ type: 'section', text: { type: 'mrkdwn', text: needsText.slice(0, 2800) } });
      } else {
        blocks.push({ type: 'section', text: { type: 'mrkdwn', text: 'Nothing needs your action today.' } });
      }
      blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: intro + (urgent ? ' · ' + urgent + ' urgent' : '') }] });
      const target = SLACK_BASE ? row.slack_webhook.replace('https://hooks.slack.com', SLACK_BASE) : row.slack_webhook;
      const resp = await fetch(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: summary.text.slice(0, 2900), blocks }),
      });
      if (!resp.ok) throw new Error('Slack returned ' + resp.status);
      status.posted = true;
    } else {
      status.posted = false;
    }
    let crmAdded = 0;
    try { crmAdded = ingestMessages(msgs, stamps.started); } catch (e) { console.error('[crm] ingest failed', e.message); }
    try { const ai = await refreshAiSummaries(); if (!ai.skipped) status.ai = ai; } catch (e) { console.error('[ai]', e.message); }
    save({
      last_run_at: stamps.started,
      last_run_status: status.posted ? 'ok' : 'ok-no-slack',
      last_summary: summary.text,
      last_run_emails: emails.length,
      last_run_needs: needs,
      last_success_date: localNow(row.timezone).date,
    });
    status.ok = true; status.emails = emails.length; status.needs = needs; status.urgent = urgent; status.crmAdded = crmAdded;
  } catch (err) {
    save({ last_run_at: stamps.started, last_run_status: 'error: ' + err.message });
    status.ok = false; status.error = err.message;
  }
  return status;
}

async function maybeRunScheduled() {
  const row = getRow();
  if (!row.daily_enabled) return false;
  const now = localNow(row.timezone);
  const [h, m] = (row.schedule_time || '08:00').split(':').map(Number);
  const target = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  if (now.time < target) return false;
  if (row.last_success_date === now.date) return false; // already ran successfully today
  const res = await runJob(true);
  console.log('[scheduler] fired at', now.iso, '->', JSON.stringify(res));
  return true;
}

app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.get('/healthz', (_req, res) => res.send('ok'));

app.get('/api/settings', (_req, res) => {
  const row = getRow();
  const contactsCount = db.prepare('SELECT COUNT(*) c FROM people WHERE email_count > 0').get().c;
  const networkUpdated = db.prepare('SELECT MAX(updated_at) m FROM people').get().m || '';
  const scanning = scanState && scanState.running;
  res.json({
    gmailClientId: row.client_id || '',
    gmailSecretSet: !!row.oauth_client_secret,
    gmailPreconfigured: !!(ENV_CLIENT_ID && ENV_CLIENT_SECRET),
    gmailConnected: !!row.refresh_token,
    gmailEmail: row.gmail_email || '',
    slackConfigured: !!row.slack_webhook,
    slackMasked: row.slack_webhook ? row.slack_webhook.slice(0, 32) + '…' : '',
    dailyEnabled: !!row.daily_enabled,
    scheduleTime: row.schedule_time || '08:00',
    timezone: row.timezone || 'Asia/Karachi',
    lastRunAt: row.last_run_at || '',
    lastRunStatus: row.last_run_status || '',
    lastSummary: row.last_summary || '',
    lastRunEmails: row.last_run_emails || 0,
    lastRunNeeds: row.last_run_needs || 0,
    contactsCount,
    networkUpdatedAt: networkUpdated,
    scanning,
    aiConfigured: !!aiKey(),
    aiFromEnv: !!ENV_GEMINI_KEY,
    aiModel: AI_MODEL,
    aiStatus: aiStatus(),
    aiCount: db.prepare("SELECT COUNT(*) c FROM people WHERE email_count > 0 AND ai_summary != ''").get().c,
  });
});

app.post('/api/settings', (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (typeof b.slackWebhook === 'string') {
    const u = b.slackWebhook.trim();
    if (u && !/^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\//.test(u)) return res.status(400).json({ error: 'That does not look like a Slack incoming-webhook URL.' });
    patch.slack_webhook = u;
  }
  if (typeof b.geminiKey === 'string') {
    const k = b.geminiKey.trim();
    if (k && !/^[A-Za-z0-9_\-]{20,200}$/.test(k)) return res.status(400).json({ error: 'That does not look like a Gemini API key.' });
    kvSet('gemini_api_key', k);
  }
  if (typeof b.dailyEnabled === 'boolean') patch.daily_enabled = b.dailyEnabled;
  if (typeof b.scheduleTime === 'string' && /^\d{1,2}:\d{2}$/.test(b.scheduleTime)) patch.schedule_time = b.scheduleTime.padStart(5, '0');
  if (typeof b.timezone === 'string' && b.timezone) patch.timezone = b.timezone;
  try { save(patch); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/gmail/auth-url', (req, res) => {
  const clientId = (req.body && req.body.clientId || '').trim() || ENV_CLIENT_ID;
  if (!/^\d+-[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) return res.status(400).json({ error: 'Invalid OAuth Client ID' });
  const clientSecret = (req.body && req.body.clientSecret || '').trim() || (clientId === ENV_CLIENT_ID ? ENV_CLIENT_SECRET : '');
  const verifier = b64url(crypto.randomBytes(32));
  const state = crypto.randomBytes(16).toString('hex');
  save({ oauth_state: state, oauth_verifier: verifier, oauth_client_id: clientId, oauth_client_secret: clientSecret });
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const redirect = redirectUri(req);
  console.log('[oauth] auth-url clientId=' + clientId + ' secretSet=' + (clientSecret ? 'yes' : 'no') + ' redirect=' + redirect);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/gmail.readonly',
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  res.json({ url: AUTH_URL + '?' + params });
});

app.get('/oauth2callback', async (req, res) => {
  const { code, state, error } = req.query;
  const row = getRow();
  if (error) { console.log('[oauth] google error param: ' + error + ' desc=' + (req.query.error_description || '')); return res.redirect('/settings.html?err=' + encodeURIComponent(error + (req.query.error_description ? ': ' + req.query.error_description : ''))); }
  if (!code || !state || state !== row.oauth_state) { console.log('[oauth] state mismatch (got state=' + (state || '') + ')' + (state && state !== row.oauth_state ? ' — possible double-click or stale page' : '')); return res.redirect('/settings.html?err=' + encodeURIComponent('OAuth state mismatch — try connecting again.')); }
  const redirect = redirectUri(req);
  try {
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: row.oauth_client_id, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: row.oauth_verifier, ...(row.oauth_client_secret ? { client_secret: row.oauth_client_secret } : {}) }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.access_token) {
      console.log('[oauth] token exchange failed status=' + r.status + ' error=' + (d.error || '') + ' desc=' + (d.error_description || ''));
      throw new Error(d.error === 'invalid_client' ? 'Google rejected the client secret. Copy it again from Google Cloud Console → Credentials → your OAuth client.' : (d.error_description || d.error || ('exchange failed (' + r.status + ')')));
    }
    console.log('[oauth] exchange ok; refresh_token=' + (d.refresh_token ? 'yes' : 'NO') + ' expires=' + (d.expires_in || '?'));
    let email = '';
    try {
      const p = await fetch(GMAIL_API + '/gmail/v1/users/me/profile', { headers: { Authorization: 'Bearer ' + d.access_token } });
      const pd = await p.json().catch(() => ({}));
      email = pd.emailAddress || '';
    } catch {}
    save({
      client_id: row.oauth_client_id,
      refresh_token: d.refresh_token || row.refresh_token,
      access_token: d.access_token,
      access_expires_at: Date.now() + (d.expires_in || 3600) * 1000 - 60000,
      gmail_email: email,
      oauth_state: '', oauth_verifier: '', oauth_client_id: '',
    });
    res.redirect('/settings.html?connected=1');
  } catch (err) {
    res.redirect('/settings.html?err=' + encodeURIComponent(err.message));
  }
});

app.post('/api/gmail/disconnect', async (_req, res) => {
  const row = getRow();
  if (row.refresh_token) {
    try {
      const r = await fetch(REVOKE_URL + '?token=' + encodeURIComponent(row.refresh_token), { method: 'POST' });
      void r;
    } catch {}
  }
  save({ refresh_token: '', access_token: '', access_expires_at: 0, gmail_email: '' });
  res.json({ ok: true });
});

app.post('/api/slack/test', async (req, res) => {
  const row = getRow();
  const url = (req.body && req.body.url) || row.slack_webhook;
  if (!url) return res.status(400).json({ error: 'No Slack webhook set.' });
  if (!/^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\//.test(url)) return res.status(400).json({ error: 'Not a Slack webhook URL.' });
  try {
    const target = SLACK_BASE ? url.replace('https://hooks.slack.com', SLACK_BASE) : url;
    const r = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '✅ Inbox triage is set up. Your morning summary will be posted here daily.' }),
    });
    if (!r.ok) throw new Error('Slack returned ' + r.status);
    res.json({ ok: true });
  } catch (err) { res.status(502).json({ error: err.message }); }
});

app.post('/api/ai/test', async (req, res) => {
  const k = ((req.body && req.body.key) || '').trim() || aiKey();
  if (!k) return res.status(400).json({ error: 'No Gemini API key saved yet.' });
  try { await testKey(k); res.json({ ok: true, model: AI_MODEL }); } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/ai/refresh', async (req, res) => {
  if (!aiKey()) return res.status(400).json({ error: 'No Gemini API key saved yet.' });
  try { res.json(await refreshAiSummaries(!!(req.body && req.body.force))); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/run', async (_req, res) => {
  res.json(await runJob(true));
});

// ---- Network (Personal CRM) ----
function personOut(r) {
  const emails = JSON.parse(r.emails || '[]');
  return {
    id: r.id, name: r.name, signed: !!r.signed, title: r.title || '', org: r.org || '',
    email: emails[0] || '', emails,
    lastContact: r.last_contact_at || '', firstContact: r.first_contact_at || '',
    emailCount: r.email_count || 0, crucialCount: r.crucial_count || 0,
    lastSubject: r.last_subject || '', topics: JSON.parse(r.topics || '[]'), summary: r.ai_summary || r.summary || '',
    summarySource: r.ai_summary ? 'ai' : 'rules', rulesSummary: r.summary || '',
  };
}

app.get('/api/network', (req, res) => {
  const q = ((req.query.q || '') + '').trim().toLowerCase();
  const like = '%' + q + '%';
  const rows = q
    ? db.prepare(`SELECT * FROM people WHERE email_count > 0 AND (lower(name) LIKE ? OR lower(emails) LIKE ? OR lower(org) LIKE ? OR lower(title) LIKE ? OR lower(summary) LIKE ? OR lower(ai_summary) LIKE ?) ORDER BY last_contact_at DESC LIMIT 200`).all(like, like, like, like, like, like)
    : db.prepare('SELECT * FROM people WHERE email_count > 0 ORDER BY last_contact_at DESC LIMIT 200').all();
  res.json({ contacts: rows.map(personOut) });
});

app.get('/api/network/status', (_req, res) => {
  res.json(scanState || { running: false, fetched: 0, total: 0, added: 0, startedAt: '', doneAt: '', error: '' });
});

app.get('/api/network/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad contact id' });
  const person = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
  if (!person) return res.status(404).json({ error: 'Contact not found' });
  const chats = db.prepare('SELECT date, subject, snippet, excerpt, from_email, signed_name FROM person_messages WHERE person_id = ? ORDER BY date DESC LIMIT 5').all(id);
  const crucial = db.prepare('SELECT date, subject, snippet, excerpt, category, next_step FROM person_messages WHERE person_id = ? AND crucial = 1 ORDER BY date DESC LIMIT 10').all(id);
  res.json({ contact: personOut(person), chats, crucial });
});

app.post('/api/network/scan', async (req, res) => {
  const max = Math.min(2000, Math.max(50, Number((req.body && req.body.max) || 1000)));
  if (scanState && scanState.running) return res.status(409).json({ error: 'A scan is already running.' });
  res.json({ started: true, max });
  scanHistory(max).catch(() => {});
});

setInterval(() => { maybeRunScheduled().catch(e => console.error('[scheduler]', e.message)); }, 60_000);
maybeRunScheduled().catch(e => console.error('[scheduler boot]', e.message));

app.listen(PORT, () => console.log(`inbox-triage listening on ${PORT} (data: ${DATA_DIR})`));

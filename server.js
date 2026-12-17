import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildMorningSummary } from './lib/summary.js';
import { stripQuoted, parseSender, personKey } from './lib/text.js';
import { triageEmails, assessPeople, testKey, generateDryRunEmailsAI, MODEL as AI_MODEL, MAX_EMAILS, REL_CATEGORIES, TAGS } from './lib/ai.js';
import { tagFor, normalizeTag, TAG_ORDER } from './lib/rules.js';
import { generateDryRunEmails } from './lib/dryrun-data.js';
import { AREA_LABEL, AREA_ORDER } from './lib/summary.js';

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
  category TEXT DEFAULT '',
  importance INTEGER DEFAULT 0,
  health INTEGER DEFAULT -1,
  reasons TEXT DEFAULT '[]',
  draft TEXT DEFAULT '',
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
  one_line TEXT DEFAULT '',
  topics TEXT DEFAULT '[]',
  category TEXT DEFAULT '',
  next_step TEXT DEFAULT '',
  crucial INTEGER DEFAULT 0,
  urgent INTEGER DEFAULT 0,
  direction TEXT DEFAULT 'in',
  ingested_at TEXT DEFAULT ''
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_person_messages_person ON person_messages(person_id)');
for (const col of ['category TEXT DEFAULT \'\'', 'importance INTEGER DEFAULT 0', 'health INTEGER DEFAULT -1', 'reasons TEXT DEFAULT \'[]\'', 'draft TEXT DEFAULT \'\'']) {
  try { db.exec('ALTER TABLE people ADD COLUMN ' + col); } catch {} // already there
}
try { db.exec('ALTER TABLE triaged ADD COLUMN area TEXT DEFAULT \'\''); } catch {}
try { db.exec('ALTER TABLE triaged ADD COLUMN tag TEXT DEFAULT \'\''); } catch {}
try { db.exec('ALTER TABLE triaged ADD COLUMN direction TEXT DEFAULT \'in\''); } catch {}
try { db.exec('ALTER TABLE triaged ADD COLUMN body TEXT DEFAULT \'\''); } catch {}
for (const col of ['one_line TEXT DEFAULT \'\'', 'topics TEXT DEFAULT \'[]\'', 'direction TEXT DEFAULT \'in\'']) {
  try { db.exec('ALTER TABLE person_messages ADD COLUMN ' + col); } catch {} // already there
}
// Every email Gemini has triaged, so no email is sent to the AI twice.
db.exec(`CREATE TABLE IF NOT EXISTS triaged (
  gmail_msg_id TEXT PRIMARY KEY,
  date TEXT DEFAULT '',
  from_raw TEXT DEFAULT '',
  subject TEXT DEFAULT '',
  category TEXT DEFAULT '',
  urgent INTEGER DEFAULT 0,
  due TEXT DEFAULT '',
  area TEXT DEFAULT '',
  tag TEXT DEFAULT '',
  next_step TEXT DEFAULT '',
  one_line TEXT DEFAULT '',
  topics TEXT DEFAULT '[]',
  automated INTEGER DEFAULT 0,
  person_name TEXT DEFAULT '',
  triaged_at TEXT DEFAULT '',
  direction TEXT DEFAULT 'in',
  body TEXT DEFAULT ''
)`);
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

const SENT_LIMIT = 10; // your latest sent emails, so the relationship meter sees whether you reply

async function fetchGmailMessages(query, maxResults) {
  const access = await gmailToken();
  const q = new URLSearchParams({ maxResults: String(maxResults), q: query });
  const listResp = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + q, { headers: { Authorization: 'Bearer ' + access } });
  if (listResp.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
  if (!listResp.ok) throw new Error('Gmail list failed: ' + listResp.status);
  const list = await listResp.json().catch(() => ({}));
  const out = [];
  for (const m of (list.messages || []).slice(0, maxResults)) {
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + m.id + '?format=full', { headers: { Authorization: 'Bearer ' + access } });
    if (!r.ok) continue;
    const msg = messageFromFull(await r.json().catch(() => ({})));
    if (!msg.from && !msg.subject && !msg.body) continue;
    out.push(msg);
  }
  return out;
}

async function fetchInboxMessages(maxResults = MAX_EMAILS) { return fetchGmailMessages('in:inbox', maxResults); }

// ---- AI triage + Network CRM ----
const aiStatus = () => { try { return JSON.parse(kvGet('ai_status') || '{}'); } catch { return {}; } };
const setAiStatus = (patch) => kvSet('ai_status', JSON.stringify({ ...aiStatus(), ...patch, at: new Date().toISOString() }));

function triagedRow(r) {
  return { id: r.gmail_msg_id, date: r.date, from: r.from_raw, subject: r.subject, category: r.category, urgent: !!r.urgent, due: r.due,
    nextStep: r.next_step, oneLine: r.one_line, topics: JSON.parse(r.topics || '[]'), automated: !!r.automated, area: r.area || '', tag: normalizeTag(r.tag), direction: r.direction || 'in',
    who: r.person_name || parseSender(r.from_raw).name || parseSender(r.from_raw).email || 'Unknown' };
}

// File one triaged email under its author. Returns the person id, or 0 for automated mail.
function fileMessage(m, t, date, runAt, direction) {
  const tag = normalizeTag(t.tag || '');
  db.prepare(`INSERT OR REPLACE INTO triaged (gmail_msg_id, date, from_raw, subject, category, urgent, due, area, tag, next_step, one_line, topics, automated, person_name, triaged_at, direction, body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(m.id, date, m.from, m.subject.slice(0, 300), t.category, t.urgent ? 1 : 0, t.due, t.area || '', tag, t.nextStep, t.oneLine, JSON.stringify(t.topics), t.automated ? 1 : 0, t.person ? t.person.name : '', runAt, direction, stripQuoted(m.body || '').slice(0, 4000));
  if (!t.person) return 0;
  if (tag === 'Spam') return 0; // newsletters and cold outreach never become contacts
  const sender = parseSender(m.from);
  const counterparty = direction === 'out' ? parseSender(m.to) : sender;
  let name = t.person.name;
  if (!name.includes(' ')) { // "Hamza" from the same address as an existing "Hamza Raza" joins that person
    const full = db.prepare(`SELECT name FROM people WHERE lower(name) LIKE ? AND EXISTS (SELECT 1 FROM json_each(people.emails) WHERE value = ?)`).all(name.toLowerCase() + ' %', counterparty.email);
    if (full.length === 1) name = full[0].name;
  }
  const k = personKey(name, counterparty.email);
  db.prepare(`INSERT INTO people (key, name, signed, title, org, updated_at) VALUES (?, ?, 1, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      name = CASE WHEN length(excluded.name) >= length(people.name) THEN excluded.name ELSE people.name END,
      title = COALESCE(NULLIF(excluded.title, ''), people.title),
      org = COALESCE(NULLIF(excluded.org, ''), people.org),
      updated_at = excluded.updated_at`).run(k, name, t.person.title, t.person.org, runAt);
  const pid = db.prepare('SELECT id FROM people WHERE key = ?').get(k).id;
  if (counterparty.email) db.prepare(`UPDATE people SET emails = json_insert(emails, '$[#]', ?) WHERE id = ? AND NOT EXISTS (SELECT 1 FROM json_each(people.emails) WHERE value = ?)`).run(counterparty.email, pid, counterparty.email);
  const needs = direction === 'in' && t.category === 'action'; // crucial = critical inbound action items, not replies
  db.prepare(`INSERT OR IGNORE INTO person_messages (person_id, gmail_msg_id, from_email, signed_name, date, subject, snippet, excerpt, one_line, topics, category, next_step, crucial, urgent, direction, ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(pid, m.id, sender.email, t.person.name, date, m.subject.slice(0, 300), m.snippet, stripQuoted(m.body).replace(/\s+/g, ' ').slice(0, 600),
      t.oneLine, JSON.stringify(t.topics), t.category, t.nextStep, needs ? 1 : 0, t.urgent ? 1 : 0, direction, runAt);
  return pid;
}

// Triage the given Gmail messages with Gemini (only ones never triaged before, at most
// MAX_EMAILS), file real people into the Network, and refresh their summaries.
// Returns the triaged rows for all given messages, newest first.
async function processMessages(msgs, runAt) {
  const key = aiKey();
  if (!key) throw new Error('No Gemini API key: add one in Settings');
  const ownEmail = getRow().gmail_email || '';
  const getT = db.prepare('SELECT * FROM triaged WHERE gmail_msg_id = ?');
  const fresh = msgs.filter(m => !getT.get(m.id)).slice(0, MAX_EMAILS); // keep the Gemini request at the cap
  let added = 0;
  const touched = new Set();
  if (fresh.length) {
    const triaged = await triageEmails(key, fresh.map(m => ({ id: m.id, direction: m.direction || 'in', from: m.from, to: m.to, date: m.date, subject: m.subject, body: stripQuoted(m.body) })), ownEmail);
    for (const m of fresh) {
      const t = triaged.results.get(m.id);
      if (!t) continue; // not returned by the AI this time; retried on the next run
      const pid = fileMessage(m, t, isoDate(m.date, runAt), runAt, m.direction || 'in');
      if (pid) { added++; touched.add(pid); }
    }
    setAiStatus({ triaged: triaged.results.size, error: '' });
    if (triaged.insights.length) kvSet('insights', JSON.stringify({ at: runAt, items: triaged.insights }));
  }
    refreshPeopleStats(runAt);
  const missing = db.prepare(`SELECT COUNT(*) c FROM people WHERE email_count > 0 AND summary = ''`).get().c;
  if (touched.size || missing) await refreshSummaries([...touched], key, ownEmail);
  // Show the merged Network name ("Hamza" -> "Hamza Raza") in the morning summary.
  const nameOf = db.prepare('SELECT p.name FROM person_messages pm JOIN people p ON p.id = pm.person_id WHERE pm.gmail_msg_id = ?');
  const rows = msgs.map(m => getT.get(m.id)).filter(Boolean).map(r => { const t = triagedRow(r); const n = nameOf.get(r.gmail_msg_id); if (n) t.who = n.name; return t; });
  rows.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  return { rows, fresh: fresh.length, added, pending: msgs.filter(m => !getT.get(m.id)).length };
}

function refreshPeopleStats(runAt) {
  const people = db.prepare('SELECT id, name, emails FROM people').all();
  for (const p of people) {
    if (p.name.includes(' ')) continue;
    const mine = JSON.parse(p.emails || '[]');
    const full = people.filter(o => o.id !== p.id && o.name.toLowerCase().startsWith(p.name.toLowerCase() + ' ')
      && JSON.parse(o.emails || '[]').some(e => mine.includes(e)));
    if (full.length !== 1) continue;
    db.prepare('UPDATE person_messages SET person_id = ? WHERE person_id = ?').run(full[0].id, p.id);
    db.prepare(`UPDATE people SET email_count = 0, crucial_count = 0, summary = '', health = -1 WHERE id = ?`).run(p.id);
    db.prepare(`UPDATE people SET summary = '', health = -1 WHERE id = ?`).run(full[0].id); // reassess with the merged history
  }
  const msgsOf = db.prepare('SELECT from_email, date, subject, topics, direction FROM person_messages WHERE person_id = ? ORDER BY date DESC');
  const agg = db.prepare("SELECT COUNT(*) n, SUM(crucial) c, MIN(date) first FROM person_messages WHERE person_id = ? AND direction = 'in'");
  const upd = db.prepare(`UPDATE people SET emails = ?, first_contact_at = ?, last_contact_at = ?, email_count = ?, crucial_count = ?, topics = ?, last_subject = ?, updated_at = ? WHERE id = ?`);
  for (const p of db.prepare('SELECT id FROM people').all()) {
    const msgs = msgsOf.all(p.id);
    const inbound = msgs.filter(m => m.direction !== 'out');
    if (!inbound.length) continue;
    const a = agg.get(p.id);
    const tally = {};
    for (const m of msgs) for (const t of JSON.parse(m.topics || '[]')) tally[t] = (tally[t] || 0) + 1;
    const topics = Object.entries(tally).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([t]) => t);
    const emails = [...new Set(inbound.map(m => m.from_email).filter(Boolean))];
    upd.run(JSON.stringify(emails), a.first || '', inbound[0].date, a.n, a.c || 0, JSON.stringify(topics), inbound[0].subject, runAt, p.id);
  }
}

function daysAgo(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 86_400_000)) : null;
}

// One Gemini request: category, importance, relationship meter, summary and a draft
// next email for the people whose emails changed (plus anyone not assessed yet).
async function refreshSummaries(ids, key, ownEmail) {
  const missing = db.prepare(`SELECT id FROM people WHERE email_count > 0 AND health < 0 ORDER BY last_contact_at DESC`).all().map(r => r.id);
  const want = [...new Set([...ids, ...missing])].slice(0, MAX_EMAILS);
  const getP = db.prepare('SELECT * FROM people WHERE id = ? AND email_count > 0');
  const msgsOf = db.prepare('SELECT date, subject, one_line, category, direction FROM person_messages WHERE person_id = ? ORDER BY date DESC LIMIT 10');
  const counts = db.prepare(`SELECT SUM(direction = 'in') rcv, SUM(direction = 'out') sent, MAX(CASE WHEN direction = 'in' THEN date END) lastIn, MAX(CASE WHEN direction = 'out' THEN date END) lastOut FROM person_messages WHERE person_id = ?`);
  const people = want.map(id => getP.get(id)).filter(Boolean).map(p => {
    const c = counts.get(p.id);
    return {
      id: p.id, name: p.name, title: p.title, org: p.org, emails: JSON.parse(p.emails || '[]'),
      received: c.rcv || 0, sent: c.sent || 0, daysSinceIn: daysAgo(c.lastIn), daysSinceOut: daysAgo(c.lastOut), openItems: p.crucial_count || 0,
      msgs: msgsOf.all(p.id).map(m => ({ dir: m.direction === 'out' ? 'out' : 'in', date: m.date, subject: m.subject, oneLine: m.one_line, category: m.category })),
    };
  });
  if (!people.length) return;
  try {
    const got = await assessPeople(key, people, ownEmail, new Date().toISOString().slice(0, 10));
    const upd = db.prepare('UPDATE people SET summary = ?, category = ?, importance = ?, health = ?, reasons = ?, draft = ? WHERE id = ?');
    for (const [id, a] of got) upd.run(a.summary, a.category, a.importance, a.health, JSON.stringify(a.reasons), JSON.stringify(a.draft), id);
    setAiStatus({ summarized: got.size, summaryError: '' });
  } catch (e) {
    console.error('[ai] summaries', e.message);
    setAiStatus({ summaryError: e.message }); // the triage still counts; assessments retry next run
  }
}

// "Process 50 older emails": walk the inbox list (cheap, no AI) to find the newest
// messages never triaged, then triage up to MAX_EMAILS of them.
let scanState = null;
async function scanOlder() {
  if (scanState && scanState.running) return scanState;
  scanState = { running: true, fetched: 0, total: 0, added: 0, startedAt: new Date().toISOString(), doneAt: '', error: '' };
  try {
    const access = await gmailToken();
    const seen = db.prepare('SELECT 1 FROM triaged WHERE gmail_msg_id = ?');
    const ids = [];
    let pageToken = '';
    for (let page = 0; page < 10 && ids.length < MAX_EMAILS; page++) {
      const params = new URLSearchParams({ q: 'in:inbox', maxResults: '100' });
      if (pageToken) params.set('pageToken', pageToken);
      const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + params, { headers: { Authorization: 'Bearer ' + access } });
      if (r.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
      if (!r.ok) throw new Error('Gmail list failed: ' + r.status);
      const d = await r.json().catch(() => ({}));
      for (const m of d.messages || []) if (m.id && !seen.get(m.id) && !ids.includes(m.id) && ids.length < MAX_EMAILS) ids.push(m.id);
      pageToken = d.nextPageToken || '';
      if (!pageToken) break;
    }
    const msgs = [];
    for (const id of ids) {
      const mr = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + id + '?format=full', { headers: { Authorization: 'Bearer ' + access } });
      if (!mr.ok) continue;
      const msg = messageFromFull(await mr.json().catch(() => ({})));
      if (msg.from || msg.subject || msg.body) msgs.push(msg);
      scanState.fetched++;
    }
    const res = await processMessages(msgs, new Date().toISOString());
    scanState.added = res.added;
    scanState.triaged = res.fresh;
    scanState.total = db.prepare('SELECT COUNT(*) c FROM triaged').get().c;
    try { const acc = await gmailToken(); await applyTagLabels(res.rows, acc); } catch {}
  } catch (err) {
    scanState.error = err.message;
  } finally {
    scanState.running = false;
    scanState.doneAt = new Date().toISOString();
    console.log('[scan] triaged=' + (scanState.triaged || 0) + ' added=' + scanState.added + (scanState.error ? ' err=' + scanState.error : ''));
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

// Delete duplicate triaged/person_messages rows (same sender+subject+date) keeping the newest,
// so the same email never appears twice in the inbox or in summaries.
function dedupeStored() {
  try {
    db.exec(`DELETE FROM triaged WHERE gmail_msg_id IN (
      SELECT gmail_msg_id FROM (
        SELECT gmail_msg_id, ROW_NUMBER() OVER (PARTITION BY lower(from_raw), lower(subject), date ORDER BY triaged_at DESC) rn FROM triaged
      ) WHERE rn > 1)`);
    db.exec(`DELETE FROM person_messages WHERE id IN (
      SELECT id FROM (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY lower(from_email), lower(subject), date ORDER BY ingested_at DESC) rn FROM person_messages
      ) WHERE rn > 1)`);
  } catch (e) { console.log('[dedupe]', e.message); }
}

// Gmail labels: make sure each tag exists as a label, then apply it to freshly triaged inbox mail
// so the user can filter by tag inside Gmail itself.
let labelCache = null;
async function ensureTagLabels(access) {
  if (labelCache) return labelCache;
  const listR = await fetch(GMAIL_API + '/gmail/v1/users/me/labels', { headers: { Authorization: 'Bearer ' + access } });
  if (!listR.ok) throw new Error('Gmail labels: ' + listR.status);
  const list = await listR.json();
  const byName = new Map((list.labels || []).map(l => [l.name, l.id]));
  for (const tag of TAGS) {
    if (tag === 'Spam' || tag === 'Other') continue; // never create user labels that clash with Gmail's system labels
    if (byName.has(tag)) continue;
    const cr = await fetch(GMAIL_API + '/gmail/v1/users/me/labels', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access, 'content-type': 'application/json' },
      body: JSON.stringify({ name: tag, labelListVisibility: 'labelShow', messageListVisibility: 'show' }),
    });
    if (cr.ok) { const l = await cr.json(); byName.set(tag, l.id); }
    else console.log('[labels] create ' + tag + ' failed ' + cr.status);
  }
  labelCache = byName;
  return byName;
}
async function applyTagLabels(rows, access) {
  if (!rows || !rows.length) return;
  try {
    const labels = await ensureTagLabels(access);
    for (const r of rows) {
      if (r.direction === 'out') continue; // sent mail is not in the primary inbox
      const mid = r.id || r.gmail_msg_id;
      if (!mid) continue;
      const tag = normalizeTag(r.tag);
      const add = [];
      const remove = ['INBOX']; // every triaged email leaves the primary inbox (archived)
      if (tag === 'Spam') add.push('SPAM'); // route obvious spam into the spam folder
      else { const lid = labels.get(tag || 'Other'); if (lid) add.push(lid); }
      const mr = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + mid + '/modify', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + access, 'content-type': 'application/json' },
        body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }),
      });
      if (!mr.ok && mr.status !== 404) console.log('[labels] modify ' + mid + ' -> ' + tag + ' ' + mr.status);
    }
  } catch (e) { console.log('[labels]', e.message); }
}

// List message ids still in the primary inbox, following page tokens (bounded).
async function listInboxIds(access, max = 500) {
  const ids = [];
  let pageToken = '';
  for (let i = 0; i < 8 && ids.length < max; i++) {
    const q = new URLSearchParams({ maxResults: '500', q: 'in:inbox' });
    if (pageToken) q.set('pageToken', pageToken);
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + q, { headers: { Authorization: 'Bearer ' + access } });
    if (!r.ok) { console.log('[sweep] list failed', r.status); break; }
    const l = await r.json().catch(() => ({}));
    for (const m of l.messages || []) { ids.push(m.id); if (ids.length >= max) break; }
    if (!l.nextPageToken || ids.length >= max) break;
    pageToken = l.nextPageToken;
  }
  return ids;
}

// The guarantee pass: every email still sitting in the primary inbox is labeled and
// archived, using the cached Gemini tag when we have one and the deterministic rule
// tag otherwise. Gemini-missed messages and mail beyond the drain cap no longer stay behind.
async function sweepInbox() {
  const access = await gmailToken();
  const ids = await listInboxIds(access);
  const rows = [];
  const now = new Date().toISOString();
  for (const mid of ids) {
    const cached = db.prepare('SELECT tag, from_raw, subject FROM triaged WHERE gmail_msg_id = ?').get(mid);
    let tag = cached ? normalizeTag(cached.tag) : '';
    let from = cached ? cached.from_raw : '';
    let subject = cached ? cached.subject : '';
    if (!cached) {
      // Never seen by Gemini: pull headers and tag by rules, and record a minimal row
      // so it appears in the Inbox tab under its rule tag.
      try {
        const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + mid + '?format=full', { headers: { Authorization: 'Bearer ' + access } });
        if (r.ok) {
          const msg = messageFromFull(await r.json().catch(() => ({})));
          from = msg.from || ''; subject = msg.subject || '';
        }
      } catch {}
      tag = normalizeTag(tagFor({ from, subject }));
      db.prepare(`INSERT OR IGNORE INTO triaged (gmail_msg_id, date, from_raw, subject, category, urgent, due, area, tag, next_step, one_line, topics, automated, person_name, triaged_at, direction, body) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(mid, '', from, subject.slice(0, 300), '', 0, '', '', tag, '', '', '[]', 1, '', now, 'in', '');
    }
    rows.push({ id: mid, direction: 'in', tag });
  }
  return rows;
}

// Cheap count of messages still in the primary inbox (for run status feedback).
async function countInbox() {
  try {
    const access = await gmailToken();
    const q = new URLSearchParams({ maxResults: '500', q: 'in:inbox' });
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + q, { headers: { Authorization: 'Bearer ' + access } });
    if (!r.ok) return -1;
    const l = await r.json().catch(() => ({}));
    return (l.messages || []).length;
  } catch { return -1; }
}

async function runJob(manual = false) {
  const row = getRow();
  const status = {};
  const stamps = { started: new Date().toISOString() };
  try {
    dedupeStored();
    // Drain the primary inbox in Gemini-sized chunks so everything gets labeled and archived,
    // not just the newest 50. Manual runs go further than scheduled ones.
    const drainCap = manual ? (Number(process.env.INBOX_DRAIN_CAP) || 200) : MAX_EMAILS;
    const inbox = (await fetchInboxMessages(drainCap)).map(m => ({ ...m, direction: 'in' }));
    const sent = (await fetchGmailMessages('in:sent', SENT_LIMIT)).map(m => ({ ...m, direction: 'out' }));
    const chunks = [];
    for (let i = 0; i < inbox.length; i += MAX_EMAILS) chunks.push(inbox.slice(i, i + MAX_EMAILS));
    if (!chunks.length) chunks.push([]);
    const allRows = [];
    let freshTotal = 0, addedTotal = 0;
    for (const chunk of chunks) {
      const res = await processMessages([...chunk, ...sent], stamps.started);
      freshTotal += res.fresh; addedTotal += res.added;
      allRows.push(...res.rows);
    }
    dedupeStored();
    const seen = new Set();
    const uniqRows = allRows.filter(r => { if (seen.has(r.id)) return false; seen.add(r.id); return true; });
    const emails = uniqRows.filter(e => e.direction !== 'out');
    let insights = [];
    try { insights = JSON.parse(kvGet('insights') || '{}').items || []; } catch {}
    const summary = buildMorningSummary(emails, insights);
    if (row.slack_webhook) {
      const blocks = [{ type: 'header', text: { type: 'plain_text', text: '☀️ Morning inbox summary' } }];
      const s = summary.text;
      const intro = s.split('\n').slice(0, 2).join('\n');
      const needsText = summary.needs ? (s.split('\n\n')[1] || '') : '';
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: needsText.trim() ? needsText.slice(0, 2800) : 'Nothing needs your action today.' } });
      blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: intro }] });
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
    save({
      last_run_at: stamps.started,
      last_run_status: status.posted ? 'ok' : 'ok-no-slack',
      last_summary: summary.text,
      last_run_emails: emails.length,
      last_run_needs: summary.needs,
      last_success_date: localNow(row.timezone).date,
    });
    Object.assign(status, { ok: true, emails: emails.length, needs: summary.needs, urgent: summary.urgent, newlyTriaged: freshTotal, crmAdded: addedTotal });
  } catch (err) {
    save({ last_run_at: stamps.started, last_run_status: 'error: ' + err.message });
    if (/gemini/i.test(err.message)) setAiStatus({ error: err.message });
    status.ok = false; status.error = err.message;
  }
  // Guarantee pass: label + archive EVERY email still in the primary inbox, using the
  // cached Gemini tag when available and the deterministic rule tag otherwise. This runs
  // even when Gemini fails, so the inbox is never left with stragglers behind.
  try {
    const acc = await gmailToken();
    const swept = await sweepInbox();
    await applyTagLabels(swept, acc);
    status.swept = swept.length;
  } catch (e) { console.log('[sweep]', e.message); }
  try { status.inboxRemaining = await countInbox(); } catch {}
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
  // After a failure, wait 15 minutes before retrying so a rate-limited key is not hammered.
  if (String(row.last_run_status || '').startsWith('error') && Date.now() - Date.parse(row.last_run_at || 0) < 15 * 60_000) return false;
  if (!startRun(false)) return false; // a manual run is already going
  console.log('[scheduler] fired at', now.iso);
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
    insights: (() => { try { return JSON.parse(kvGet('insights') || '{}'); } catch { return {}; } })(),
    contactsCount,
    networkUpdatedAt: networkUpdated,
    scanning,
    aiConfigured: !!aiKey(),
    aiFromEnv: !!ENV_GEMINI_KEY,
    aiModel: AI_MODEL,
    aiStatus: aiStatus(),
    maxEmails: MAX_EMAILS,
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
    if (k && !/^[A-Za-z0-9_.\-]{20,200}$/.test(k)) return res.status(400).json({ error: 'That does not look like a Gemini API key.' });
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
    scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify',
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

// Runs take 20-60 s (Gmail fetch + Gemini), longer than the hosting proxy waits,
// so "Run now" starts the job and the page polls /api/run/status.
let runState = { running: false, result: null, startedAt: '' };
function startRun(manual) {
  if (runState.running) return false;
  runState = { running: true, result: null, startedAt: new Date().toISOString() };
  runJob(manual)
    .then(r => { runState.result = r; console.log('[run]', JSON.stringify(r)); })
    .catch(e => { runState.result = { ok: false, error: e.message }; })
    .finally(() => { runState.running = false; });
  return true;
}
app.post('/api/run', (_req, res) => {
  if (scanState && scanState.running) return res.status(409).json({ error: 'Older emails are being processed. Try again when that finishes.' });
  const started = startRun(true);
  res.json({ started, running: true, startedAt: runState.startedAt });
});
app.get('/api/run/status', (_req, res) => res.json(runState));

// ---- Network (Personal CRM) ----
function personOut(r) {
  const emails = JSON.parse(r.emails || '[]');
  let draft = null, reasons = [];
  try { draft = JSON.parse(r.draft || 'null'); } catch {}
  try { reasons = JSON.parse(r.reasons || '[]'); } catch {}
  return {
    id: r.id, name: r.name, signed: !!r.signed, title: r.title || '', org: r.org || '',
    email: emails[0] || '', emails,
    lastContact: r.last_contact_at || '', firstContact: r.first_contact_at || '',
    emailCount: r.email_count || 0, crucialCount: r.crucial_count || 0,
    lastSubject: r.last_subject || '', topics: JSON.parse(r.topics || '[]'), summary: r.summary || '',
    category: r.category || 'other', importance: r.importance || 0, health: r.health < 0 ? null : r.health,
    reasons, draft: draft && draft.body ? draft : null,
  };
}

app.get('/api/network', (req, res) => {
  const q = ((req.query.q || '') + '').trim().toLowerCase();
  const like = '%' + q + '%';
  const rows = q
    ? db.prepare(`SELECT * FROM people WHERE email_count > 0 AND (lower(name) LIKE ? OR lower(emails) LIKE ? OR lower(org) LIKE ? OR lower(title) LIKE ? OR lower(summary) LIKE ?) LIMIT 200`).all(like, like, like, like, like)
    : db.prepare('SELECT * FROM people WHERE email_count > 0 LIMIT 200').all();
  // Important relationships first within each category.
  const order = Object.fromEntries(TAG_ORDER.map((c, i) => [c, i]));
  rows.sort((a, b) => (order[normalizeTag(a.category)] ?? 99) - (order[normalizeTag(b.category)] ?? 99) || (b.importance || 0) - (a.importance || 0) || (a.health < 0 ? 101 : a.health) - (b.health < 0 ? 101 : b.health));
  res.json({ contacts: rows.map(personOut), categories: AREA_LABEL });
});

// Inbox tab: tag counts at the top + one "inbox" section per tag. Uses the triaged
// cache from the latest run; untriaged emails get a deterministic rule-based tag.
app.get('/api/inbox', (_req, res) => {
  const getT = db.prepare('SELECT * FROM triaged ORDER BY triaged_at DESC, date DESC LIMIT 500');
  const rows = getT.all().filter(r => r.direction !== 'out');
  const nameOf = db.prepare('SELECT p.name FROM person_messages pm JOIN people p ON p.id = pm.person_id WHERE pm.gmail_msg_id = ?');
  const emails = rows.map(r => {
    const t = triagedRow(r);
    if (!t.tag) t.tag = normalizeTag(tagFor({ from: r.from_raw, subject: r.subject }));
    const n = nameOf.get(r.gmail_msg_id);
    if (n) t.who = n.name;
    return t;
  });
  emails.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  const counts = {};
  for (const e of emails) counts[e.tag || 'Other'] = (counts[e.tag || 'Other'] || 0) + 1;
  res.json({ emails, counts, tags: TAGS, maxEmails: MAX_EMAILS });
});

app.get('/api/network/status', (_req, res) => {
  res.json(scanState || { running: false, fetched: 0, total: 0, added: 0, startedAt: '', doneAt: '', error: '' });
});

app.get('/api/network/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad contact id' });
  const person = db.prepare('SELECT * FROM people WHERE id = ?').get(id);
  if (!person) return res.status(404).json({ error: 'Contact not found' });
  const chats = db.prepare('SELECT date, subject, snippet, excerpt, one_line, from_email, signed_name, direction FROM person_messages WHERE person_id = ? ORDER BY date DESC LIMIT 8').all(id);
  const crucial = db.prepare("SELECT date, subject, snippet, excerpt, one_line, category, next_step FROM person_messages WHERE person_id = ? AND crucial = 1 AND direction = 'in' ORDER BY date DESC LIMIT 10").all(id);
  res.json({ contact: personOut(person), chats, crucial });
});

// One triaged email plus the relationship summary and draft of the person behind it,
// so an email opened from the Inbox tab shows the same detail as the Network tab.
app.get('/api/inbox/:msgId', (req, res) => {
  const r = db.prepare('SELECT * FROM triaged WHERE gmail_msg_id = ?').get(req.params.msgId);
  if (!r) return res.status(404).json({ error: 'Email not found' });
  const email = triagedRow(r);
  email.body = r.body || '';
  const pid = (db.prepare('SELECT person_id FROM person_messages WHERE gmail_msg_id = ?').get(r.gmail_msg_id) || {}).person_id;
  let contact = null, chats = [], crucial = [];
  if (pid) {
    const person = db.prepare('SELECT * FROM people WHERE id = ?').get(pid);
    if (person) {
      contact = personOut(person);
      chats = db.prepare('SELECT date, subject, snippet, excerpt, one_line, from_email, signed_name, direction FROM person_messages WHERE person_id = ? ORDER BY date DESC LIMIT 8').all(pid);
      crucial = db.prepare("SELECT date, subject, snippet, excerpt, one_line, category, next_step FROM person_messages WHERE person_id = ? AND crucial = 1 AND direction = 'in' ORDER BY date DESC LIMIT 10").all(pid);
    }
  }
  res.json({ email, contact, chats, crucial });
});

// Email the current morning summary to the connected account (its own Gmail inbox),
// so the user can read the report in Gmail even without Slack.
app.post('/api/summary/send', async (_req, res) => {
  const row = getRow();
  const body = (row.last_summary || '').trim();
  if (!body) return res.status(400).json({ error: 'No summary yet. Run the inbox first.' });
  const toEmail = (row.gmail_email || '').trim();
  if (!toEmail) return res.status(400).json({ error: 'Connect Gmail first — there is no account to send to.' });
  try {
    const access = await gmailToken();
    const subject = 'Morning inbox summary — ' + localNow(row.timezone).date;
    const mime = [
      'From: ' + toEmail,
      'To: ' + toEmail,
      'Subject: ' + subject,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      body,
    ].join('\r\n');
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access, 'content-type': 'application/json' },
      body: JSON.stringify({ raw: Buffer.from(mime).toString('base64url') }),
    });
    if (r.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
    if (r.status === 403) throw new Error('Sending needs Gmail permission. Reconnect Gmail in Settings — the app now asks for send access.');
    if (!r.ok) throw new Error('Gmail send failed: ' + r.status);
    const sent = await r.json().catch(() => ({}));
    return res.json({ ok: true, to: toEmail, gmailId: sent.id || '' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

app.post('/api/network/:id/send-draft', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad contact id' });
  const person = db.prepare('SELECT * FROM people WHERE id = ? AND email_count > 0').get(id);
  if (!person) return res.status(404).json({ error: 'Contact not found' });
  let draft = null;
  try { draft = JSON.parse(person.draft || 'null'); } catch {}
  if (!draft || !draft.body) return res.status(400).json({ error: 'No draft for this contact yet. Run the inbox first.' });
  const emails = JSON.parse(person.emails || '[]');
  const toEmail = (emails[0] || '').trim();
  if (!toEmail) return res.status(400).json({ error: 'No email address saved for this contact.' });
  const ownEmail = getRow().gmail_email;
  try {
    const access = await gmailToken();
    const subject = (draft.subject || '(no subject)').slice(0, 200);
    const body = String(draft.body || '').replace(/\r\n/g, '\n').trim();
    const mime = [
      'From: ' + ownEmail,
      'To: ' + toEmail,
      'Subject: ' + subject,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      body,
    ].join('\r\n');
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access, 'content-type': 'application/json' },
      body: JSON.stringify({ raw: Buffer.from(mime).toString('base64url') }),
    });
    if (r.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
    if (r.status === 403) throw new Error('Sending needs Gmail permission. Reconnect Gmail in Settings — the app now asks for send access.');
    if (!r.ok) throw new Error('Gmail send failed: ' + r.status);
    const sent = await r.json().catch(() => ({}));
    const now = new Date().toISOString();
    // Record the sent message so the relationship meter sees you replied.
    db.prepare(`INSERT OR IGNORE INTO person_messages (person_id, gmail_msg_id, from_email, signed_name, date, subject, snippet, excerpt, one_line, topics, category, next_step, crucial, urgent, direction, ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,0,0,'out',?)`)
      .run(id, sent.id || ('sent:' + Date.now()), ownEmail, person.name, now, subject, body.slice(0, 120), body.slice(0, 600), 'Sent draft: ' + subject, '[]', 'fyi', '', now);
    refreshPeopleStats(now);
    return res.json({ ok: true, to: toEmail, gmailId: sent.id || '' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

app.post('/api/network/scan', async (_req, res) => {
  if (scanState && scanState.running) return res.status(409).json({ error: 'Already processing older emails.' });
  if (runState.running) return res.status(409).json({ error: 'A run is in progress. Try again when it finishes.' });
  res.json({ started: true, max: MAX_EMAILS });
  scanOlder().catch(() => {});
});

// ---- Dry run ----
// Sends 25 test emails (20 core relationships + 5 new) back to itself, so the
// AI triage and Network get realistic data. Background job with progress polling.
// The emails themselves are AI-written (one Gemini call per dry run); if the AI is
// unavailable the deterministic template generator takes over so testing still works.
let dryState = null;
function startDryRun() {
  if (dryState && dryState.running) return false;
  dryState = { running: true, sent: 0, total: 25, startedAt: new Date().toISOString(), doneAt: '', error: '', mode: '', generatedAt: '' };
  (async () => {
    try {
      const access = await gmailToken();
      const own = getRow().gmail_email;
      if (!own) throw new Error('Gmail not connected');
      let emails = null;
      const key = aiKey();
      if (key) {
        try {
          emails = await generateDryRunEmailsAI(key);
          dryState.mode = 'ai';
          dryState.generatedAt = new Date().toISOString();
        } catch (e) { console.log('[dryrun] AI generation failed, using templates:', e.message); }
      }
      if (!emails) { emails = generateDryRunEmails(); dryState.mode = 'template'; }
      dryState.total = emails.length;
      for (const e of emails) {
        const mime = [
          'From: ' + own,
          'To: ' + own,
          'Subject: ' + e.subject.slice(0, 200),
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset="UTF-8"',
          'Content-Transfer-Encoding: 8bit',
          '',
          e.body,
          '',
          'Thanks,',
          e.sig,
        ].join('\r\n');
        const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + access, 'content-type': 'application/json' },
          body: JSON.stringify({ raw: Buffer.from(mime).toString('base64url') }),
        });
        if (r.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
        if (r.status === 403) throw new Error('Dry run needs send permission. Reconnect Gmail (the app asks for send access now).');
        if (!r.ok) throw new Error('Gmail send failed: ' + r.status);
        dryState.sent++;
        await new Promise(res => setTimeout(res, Number(process.env.DRYRUN_DELAY_MS) || 1200)); // be kind to rate limits
      }
    } catch (e) {
      dryState.error = e.message;
    } finally {
      dryState.running = false;
      dryState.doneAt = new Date().toISOString();
      console.log('[dryrun] sent=' + dryState.sent + (dryState.error ? ' err=' + dryState.error : ''));
    }
  })();
  return true;
}
app.post('/api/dryrun', (_req, res) => {
  if (dryState && dryState.running) return res.status(409).json({ error: 'A dry run is already sending emails.' });
  if (!startDryRun()) return res.status(409).json({ error: 'Could not start the dry run.' });
  res.json({ started: true, total: generateDryRunEmails().length });
});
app.get('/api/dryrun/status', (_req, res) => res.json(dryState || { running: false, sent: 0, total: generateDryRunEmails().length, startedAt: '', doneAt: '', error: '' }));

setInterval(() => { maybeRunScheduled().catch(e => console.error('[scheduler]', e.message)); }, 60_000);
maybeRunScheduled().catch(e => console.error('[scheduler boot]', e.message));

app.listen(PORT, () => console.log(`inbox-triage listening on ${PORT} (data: ${DATA_DIR})`));

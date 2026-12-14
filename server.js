import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { triageAll, buildMorningSummary } from './public/triage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// $DATA_DIR is the durable writable location on the platform; fall back to a
// writable local folder, then to a temp folder if the app root is read-only.
function pickDataDir() {
  const candidates = [process.env.DATA_DIR, path.join(__dirname, 'data'), path.join(os.tmpdir(), 'inbox-triage-data')].filter(Boolean);
  for (const dir of candidates) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '.probe'), 'ok'); fs.rmSync(path.join(dir, '.probe')); return dir; } catch {}
  }
  return os.tmpdir();
}
const DATA_DIR = pickDataDir();
console.log('[data] env DATA_DIR=' + JSON.stringify(process.env.DATA_DIR) + ' HOME=' + JSON.stringify(process.env.HOME) + ' PWD=' + JSON.stringify(process.env.PWD));
console.log('[data] using ' + DATA_DIR);
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const REVOKE_URL = process.env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke';
const GMAIL_API = process.env.GMAIL_API_BASE || 'https://gmail.googleapis.com';
const SLACK_BASE = process.env.SLACK_RELAY_BASE || ''; // test hook: rewrites hooks.slack.com for local mocks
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
  oauth_state TEXT DEFAULT '',
  oauth_verifier TEXT DEFAULT '',
  oauth_client_id TEXT DEFAULT ''
)`);
const getRow = () => db.prepare('SELECT * FROM settings WHERE id = 1').get() || {};
const save = (patch) => {
  const row = getRow();
  const next = { ...row, ...patch };
  db.prepare(`INSERT INTO settings (id, client_id, refresh_token, access_token, access_expires_at, gmail_email, slack_webhook, daily_enabled, schedule_time, timezone, last_run_at, last_run_status, last_summary, last_run_emails, last_run_needs, oauth_state, oauth_verifier, oauth_client_id)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      client_id=excluded.client_id, refresh_token=excluded.refresh_token, access_token=excluded.access_token,
      access_expires_at=excluded.access_expires_at, gmail_email=excluded.gmail_email, slack_webhook=excluded.slack_webhook,
      daily_enabled=excluded.daily_enabled, schedule_time=excluded.schedule_time, timezone=excluded.timezone,
      last_run_at=excluded.last_run_at, last_run_status=excluded.last_run_status, last_summary=excluded.last_summary,
      last_run_emails=excluded.last_run_emails, last_run_needs=excluded.last_run_needs, oauth_state=excluded.oauth_state,
      oauth_verifier=excluded.oauth_verifier, oauth_client_id=excluded.oauth_client_id`)
    .run(next.client_id || '', next.refresh_token || '', next.access_token || '', next.access_expires_at || 0,
      next.gmail_email || '', next.slack_webhook || '', next.daily_enabled ? 1 : 0, next.schedule_time || '08:00',
      next.timezone || 'Asia/Karachi', next.last_run_at || '', next.last_run_status || '', next.last_summary || '',
      next.last_run_emails || 0, next.last_run_needs || 0, next.oauth_state || '', next.oauth_verifier || '', next.oauth_client_id || '');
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

async function gmailToken() {
  const row = getRow();
  if (!row.refresh_token && !row.access_token) throw new Error('Gmail not connected');
  if (Date.now() < (row.access_expires_at || 0) && row.access_token) return row.access_token;
  if (!row.refresh_token) throw new Error('Gmail session expired — reconnect in Settings');
  const r = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ refresh_token: row.refresh_token, client_id: row.client_id, grant_type: 'refresh_token' }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Gmail refresh failed: ' + (d.error_description || d.error || r.status));
  save({ access_token: d.access_token, access_expires_at: Date.now() + (d.expires_in || 3600) * 1000 - 60000 });
  return d.access_token;
}

async function fetchInboxServer(maxResults = 25) {
  const access = await gmailToken();
  const q = new URLSearchParams({ maxResults: String(maxResults), q: 'in:inbox' });
  const listResp = await fetch(GMAIL_API + '/gmail/v1/users/me/messages?' + q, {
    headers: { Authorization: 'Bearer ' + access },
  });
  if (listResp.status === 401) { save({ access_token: '', access_expires_at: 0 }); throw new Error('Gmail access expired — reconnect'); }
  if (!listResp.ok) throw new Error('Gmail list failed: ' + listResp.status);
  const list = await listResp.json().catch(() => ({}));
  const parts = [];
  for (const m of (list.messages || []).slice(0, maxResults)) {
    const r = await fetch(GMAIL_API + '/gmail/v1/users/me/messages/' + m.id + '?format=full', {
      headers: { Authorization: 'Bearer ' + access },
    });
    if (!r.ok) continue;
    const full = await r.json().catch(() => ({}));
    const payload = full.payload || {};
    const from = headerOf(payload, 'from');
    const subj = headerOf(payload, 'subject');
    const date = headerOf(payload, 'date');
    const to = headerOf(payload, 'to');
    const body = walkText(payload, []).join('\n').slice(0, 20000);
    if (!from && !subj && !body) continue;
    parts.push('From: ' + from + (to ? '\nTo: ' + to : '') + '\nSubject: ' + subj + (date ? '\nDate: ' + date : '') + '\n\n' + body);
  }
  return parts.join('\n\n');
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
    const text = await fetchInboxServer(25);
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
    save({
      last_run_at: stamps.started,
      last_run_status: status.posted ? 'ok' : 'ok-no-slack',
      last_summary: summary.text,
      last_run_emails: emails.length,
      last_run_needs: needs,
    });
    status.ok = true; status.emails = emails.length; status.needs = needs; status.urgent = urgent;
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
  const last = row.last_run_at ? new Date(row.last_run_at).toISOString() : '';
  const lastDate = last ? localNow(row.timezone).date : '';
  if (last && lastDate === now.date) return false; // already ran today
  const res = await runJob(true);
  console.log('[scheduler] fired at', now.iso, '->', JSON.stringify(res));
  return true;
}

app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.get('/healthz', (_req, res) => res.send('ok'));

// Temporary diagnostic: which dirs are writable, and did markers from a previous version survive.
app.get('/api/probe', (_req, res) => {
  const candidates = ['/data', '/var/lib/argus', '/var/lib/data', '/state', '/root/inbox-triage-data', '/home/inbox-triage-data', '/tmp/inbox-triage-data', '/app/data'];
  const out = {};
  for (const dir of candidates) {
    const marker = path.join(dir, '.persist-probe');
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(marker, 'v' + (process.env.PROBE_TAG || '1') + ':' + Date.now());
      out[dir] = { writable: true, survivedFromPrevious: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null };
    } catch (e) { out[dir] = { writable: false, error: e.code }; }
  }
  res.json(out);
});

app.get('/api/settings', (_req, res) => {
  const row = getRow();
  res.json({
    gmailClientId: row.client_id || '',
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
  if (typeof b.dailyEnabled === 'boolean') patch.daily_enabled = b.dailyEnabled;
  if (typeof b.scheduleTime === 'string' && /^\d{1,2}:\d{2}$/.test(b.scheduleTime)) patch.schedule_time = b.scheduleTime.padStart(5, '0');
  if (typeof b.timezone === 'string' && b.timezone) patch.timezone = b.timezone;
  try { save(patch); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/gmail/auth-url', (req, res) => {
  const clientId = (req.body && req.body.clientId || '').trim();
  if (!/^\d+-[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) return res.status(400).json({ error: 'Invalid OAuth Client ID' });
  const verifier = b64url(crypto.randomBytes(32));
  const state = crypto.randomBytes(16).toString('hex');
  save({ oauth_state: state, oauth_verifier: verifier, oauth_client_id: clientId });
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const redirect = process.env.OAUTH_REDIRECT || (req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http') + '://' + req.headers.host + '/oauth2callback';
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
  if (error) return res.redirect('/settings.html?err=' + encodeURIComponent(error));
  if (!code || !state || state !== row.oauth_state) return res.redirect('/settings.html?err=' + encodeURIComponent('OAuth state mismatch — try connecting again.'));
  const redirect = process.env.OAUTH_REDIRECT || (req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http') + '://' + req.headers.host + '/oauth2callback';
  try {
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: row.oauth_client_id, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: row.oauth_verifier }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.access_token) throw new Error(d.error_description || d.error || 'exchange failed');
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

app.post('/api/run', async (_req, res) => {
  res.json(await runJob(true));
});

// Run every 60 seconds; also right after boot (only fires if the scheduled time has passed).
setInterval(() => { maybeRunScheduled().catch(e => console.error('[scheduler]', e.message)); }, 60_000);
maybeRunScheduled().catch(e => console.error('[scheduler boot]', e.message));

app.listen(PORT, () => console.log(`inbox-triage listening on ${PORT} (data: ${DATA_DIR})`));

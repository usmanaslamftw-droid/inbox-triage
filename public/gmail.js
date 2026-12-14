// Gmail OAuth (PKCE, public web client — no client secret needed) + inbox fetch.
// Tokens live in this browser's localStorage; the server never sees them.

const LS = {
  access: 'inbox-gmail-access',
  refresh: 'inbox-gmail-refresh',
  exp: 'inbox-gmail-expires-at',
  verifier: 'inbox-gmail-verifier',
  state: 'inbox-gmail-state',
  clientId: 'inbox-gmail-client-id',
};

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function randomState() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }

export function getStoredClientId() { return localStorage.getItem(LS.clientId) || ''; }
export function isConnected() { return !!localStorage.getItem(LS.access) || !!localStorage.getItem(LS.refresh); }

export async function startGmailAuth(clientId, redirectUri) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = randomState();
  localStorage.setItem(LS.verifier, verifier);
  localStorage.setItem(LS.state, state);
  localStorage.setItem(LS.clientId, clientId);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = b64url(new Uint8Array(hash));
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/gmail.readonly',
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  window.location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString();
}

export function disconnectGmail() {
  for (const k of [LS.access, LS.refresh, LS.exp, LS.verifier, LS.state, LS.clientId]) localStorage.removeItem(k);
}

// Called at page load: if we came back from Google with a code, exchange it.
export async function handleGmailCallback(url = window.location.href) {
  const u = new URL(url);
  const code = u.searchParams.get('code');
  const state = u.searchParams.get('state');
  if (!code) return false;
  const savedState = localStorage.getItem(LS.state);
  if (savedState && state !== savedState) throw new Error('OAuth state mismatch — start again.');
  const verifier = localStorage.getItem(LS.verifier);
  if (!verifier) throw new Error('Missing code verifier — start again.');
  const clientId = getStoredClientId();
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      redirect_uri: window.location.origin + '/oauth2callback',
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error('Google rejected the code: ' + (data.error_description || data.error || resp.status));
  localStorage.setItem(LS.access, data.access_token);
  if (data.refresh_token) localStorage.setItem(LS.refresh, data.refresh_token);
  localStorage.setItem(LS.exp, String(Date.now() + (data.expires_in || 3600) * 1000 - 60_000));
  localStorage.removeItem(LS.verifier);
  localStorage.removeItem(LS.state);
  // Clean the URL so a refresh doesn't re-exchange a used code.
  history.replaceState(null, '', window.location.pathname);
  return true;
}

async function token() {
  let access = localStorage.getItem(LS.access);
  const exp = Number(localStorage.getItem(LS.exp) || 0);
  const refresh = localStorage.getItem(LS.refresh);
  const clientId = getStoredClientId();
  if (!access && !refresh) throw new Error('Not connected to Gmail.');
  if (Date.now() > exp || !access) {
    if (!refresh) { disconnectGmail(); throw new Error('Gmail session expired — connect again.'); }
    const resp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: refresh, client_id: clientId, grant_type: 'refresh_token' }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) throw new Error('Could not refresh Gmail access: ' + (data.error_description || data.error || resp.status));
    access = data.access_token;
    localStorage.setItem(LS.access, access);
    localStorage.setItem(LS.exp, String(Date.now() + (data.expires_in || 3600) * 1000 - 60_000));
  }
  return access;
}

function header(payload, name) {
  const h = (payload.headers || []).find(x => x.name && x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : '';
}
function walkText(payload, out) {
  if (!payload) return;
  if (payload.mimeType === 'text/plain' && payload.body && payload.body.data) {
    out.push(b64urlDecode(payload.body.data));
  } else if (payload.mimeType === 'text/html' && payload.body && payload.body.data) {
    out.push(stripHtml(b64urlDecode(payload.body.data)));
  }
  for (const part of payload.parts || []) walkText(part, out);
  return out;
}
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

// Returns the inbox as raw-ish email text the parser already understands.
export async function fetchInbox(maxResults = 20, query = '') {
  const access = await token();
  const q = new URLSearchParams({ maxResults: String(maxResults) });
  if (query) q.set('q', query + ' in:inbox');
  else q.set('q', 'in:inbox');
  const listResp = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages?' + q.toString(), {
    headers: { Authorization: 'Bearer ' + access },
  });
  if (listResp.status === 401) { disconnectGmail(); throw new Error('Gmail access expired — connect again.'); }
  if (!listResp.ok) throw new Error('Gmail list failed: ' + listResp.status);
  const list = await listResp.json().catch(() => ({}));
  const msgs = list.messages || [];
  const parts = [];
  for (const m of msgs.slice(0, maxResults)) {
    const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + m.id + '?format=full', {
      headers: { Authorization: 'Bearer ' + access },
    });
    if (!r.ok) continue;
    const full = await r.json().catch(() => ({}));
    const payload = full.payload || {};
    const from = header(payload, 'from');
    const subj = header(payload, 'subject');
    const date = header(payload, 'date');
    const to = header(payload, 'to');
    const body = walkText(payload, []).join('\n').slice(0, 20000);
    if (!from && !subj && !body) continue;
    parts.push('From: ' + from + (to ? '\nTo: ' + to : '') + '\nSubject: ' + subj + (date ? '\nDate: ' + date : '') + '\n\n' + body);
  }
  return parts.join('\n\n');
}

const $ = id => document.getElementById(id);

let preconfigured = false;
const ZONES = ['Asia/Karachi', 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Kolkata', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney', 'UTC'];

function setStatus(msg, ok) {
  const box = $('status');
  box.className = ok ? 'status ok' : 'status err';
  box.textContent = msg;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function pill(el, ok, text) {
  el.innerHTML = `<span class="pill ${ok ? 'ok' : 'off'}">${text}</span>`;
}

function loadZones(current) {
  const sel = $('timezone');
  sel.innerHTML = ZONES.map(z => `<option value="${z}" ${z === current ? 'selected' : ''}>${z}</option>`).join('');
}

async function refresh() {
  try {
    const s = await (await fetch('/api/settings')).json();
    if (!s.gmailClientId) $('client-id').value = '';
    else if (!$('client-id').value) $('client-id').value = s.gmailClientId;
    $('connect-btn').style.display = s.gmailConnected ? 'none' : '';
    preconfigured = !!s.gmailPreconfigured;
    $('client-fields').style.display = (s.gmailConnected || preconfigured) ? 'none' : '';
    $('disconnect-btn').style.display = s.gmailConnected ? '' : 'none';
    $('gmail-meta').textContent = s.gmailConnected
      ? `Connected as ${s.gmailEmail || 'your Google account'}. The app can read your inbox automatically.`
      : (s.gmailPreconfigured ? 'Not connected. Click Connect Gmail and sign in with your test Google account.' : 'Not connected. Paste a Client ID and connect.');
    pill($('gmail-pill'), s.gmailConnected, s.gmailConnected ? 'Connected' : 'Not connected');
    $('slack-url').value = s.slackConfigured ? s.slackMasked : '';
    $('slack-url').dataset.configured = s.slackConfigured ? '1' : '';
    pill($('slack-pill'), s.slackConfigured, s.slackConfigured ? 'Configured' : 'Not set');
    $('daily-toggle').checked = s.dailyEnabled;
    $('schedule-time').value = s.scheduleTime;
    loadZones(s.timezone);
    $('sched-meta').textContent = s.lastRunAt
      ? `Last run: ${new Date(s.lastRunAt).toLocaleString()} · ${s.lastRunEmails} emails, ${s.lastRunNeeds} need action · status: ${s.lastRunStatus}`
      : 'No run yet.';
    $('ai-fields').style.display = s.aiFromEnv ? 'none' : '';
    $('save-ai-btn').style.display = s.aiFromEnv ? 'none' : '';
    $('clear-ai-btn').style.display = (s.aiConfigured && !s.aiFromEnv) ? '' : 'none';
    $('ai-key').placeholder = s.aiConfigured && !s.aiFromEnv ? 'Saved (paste a new key to replace it)' : 'AIza…';
    pill($('ai-pill'), s.aiConfigured, s.aiConfigured ? 'On' : 'Off — using rules');
    const st = s.aiStatus || {};
    $('ai-meta').textContent = !s.aiConfigured ? 'No key: summaries come from the built-in rules.'
      : `Model ${s.aiModel}${s.aiFromEnv ? ' · key set in the app configuration' : ''} · ${s.aiCount} of ${s.contactsCount} people have an AI summary`
        + (st.at ? ` · last AI update ${new Date(st.at).toLocaleString()}: ${st.updated} written` + (st.pending ? `, ${st.pending} waiting for the next run` : '') : '')
        + (st.error ? ` · last error: ${st.error}` : '');
    if (s.lastSummary) {
      $('last-summary-wrap').style.display = '';
      $('last-summary').textContent = s.lastSummary;
    }
  } catch (e) {
    setStatus('Could not load settings: ' + e.message, false);
  }
}

$('js-origin').textContent = location.origin;
$('redirect-uri').textContent = location.origin + '/oauth2callback';

$('connect-btn').onclick = async () => {
  const clientId = $('client-id').value.trim();
  if (!(preconfigured && !clientId) && !/^\d+-[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    setStatus('That does not look like a Google OAuth Client ID (should end with .apps.googleusercontent.com).', false);
    return;
  }
  const clientSecret = $('client-secret').value.trim();
  try {
    const r = await fetch('/api/gmail/auth-url', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId, clientSecret }) });
    const d = await r.json();
    if (!r.ok || !d.url) { setStatus(d.error || 'Could not start Google sign-in.', false); return; }
    // Google refuses to show its sign-in page inside a frame (403), e.g. the
    // Argus "Edit live" panel. When framed, open sign-in in a new tab instead.
    let framed = true;
    try { framed = window.self !== window.top; } catch {}
    if (!framed) { window.location.href = d.url; return; }
    const tab = window.open(d.url, '_blank');
    if (!tab) {
      $('status').className = 'status err';
      $('status').innerHTML = 'Your browser blocked the Google sign-in tab. <a href="' + d.url.replace(/"/g, '&quot;') + '" target="_blank" rel="noopener">Open Google sign-in</a>';
    } else {
      setStatus('Finish signing in on the Google tab. This page will update when Gmail is connected.', true);
    }
    waitForConnection();
  } catch (e) { setStatus(e.message, false); }
};

async function waitForConnection() {
  for (let i = 0; i < 100; i++) {
    await new Promise(r => setTimeout(r, 3000));
    try {
      const s = await (await fetch('/api/settings')).json();
      if (s.gmailConnected) { await refresh(); setStatus('Gmail connected!', true); return; }
    } catch {}
  }
}

$('disconnect-btn').onclick = async () => {
  await fetch('/api/gmail/disconnect', { method: 'POST' });
  await refresh();
  setStatus('Gmail disconnected.', true);
};

$('save-slack-btn').onclick = async () => {
  const url = $('slack-url').value.trim();
  const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slackWebhook: url }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { setStatus(d.error || 'Could not save.', false); return; }
  await refresh();
  setStatus('Slack webhook saved.', true);
};

$('test-slack-btn').onclick = async () => {
  const url = $('slack-url').dataset.configured === '1' && !$('slack-url').value.includes('…')
    ? undefined
    : ($('slack-url').value.startsWith('https://hooks.slack.com/') ? $('slack-url').value.trim() : undefined);
  const r = await fetch('/api/slack/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
  const d = await r.json().catch(() => ({}));
  setStatus(d.ok ? 'Test message sent to Slack. Check your channel.' : d.error || 'Test failed.', !!d.ok);
};

$('save-sched-btn').onclick = async () => {
  const r = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dailyEnabled: $('daily-toggle').checked, scheduleTime: $('schedule-time').value, timezone: $('timezone').value }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { setStatus(d.error || 'Could not save schedule.', false); return; }
  await refresh();
  setStatus('Schedule saved. The report will post automatically at ' + $('schedule-time').value + ' ' + $('timezone').value + '.', true);
};

$('run-now-btn').onclick = async () => {
  $('run-now-btn').disabled = true;
  $('run-now-btn').textContent = 'Running…';
  try {
    const r = await fetch('/api/run', { method: 'POST' });
    const d = await r.json();
    if (d.ok) setStatus(`Ran: ${d.emails} emails, ${d.needs} need action${d.posted ? ' · posted to Slack' : ' · no Slack webhook set — summary saved below'}.`, true);
    else setStatus('Run failed: ' + d.error, false);
  } catch (e) { setStatus(e.message, false); } finally {
    $('run-now-btn').disabled = false;
    $('run-now-btn').textContent = 'Run now (fetch + post)';
    await refresh();
  }
};

const params = new URLSearchParams(location.search);
if (params.get('connected')) { refresh().then(() => setStatus('Gmail connected!', true)); }
else if (params.get('err')) { refresh().then(() => setStatus('Connection failed: ' + params.get('err'), false)); }
else refresh();

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || ('Request failed (' + r.status + ')'));
  return d;
}
$('save-ai-btn').onclick = async () => {
  const key = $('ai-key').value.trim();
  if (!key) { setStatus('Paste your Gemini API key first.', false); return; }
  try { await post('/api/ai/test', { key }); await post('/api/settings', { geminiKey: key }); $('ai-key').value = ''; setStatus('Key works and is saved. Summaries will be written on the next run, or click "Write summaries now".', true); refresh(); }
  catch (e) { setStatus('Gemini rejected the key: ' + e.message, false); }
};
$('test-ai-btn').onclick = async () => {
  const key = $('ai-key').value.trim();
  try { const d = await post('/api/ai/test', key ? { key } : {}); setStatus('The key works (' + d.model + ').', true); }
  catch (e) { setStatus('Test failed: ' + e.message, false); }
};
$('refresh-ai-btn').onclick = async () => {
  $('refresh-ai-btn').disabled = true; $('refresh-ai-btn').textContent = 'Writing…';
  try { const d = await post('/api/ai/refresh', {}); setStatus(d.error ? 'Stopped early: ' + d.error : `Wrote ${d.updated} AI summaries` + (d.pending ? `; ${d.pending} more will be written on later runs.` : '.'), !d.error); }
  catch (e) { setStatus(e.message, false); }
  finally { $('refresh-ai-btn').disabled = false; $('refresh-ai-btn').textContent = 'Write summaries now'; refresh(); }
};
$('clear-ai-btn').onclick = async () => {
  try { await post('/api/settings', { geminiKey: '' }); setStatus('Key removed. Summaries fall back to the built-in rules for new changes.', true); refresh(); }
  catch (e) { setStatus(e.message, false); }
};

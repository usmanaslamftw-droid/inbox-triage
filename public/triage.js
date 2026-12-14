// Heuristic email triage. Runs in the browser (and Node for tests).
// No model, no API key: predictable, free, and the review step catches misses.

const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun';
const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december';

const DUE_RE = new RegExp(
  '\\b(?:by|before|until|no later than|due|on|within)\\s+(' +
    '(?:the\\s+)?end of (?:the\\s+)?(?:day|week|month|sprint)' +
    '|eod|eow|cob|asap|today|tomorrow|tonight|now|next week|this week|monday|tuesday|wednesday|thursday|friday|saturday|sunday' +
    '|(?:next|this)\\s+(?:' + DAYS + ')' +
    '|(?:' + MONTHS + ')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?' +
    '|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:' + MONTHS + ')' +
    '|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?' +
  ')\\b', 'i');

const URGENT_RE = /\b(asap|urgent|as soon as possible|today|eod|end of (?:the\s+)?day|immediately|right away|deadline|by\s+(?:tomorrow|friday|monday|end of (?:the\s+)?(?:day|week)))\b/i;

// Senders that almost never need a person: automated systems and mailing lists.
const NOISE_SENDER_RE = /^(?:[\w.+-]*[-_.])?(?:no-?reply|no-?replies|noreply|donotreply|do-not-reply|mailer-?daemon|postmaster|notifications|newsletter|automated|automation|calendar|invitations?|slackbot|github|atlassian|zendesk|salesforce|okta|aws-?alerts|statuspage)/i;
const NOISE_BODY_RE = /\b(?:unsubscribe|you are (?:now )?subscribed|this is an automated (?:message|email)|do not reply to this email|don'?t reply to this (?:email|message)|you are receiving this because|to stop receiving|manage your (?:email|notification) preferences)\b/i;
const NOISE_SUBJ_RE = /\b(?:newsletter|weekly digest|monthly digest|promotions?|sale(?:s)? alert|you'?re invited|invitation to|calendar invite|event reminder|receipt|invoice available|your (?:order|bill|statement))\b/i;

// The client's task verbs: "please review / approve / prepare / send me ..."
const ACTION_RE = /\b(?:please\s+)?(?:review|approve|prepare|send(?: me)?|provide|share(?: with me)?|submit|confirm|fix|update|create|complete|finish|sign|fill|resolve|finalize|draft|schedule|book|re-?schedule|attach|do the|take care of|look into|investigate|address|follow up on|action required|need(?:s)? your|waiting on you|require(?:s)? (?:your|action)|your (?:input|approval|sign-?off|feedback|review|decision))\b/i;
const ASK_RE = /\b(?:can you|could you|would you|will you|are you|do you|did you|have you|can we|should we|could we|let me know|what do you think|any thoughts|your thoughts|a quick question|quick question|question for you|check in|following up|circling back|touch base)\b/i;
const WAIT_RE = /\b(?:i'?ll (?:get back|update|let you know)|will get back|once (?:i|we) (?:have|get)|as soon as (?:i|we)|keep you posted|will keep you|checking with|let me check|i'?ll check|awaiting|pending|in the meantime)\b/i;
const FYI_RE = /\b(?:fyi|for your (?:information|reference)|sharing (?:the|a)|here are|here is|meeting notes|minutes|agenda|recap|summary of|report attached|attached|see attached|heads-?up)\b/i;
const OPINION_RE = /\b(?:opinion|thoughts|feedback|feel(?:ing)? about|think about|sounds good to you)\b/i;

const CONF_RE = {
  action: /(?:please|kindly|asap|urgent|action required|need(?:s)? you|waiting on you|by\s+\w|deadline|sign-?off|approval)\b/i,
  reply: /(?:quick question|question|let me know|any thoughts|what do you think)\b/i,
  wait: /(?:i'?ll|will)\b/i,
};

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// --- parsing ---------------------------------------------------------------

function unquote(s) { return s.replace(/^"?([^"]*)"?\s*$/, '$1'); }
function cleanHeader(v) {
  return v.replace(/\s+\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
}
function senderName(addr) {
  if (!addr) return '';
  const m = addr.match(/^"?([^"<@]+)"?\s*</);            // "Name" <email>
  if (m) return m[1].trim();
  const em = addr.match(/[\w.+-]+@[\w.-]+/);              // bare email
  if (em) return em[0].split('@')[0].replace(/[._-]+/g, ' ');
  return addr;
}
function senderEmail(addr) {
  const m = addr.match(/[\w.+-]+@[\w.-]+/);
  return m ? m[0] : '';
}

// Split on lines that start with "From:" — handles Gmail "show original",
// .eml exports, and simple pasted blocks. Fall back to blank-line blocks.
export function parseEmails(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n');
  const emails = [];
  if (/^from:/mi.test(text)) {
    const parts = text.split(/\n(?=from:)/i).filter(Boolean);
    for (const part of parts) {
      const [head, ...bodyLines] = part.split('\n\n', 2);
      const headerBlock = head.split('\n').slice(0, 30).join('\n');
      const get = (name) => {
        const re = new RegExp('^' + name + ':\\s*([\\s\\S]*?)(?=^[A-Za-z-]+:\\s|$)', 'im');
        const m = headerBlock.match(re);
        return m ? cleanHeader(m[1]) : '';
      };
      const from = get('from');
      const subj = get('subject');
      const date = get('date');
      const to = get('to');
      const body = bodyLines.join('\n\n').trim();
      if (!from && !body) continue;
      emails.push({
        id: 'em' + (emails.length + 1),
        fromRaw: from, fromName: senderName(from), fromEmail: senderEmail(from),
        subject: subj, date, to, body: body.slice(0, 20000),
      });
    }
  } else {
    // No headers: treat blank-line blocks as separate emails.
    let n = 0;
    for (const block of text.split(/\n\s*\n\s*\n/)) {
      const lines = block.trim().split('\n').filter(Boolean);
      if (!lines.length) continue;
      n++;
      emails.push({
        id: 'em' + n, fromRaw: '', fromName: 'Unknown', fromEmail: '',
        subject: lines[0].slice(0, 140), date: '', to: '',
        body: lines.slice(0, 200).join('\n').slice(0, 20000),
      });
    }
  }
  return emails;
}

// --- triage ----------------------------------------------------------------

export function triageEmail(e) {
  const subj = e.subject || '';
  const body = e.body || '';
  const hay = (subj + ' ' + body).replace(/\s+/g, ' ');
  const dueM = hay.match(DUE_RE);
  const due = dueM ? dueM[1].replace(/^the\s+/i, '') : '';
  const urgent = URGENT_RE.test(hay);
  const noiseSender = NOISE_SENDER_RE.test(e.fromEmail) || NOISE_SENDER_RE.test(e.fromName) || NOISE_SENDER_RE.test(subj + ' ' + body.slice(0, 200));
  const noiseBody = NOISE_BODY_RE.test(hay) || NOISE_SUBJ_RE.test(subj);
  const bodyLen = body.replace(/\s+/g, ' ').trim().length;
  const tail = body.trim().split(/\s+/).slice(-8).join(' ');
  const isReplyChain = /^re:\s*/i.test(subj);

  let category, confidence = 'medium', reason = '';
  if (noiseSender || noiseBody) {
    category = 'noise'; confidence = 'high'; reason = noiseSender ? 'Automated or no-reply sender' : 'Subscription or automated message';
  } else if (ACTION_RE.test(hay)) {
    category = 'action'; confidence = CONF_RE.action.test(hay) ? 'high' : 'medium';
    reason = 'Asks you to do something';
  } else if (ASK_RE.test(hay) || (bodyLen < 260 && /\?\s*$/.test(hay.trim()))) {
    category = 'reply'; confidence = CONF_RE.reply.test(hay) ? 'high' : 'medium';
    reason = 'Asks a question or wants a response';
  } else if (WAIT_RE.test(hay)) {
    category = 'wait'; confidence = 'medium'; reason = 'They will come back to you';
  } else if (FYI_RE.test(hay)) {
    category = 'fyi'; confidence = 'medium'; reason = 'Informational — no action expected';
  } else if (bodyLen < 60 && !subj) {
    category = 'fyi'; confidence = 'low'; reason = 'Short message, unclear intent';
  } else {
    category = 'fyi'; confidence = 'low'; reason = 'No strong signals — check it';
  }

  let nextStep;
  if (category === 'action') {
    // Prefer a clean task phrase from the subject; fall back to the first action clause anywhere.
    const subjClean = subj.replace(/^\s*(?:re|fwd?|fw)\s*:\s*/i, '').trim();
    const source = ACTION_RE.test(subjClean) ? subjClean : hay;
    const t = source.match(/(?:please\s+)?(?:review|approve|prepare|send(?: me)?|provide|submit|confirm|fix|update|create|complete|sign|fill|resolve|finalize|draft|schedule|book|look into|investigate|address|follow up on)[^.?!]{0,90}/i);
    let what = t ? t[0].replace(/^(please\s+)?/i, '').trim() : 'Respond to the request';
    what = what.replace(/\s+(?:by|before|until|no later than)\s.*$/i, '').trim();
    what = what.charAt(0).toUpperCase() + what.slice(1);
    nextStep = (due ? 'Do: ' + what.charAt(0).toUpperCase() + what.slice(1) + ' by ' + due : 'Do: ' + what.charAt(0).toUpperCase() + what.slice(1)) + (urgent ? ' — urgent' : '');
  } else if (category === 'reply') {
    nextStep = 'Reply: answer the question' + (due ? ' (they want it by ' + due + ')' : '');
  } else if (category === 'wait') {
    nextStep = 'No action: watch for their update' + (isReplyChain ? ' (this is a follow-up — reply if it looks stale)' : '');
  } else if (category === 'fyi') {
    nextStep = 'Read when convenient, then archive';
  } else {
    nextStep = 'Archive or delete — not worth attention';
  }

  const flagged = (category === 'action' || category === 'reply');
  const needsYou = flagged && (confidence === 'high' || urgent);

  return {
    ...e,
    category, confidence, due, urgent,
    reason, nextStep, flagged, needsYou,
    source: (subj ? 'Subject: ' + subj + '\n' : '') + body.slice(0, 300),
    include: true,
  };
}

export function triageAll(raw) {
  return parseEmails(raw).map(triageEmail);
}

// --- morning summary --------------------------------------------------------

export function buildMorningSummary(emails) {
  const list = emails.filter(e => e.include !== false);
  const counts = { action: 0, reply: 0, wait: 0, fyi: 0, noise: 0 };
  for (const e of list) counts[e.category] = (counts[e.category] || 0) + 1;
  const needs = list.filter(e => e.needsYou && e.category !== 'noise');
  const urgent = list.filter(e => e.urgent && e.category !== 'noise');
  const total = list.length;

  const head = total + ' emails · ' + needs.length + ' need your action' + (urgent.length ? ' · ' + urgent.length + ' urgent' : '');
  const text = ['*Morning inbox summary*', head, ''];
  if (needs.length) {
    text.push('*Needs your action*');
    for (const e of needs) {
      const who = e.fromName || e.fromEmail || 'Unknown';
      text.push('• *' + who + '* — ' + (e.subject || '(no subject)') + '\n  ' + e.nextStep + (e.due ? '  _(due ' + e.due + ')_' : ''));
    }
    text.push('');
  }
  const rest = list.filter(e => !e.needsYou);
  if (rest.length) {
    text.push('*Everything else (' + rest.length + ')*');
    for (const e of rest.slice(0, 12)) {
      const who = e.fromName || e.fromEmail || 'Unknown';
      text.push('• ' + who + ' — ' + (e.subject || '(no subject)') + '  _(' + e.category + ')_');
    }
    if (rest.length > 12) text.push('_…and ' + (rest.length - 12) + ' more._');
  }
  text.push('');
  text.push('_' + counts.action + ' action, ' + counts.reply + ' reply, ' + counts.wait + ' wait, ' + counts.fyi + ' FYI, ' + counts.noise + ' noise._');
  return { text: text.join('\n'), counts, needs, rest };
}

export { esc };

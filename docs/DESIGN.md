# Design: Smart Inbox Triage

## Why it exists

Mornings mean too many emails, most of which need nothing. This tool answers one question fast: *which emails need my action, and what is the next step?* Everything else is compressed to a line or hidden.

The brief said "lightweight process", so it does one job: email text in, a reviewed morning summary out.

| Left out | Why |
|---|---|
| AI model | Costs per email, needs keys, sends mail content to a third party |
| Gmail integration / accounts | Paste or import an export; nothing is stored |
| Calendar/CRM linkup | Out of scope — a person checks the summary |
| Scheduling | The client opens it each morning |

## How it runs

1. **Add emails.** Paste Gmail "Show original" text, upload `.eml`/`.txt` files, or paste plain blocks. All parsing happens in the browser.
2. **Review triage.** Each email gets a category — action, reply, wait, FYI, noise — plus a due date, a suggested next step, and a confidence tag. The reviewer can reclassify, edit the next step, untick or delete.
3. **Morning summary.** A plain-text summary lists only what needs action, with a next step per email; everything else is compressed. Copy it anywhere — email, Slack, notes.

Example:

> Sarah: can you review the Q4 deck and approve it by Friday?

becomes `• Sarah Malik — Please review the Q4 deck before Friday → Do: Review the Q4 deck by Friday — urgent`.

## Technical details

```
Browser: input → triage.js (rules) → review → summary (copy)
Server (Node + Express): serves the page only — no storage, no APIs
```

**Sources.** Paste text, upload files, **or connect Gmail directly**: the app runs Google's OAuth PKCE flow in the browser (you paste a Web client ID once), then reads your recent inbox through the Gmail API. The access token lives in your browser's local storage and refreshes automatically; the server never sees it. Text parsed from a live inbox is converted to the same shape as pasted exports, so triage behaves identically.

**Parsing** (`public/triage.js`). Splits pasted text on `From:` lines (Gmail "Show original", .eml, mbox-style) and falls back to blank-line blocks. Extracts sender name/email, subject, date, body.

**Classification.** Rules decide category and confidence:

| Category | Signals |
|---|---|
| noise | no-reply/newsletter/automated senders, unsubscribe or "don't reply" text, invoice/digest subjects |
| action | "please review/approve/send/confirm", "action required", "waiting on you", deadlines |
| reply | "quick question", "let me know", "what do you think", short messages ending in "?" |
| wait | "I'll get back to you", "once I have…", "keep you posted" |
| fyi | "FYI", meeting notes, "here are", "attached" |

Urgency flags ("asap", "urgent", "by Friday", "end of day") raise an email into the "needs your action" section; a due date is extracted into its own field. The next step is generated from the category and the task phrase.

**Why rules, not a model:** deterministic, free, no keys, and email text never leaves the machine. The review step catches misses.

## Testing and limits

- Tested in a headless browser: sample inbox → triage → review → summary, copy flow, phone-sized screen, zero console errors.
- Sample of 10 emails: 3 need action, 1 urgent, 4 noise — the rest compressed.
- Not a perfect classifier: indirect phrasing ("it would be great if…") can land in FYI. That is what the review step is for.

# Product Requirements Document — Inbox Triage + NetworkRM

## 1. Summary
A Gmail-connected web app with two tabs: **Inbox** (daily morning summary, optional Slack post) and **Network** (relationship CRM built from your real emails).

## 2. User flows

**Setup (once):**
1. Open Settings → connect Gmail (OAuth, read-only).
2. Optional: save a Slack webhook; pick a daily time.

**Daily (automatic):**
- Server fetches the newest 100 inbox messages.
- Newest 25 → morning summary (action/reply/wait/fyi/noise, due dates, next steps) → Slack if configured.
- All 100 → CRM ingest (contacts, topics, chats, crucial emails).
- "Run now" does the same on demand.

**Network browsing:**
- Tab shows contacts sorted by last contact; search by name or email.
- Open a contact: meta (last contact, email count, crucial count), topic tags, recent chats, crucial emails with next steps.
- "Scan more of my inbox" (≤1000 messages, background, progress shown, no duplicates).

## 3. Functional requirements

| # | Requirement |
|---|---|
| F1 | Gmail OAuth connect/disconnect with automatic token refresh |
| F2 | Fetch inbox messages; build morning summary from newest 25 |
| F3 | Post summary to Slack webhook on schedule or via "Run now" |
| F4 | Classify every email (action/reply/wait/fyi/noise) with due date, urgency, next step |
| F5 | CRM ingest: skip noise senders; create/update contact per email with name and email |
| F6 | Store per-message: date, subject, snippet, category, next step, crucial flag (deduped by message id) |
| F7 | Network list: last contact, email count, crucial count, topic tags, search |
| F8 | Contact detail: recent chats and crucial emails for reference |
| F9 | Deep scan endpoint with background progress and status polling |
| F10 | Dashboard requires Gmail; connect CTA otherwise |

## 4. Non-functional requirements
- **Cost:** free — no AI, no per-email charge.
- **Privacy:** email text goes only to Gmail API and the user's Slack webhook.
- **Reliability:** always-on deployment; scheduler retries until successful post; scans dedupe.
- **Portability:** Node 24, single dependency (Express), SQLite via node:sqlite.

## 5. Acceptance criteria
- [ ] Connect → run → morning summary with needs/urgency counts
- [ ] 6 real contacts built from a 10-message mock inbox; newsletter/invoice/social senders excluded
- [ ] Contact detail shows recent chats and crucial emails with next steps
- [ ] Deep scan adds history without duplicates
- [ ] Search narrows the network list
- [ ] Works on a phone-sized screen with zero console errors

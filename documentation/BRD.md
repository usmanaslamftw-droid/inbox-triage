# Business Requirements Document — Inbox Triage + NetworkRM

## 1. Problem
Two related pains, one inbox:
1. Morning mail is overwhelming — most emails need nothing, and the few that need action get buried.
2. Professional contacts and past conversations are scattered across old emails — it is hard to remember who someone is, what was discussed, or when you last connected, and nobody wants to maintain another database.

## 2. Goal
From one Gmail connection: a daily, filtered morning summary (what needs action, with the next step) **and** a relationship CRM (NetworkRM) that keeps track of the people you talk to — context, recent chats, crucial emails — updated automatically on every run.

## 3. Users
- **Primary:** anyone whose inbox is hard to manage in the mornings and wants to stay connected with their network.
- **Secondary:** the Slack channel that receives the daily summary.

## 4. Value
- Morning inbox time becomes one summary; noise is filtered, nothing is deleted.
- Relationships and conversation context are rebuilt automatically from email — no manual database.
- People are identified by the name they sign with, so shared or test addresses still give separate contacts.
- Each contact gets a short written summary of the likely relationship.
- Free to run: rules need no AI; optional AI summaries use Gemini's free tier.

## 5. Success metrics
- Actionable emails appear in the morning summary with a next step.
- Real people appear in Network with last contact, topics, recent chats, and crucial emails.
- Different people signing from one address appear as separate contacts.
- Every contact has a readable relationship summary.
- Noise senders never become contacts.
- Network updates on every run; deeper history available via scan.

## 6. Constraints
- Works with no AI key; AI is an optional upgrade on a free key.
- Gmail-only — no paste/upload flow.
- Email text is only sent to the Gmail API and the user's own Slack webhook.
- Settings and CRM data live in the app's own database.

## 7. Out of scope
- Sending or replying to email; deleting or archiving.
- Calendar/CRM integrations.
- Manual contact editing (read-mostly CRM; data is derived from email).
- AI for triage or relationship scoring (AI only writes summaries).

## 8. Risks
| Risk | Mitigation |
|---|---|
| Rules misclassify an email | Confidence tags; summary lists only needs-action; noise never pollutes contacts |
| Gmail token expires | Server-side refresh token, automatic refresh |
| Slack webhook fails | Run records the error and retries until posted |
| CRM misses an older contact | "Scan more of my inbox" pulls up to 1000 messages |
| Duplicates from re-runs | Message ids are unique in storage |
| Free AI limit runs out | AI step stops; rules summary stays; remaining people are done on later runs |
| Email text sent to Google AI | Only when a key is added; capped excerpts; stated in Settings |
| No signature, or an unusual one | Falls back to the sender's display name |
| Summary guesses the relationship wrong | Worded as "looks like"; based only on that person's emails |

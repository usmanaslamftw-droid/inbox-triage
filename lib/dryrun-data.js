// Dry-run email generator.
// Every dry run sends 25 emails: 20 from the SAME core relationships (stable
// senders/signatures, regenerated subjects + bodies) so the Network tab keeps
// building on a consistent set of contacts, plus 5 NEW relationships per run
// following the same patterns.
export const DRYRUN_COUNT = 25;
export const CORE_COUNT = 20;
export const NEW_COUNT = 5;

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const int = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

// --- Core relationships: same sender/signature every run, regenerated content ---
// Each template: { tag, sig (the relationship identity), subject(), body() }
const CORE = [
  { tag: 'Priority', sig: 'James Wong\nPartner, Peak VC', subject: () => 'Update on Series ' + pick(['A', 'B', 'C']) + ' Terms', body: () => "Hi,\n\nWe've gone through the latest term sheet and a few revisions came back from the partnership. The valuation range is unchanged, but they want to tighten the liquidation preference and add a modest anti-dilution clause. Given how central the round is, I'd suggest we talk through the implications before you push back.\n\nCan we grab 30 minutes this week?" },
  { tag: 'Priority', sig: 'Alex Patel\nEngineering Lead, EngTeam', subject: () => 'Urgent: API Latency Report', body: () => "Hi,\n\nQuick heads-up: we're seeing sustained API latency over the last " + int(24, 72) + ' hours and a few customers have complained. The team is investigating, but I wanted to flag it as urgent so we can prioritise fixes over the next sprint.\n\nI\'ll send a detailed report by end of day.' },
  { tag: 'Priority', sig: 'Sophie Martin\nEnterprise Client, ClientCo', subject: () => 'Complaint Escalation: Data Migration Failure', body: () => "Dear Nicolas,\n\nI'm writing to escalate a serious issue: the data migration we agreed on has failed twice, and our team is blocked. This is impacting our operations and needs to be resolved urgently.\n\nPlease set up a meeting with the relevant technical and product teams so we can close this out — and I'd like a direct call with you as well." },
  { tag: 'Priority', sig: 'Hannah Green\nBoard Member, ArchBoard', subject: () => 'Draft Board Agenda', body: () => "Dear Nicolas,\n\nPlease find attached the draft agenda for next week's board meeting. I've included the Q4 figures, hiring update and a slot for the funding discussion.\n\nCould you confirm the agenda and set aside time to walk through it before the meeting?" },
  { tag: 'Lead', sig: 'RandomStartup\nBusiness Development', subject: () => 'AI Plugin Partnership Proposal', body: () => "Hi there,\n\nWe're an early-stage startup building an AI plugin that integrates directly with your product. We think it could add real value for your users and we're looking for a few launch partners.\n\nWould you be open to a quick call this week?" },
  { tag: 'Lead', sig: 'City A.M.\nPress Team', subject: () => 'Interested in Your View on UK Tech Investment', body: () => "Dear Nicolas,\n\nI'm putting together a piece on UK tech investment trends and would value your perspective on where the market is heading.\n\nWould you have 10 minutes for a short interview this week?" },
  { tag: 'Lead', sig: 'David Zhou\nInvestor, Series B Partners', subject: () => 'Investor Dinner – Can You Attend?', body: () => "Dear Nicolas,\n\nI'm hosting an informal dinner with a few founders and investors next week — a good chance to catch up without the pitch deck.\n\nCan you attend? Let me know and I'll save you a seat." },
  { tag: 'Internal', sig: 'AWS Billing', subject: () => 'Monthly Cloud Spend Alert', body: () => 'Hello,\n\nThis is an automated notice that your projected cloud bill for the current cycle is exceeding your monthly budget by roughly ' + int(12, 28) + '%. Spend is up across compute and data transfer.\n\nPlease review your usage and adjust capacity if needed. A full breakdown is attached.' },
  { tag: 'Internal', sig: 'Priya Singh\nCustomer Success, CustomerHQ', subject: () => 'Feedback: Onboarding Confusion', body: () => "Hi Nicolas,\n\nI wanted to share feedback we received from a customer today: the onboarding flow is confusing, especially around workspace setup. They've asked for clearer steps.\n\nI've opened a support ticket and will forward it to the relevant teams for investigation." },
  { tag: 'Internal', sig: 'Janet Cole\nFinance Manager, FinTeam', subject: () => 'URGENT: Audit Preparation Missing Docs', body: () => "Hi Nicolas,\n\nURGENT: we're missing key paperwork for the upcoming audit — signed contracts from two vendors and the Q3 reconciliation notes. The auditors need these by end of week.\n\nCan you chase these today? I've listed exactly what's outstanding below." },
  { tag: 'Internal', sig: 'Tom Evans\nEngineer, EngTeam', subject: () => 'Suggesting Architecture Review Next Sprint', body: () => "Hi Nicolas,\n\nI'd like to propose a deep-dive on infrastructure scalability next sprint. Our current architecture will start feeling the strain as usage grows, and there are cost implications worth discussing.\n\nCan we set up a meeting with you to walk through the options?" },
  { tag: 'Recruitment', sig: 'ScaleTeam Recruitment\nTalent Team', subject: () => 'Candidate Profile: Senior Backend Engineer', body: () => "Hi,\n\nWe've identified a strong candidate for your Senior Backend Engineer role and have attached their profile. They match the requirements closely and are available to start within a month.\n\nWorth a review when you get a chance — happy to arrange a first interview." },
  { tag: 'Recruitment', sig: 'ScaleTeam HR\nTalent Team', subject: () => 'Interview Slots for Backend Candidate', body: () => "Hi,\n\nWe have interview slots available for the backend candidate over the next two weeks. Could you confirm which times work, and we'll set something up with the CEO if needed?" },
  { tag: 'PR', sig: 'SaaS Expo\nConference Team', subject: () => 'Speaker Invitation: London SaaS Expo', body: () => "Dear Nicolas,\n\nWe would be delighted to invite you to speak on the CRM scalability panel at the London SaaS Expo next quarter. It's a great chance to showcase how your team handles growth.\n\nCould you confirm availability by next week? We're happy to work around your schedule." },
  { tag: 'PR', sig: 'TechCrunch\nPress Team', subject: () => 'Request for Comment: CRM Scalability', body: () => "Hi Nicolas,\n\nI'm writing a piece on how SaaS companies scale their CRM systems, and your name came up as someone with strong views on the topic.\n\nWould you be able to share a comment on what's worked for you? Happy to give your PR team a heads-up on anything quoted." },
  { tag: 'Networking', sig: 'Founder Forum\nEvents Team', subject: () => 'Invite: SaaS Founders Roundtable', body: () => "Dear Nicolas,\n\nYou're invited to our SaaS founders roundtable dinner in London next month — an informal evening with a small group of founders over dinner.\n\nIt's a valuable networking opportunity; space is limited so let us know soon." },
  { tag: 'Networking', sig: 'Zoom\nWebinars', subject: () => 'Upcoming Webinar: ' + pick(['Future of SaaS', 'AI-Native Products', 'Pricing Trends', 'What Buyers Expect Next']), body: () => "Hello,\n\nJoin our upcoming webinar on the future of SaaS — we'll cover AI-native products, pricing trends and what buyers expect next. Registration is free and open.\n\nSave your spot today." },
  { tag: 'Invoice', sig: 'JustEat\nReceipts', subject: () => 'Your Receipt from Last Night', body: () => 'Hi,\n\nThanks for ordering with JustEat last night. Your receipt is attached for the team dinner order.\n\nThis is an automated email — no action needed.' },
  { tag: 'Personal', sig: 'Mum', subject: () => 'Sunday Roast Plans', body: () => "Hello love,\n\nAre you coming for Sunday roast this weekend? I'm planning a proper family lunch and would love to have you. Let me know what time suits." },
  { tag: 'Spam', sig: 'Crypto Blast\n\nUnsubscribe.', subject: () => 'Double Your Money in ' + int(2, 7) + ' Days!', body: () => "Hey,\n\nDouble your money in " + int(2, 7) + " days with our exclusive crypto signal! Limited slots, act now before it's too late. Click here to start." },
];

// --- New relationships: 5 picked fresh each run, following the same patterns ---
const NEW_POOL = [
  { tag: 'Priority', sig: 'Sarah Lin\nInvestor, Peak VC', subject: () => 'Draft Board Deck Feedback', body: () => "Hi Nicolas,\n\nI've gone through your latest draft deck and left comments. The traction section is strong — a couple of the financial projections need tightening before we show them to the wider partnership.\n\nLet me know if you'd like to walk through the comments." },
  { tag: 'Priority', sig: 'Lucas Brown\nAccount Manager, CustomerHQ', subject: () => 'Account Cancelled: Large Enterprise Client', body: () => 'Hi Nicolas,\n\nI need to flag that one of our large enterprise clients has cancelled their account — they cited cost and said they were weighing other options.\n\nI think we can still win them back if we meet quickly to address their concerns. Can we get something on your calendar?' },
  { tag: 'Internal', sig: 'Caroline Fischer\nCompliance Officer, EU Compliance', subject: () => 'Reminder: Data Privacy Filing Due Next Month', body: () => "Dear Nicolas,\n\nA reminder that the annual data-privacy filing is due next month. We'll need input from your technical teams on data-processing activities.\n\nPlease treat this as a priority so we meet the deadline comfortably." },
  { tag: 'Internal', sig: 'Emily Hart\nPolicy Lead, EU Compliance', subject: () => 'New Data Residency Guidelines (EU)', body: () => "Dear Nicolas,\n\nThe EU regulator has published updated data-residency guidelines that will affect SaaS providers like yours. Key changes touch where customer data can be stored and the new breach-notification window.\n\nI'd recommend a quick review with your technical and legal teams so we can confirm compliance before the transition period closes." },
  { tag: 'Networking', sig: 'Eventbrite\nTickets', subject: () => 'Your Ticket Confirmation – SaaS Expo', body: () => 'Hi Nicolas,\n\nThanks for registering! Your ticket to SaaS Expo is confirmed — details and QR code are below. See you there.' },
  { tag: 'Networking', sig: 'Airbnb\nReservations', subject: () => 'Upcoming Reservation Details', body: () => 'Hi Nicolas,\n\nYour upcoming reservation details are confirmed — check-in instructions and the address are below. You can review the booking at any time.' },
  { tag: 'Personal', sig: 'Uncle Raj', subject: () => 'Need Advice on Mortgage Renewal', body: () => "Hi Nicolas,\n\nHope you're well. I'm looking at renewing my mortgage and could really use your advice — I know you're good with numbers. It's nothing urgent, just wanted your thoughts on fixed vs variable.\n\nShall I message you on WhatsApp so we can chat properly?" },
  { tag: 'Spam', sig: 'LinkedIn Updates\n\nYou\'re receiving this because you enabled email notifications. Unsubscribe.', subject: () => int(5, 25) + ' New Connection Requests', body: () => 'Hi Nicolas,\n\nYou have ' + int(5, 25) + ' new connection requests waiting. Several of them look relevant to your network.\n\nReview and respond now.' },
  { tag: 'Spam', sig: 'Product Hunt\nDaily Digest\n\nUnsubscribe at any time.', subject: () => 'Daily Digest: Top SaaS Tools', body: () => "Hi,\n\nHere's today's digest of the top SaaS tools launches: new AI writing assistants, analytics dashboards and project management upgrades — plus a roundup of what's trending this week." },
  { tag: 'Spam', sig: 'SaaS Tools Weekly\n\nUnsubscribe anytime.', subject: () => 'Top 5 Plugins for CRM', body: () => 'Hi,\n\nThis week: the top 5 plugins your CRM is missing — from email tracking to pipeline automation. Quick reads, zero fluff.' },
];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 20 core (same relationships, regenerated content) + 5 new relationships.
export function generateDryRunEmails(count = DRYRUN_COUNT) {
  const out = [];
  for (const t of CORE) {
    out.push({ tag: t.tag, subject: t.subject(), body: t.body(), sig: t.sig });
  }
  for (const t of shuffle(NEW_POOL).slice(0, NEW_COUNT)) {
    out.push({ tag: t.tag, subject: t.subject(), body: t.body(), sig: t.sig });
  }
  return out.slice(0, count);
}

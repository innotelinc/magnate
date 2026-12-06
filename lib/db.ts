import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dbPath =
  process.env.DATABASE_PATH ||
  path.join(process.cwd(), "data", "magnate.db");

fs.mkdirSync(path.dirname(dbPath), { recursive: true });

// `next build` imports this module from several parallel workers at once, and
// every one opens the same SQLite file. A generous busy timeout plus tolerating
// a transient lock failure on the WAL pragma keeps concurrent first-open from
// crashing the build with SQLITE_BUSY ("database is locked").
export const db = new Database(dbPath, { timeout: 15_000 });
try {
  db.pragma("busy_timeout = 15000");
  db.pragma("journal_mode = WAL");
} catch {
  // Another worker is initializing the same database right now. WAL is only an
  // optimization — the database works fine without it.
}
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT,
    price_monthly_cents INTEGER NOT NULL DEFAULT 0,
    price_yearly_cents INTEGER NOT NULL DEFAULT 0,
    stripe_product_id TEXT,
    stripe_price_monthly_id TEXT,
    stripe_price_yearly_id TEXT,
    features TEXT NOT NULL DEFAULT '[]',
    highlighted INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    -- Voice agents: the agent a plan includes, what each ADDITIONAL agent
    -- costs per month, and whether the plan's agents may run under time
    -- conditions (the hours an agent answers, and the hours it hands off).
    agents_included INTEGER NOT NULL DEFAULT 0,
    agent_addon_cents INTEGER NOT NULL DEFAULT 0,
    time_conditions INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tenants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    tagline TEXT NOT NULL DEFAULT 'Subscription Platform',
    description TEXT,
    domains TEXT NOT NULL DEFAULT '[]',
    footer_note TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    jellyfin_user_id TEXT,
    stripe_customer_id TEXT,
    stripe_subscription_id TEXT,
    plan_id INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',
    current_period_end INTEGER,
    password_enc TEXT,
    credentials_claimed_at TEXT,
    provisioning_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (plan_id) REFERENCES plans(id)
  );

  CREATE TABLE IF NOT EXISTS credential_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    checkout_session_id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    claimed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    token TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );

  -- Standing admin API keys: the credential automation changes the catalog with.
  -- A session is a person at a browser and expires in a week; this is what makes
  -- routine work (create a plan, re-price one, read a status) possible without a
  -- person and without break-glass. Only a SHA-256 of the key is kept, so the
  -- database — and any copy of it — is not a set of working credentials, and a
  -- key that is lost is replaced rather than recovered.
  CREATE TABLE IF NOT EXISTS admin_api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT,
    revoked_at TEXT
  );

  CREATE TABLE IF NOT EXISTS webhook_events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    processed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS referral_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    referrer_user_id INTEGER NOT NULL,
    referred_user_id INTEGER NOT NULL,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS payments (
    invoice_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'usd',
    period_start INTEGER,
    period_end INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One-off purchases (server-to-server, consuming platforms like Rizz Aura).
  -- Keyed by the Stripe Checkout session id; consumers are told via the
  -- fulfillment webhook (settings.purchase_fulfillment_url), never by holding
  -- Stripe keys. Distinct from payments (subscription invoices) so recurring
  -- MRR analytics are not polluted by cash-shop revenue.
  CREATE TABLE IF NOT EXISTS one_time_purchases (
    session_id TEXT PRIMARY KEY,
    item_slug TEXT NOT NULL,
    item_name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'usd',
    customer_email TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    fulfilled_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Sage sessions: one OmniRoute gateway key, one fifteen-minute window.
  -- A row per seat bought, keyed on the Stripe Checkout session so a redelivered
  -- webhook can find what it already minted instead of spending a second key
  -- (docs/sage-sessions.md). The stored gateway_key is only live until
  -- expires_at, at which point the sweep deletes the key on the gateway and the
  -- value here is a dead string.
  CREATE TABLE IF NOT EXISTS sage_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    stripe_session_id TEXT NOT NULL,
    seat INTEGER NOT NULL DEFAULT 1,
    plan_slug TEXT NOT NULL,
    plan_name TEXT NOT NULL,
    customer_email TEXT,
    amount_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'usd',
    gateway_key_id TEXT,
    gateway_key TEXT,
    gateway_key_name TEXT,
    state TEXT NOT NULL DEFAULT 'pending',
    issued_at TEXT,
    expires_at TEXT,
    revoked_at TEXT,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

/* ---------- schema migrations (idempotent, safe on existing DBs) ---------- */

function ensureColumn(
  table: string,
  column: string,
  ddl: string,
): void {
  const has = () =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>).some((c) => c.name === column);

  if (has()) return;
  try {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${ddl}`).run();
  } catch (err) {
    // Concurrent build workers race the same ALTER. If another worker added
    // the column between our PRAGMA check and this statement, swallow it.
    if (has()) return;
    throw err;
  }
}

ensureColumn("users", "tenant_id", "tenant_id INTEGER NOT NULL DEFAULT 1");
ensureColumn("users", "referral_code", "referral_code TEXT");
ensureColumn("users", "referred_by", "referred_by TEXT");
ensureColumn(
  "users",
  "referrals_count",
  "referrals_count INTEGER NOT NULL DEFAULT 0",
);
ensureColumn(
  "users",
  "referral_earned_cents",
  "referral_earned_cents INTEGER NOT NULL DEFAULT 0",
);
ensureColumn(
  "users",
  "payment_failed_count",
  "payment_failed_count INTEGER NOT NULL DEFAULT 0",
);
ensureColumn("users", "last_payment_failed_at", "last_payment_failed_at TEXT");
ensureColumn("users", "winback_status", "winback_status TEXT");
// Free Jellyfin access granted with any purchase (3 months from the grant).
// A unix-seconds timestamp, not a boolean: expiry is then a read-time check in
// the entitlements API rather than a scheduled job that can be missed.
ensureColumn("users", "jellyfin_grant_until", "jellyfin_grant_until INTEGER");
// The line Zeus assigned after a Zeus-service purchase (the phone plan and the
// agents add-on both live in that funnel). Stored so the success page can show
// the number the buyer is paying for instead of a "set it up yourself" note;
// `provisioning_error` carries the reason when the assignment did not happen.
ensureColumn("users", "zeus_number", "zeus_number TEXT");

// The domain of the mail tenant an Oasis-service plan bought. The tenant is
// built by Cerulean (which forwards the request to Oasis), so what Magnate
// keeps is the domain it asked for and, when that failed,
// `provisioning_error` — never a password, which is handed out once.
ensureColumn("users", "mail_domain", "mail_domain TEXT");

// The service a plan belongs to. Empty ("generic") = the platform-wide
// membership the storefront sells; any other value is a product funnel: the
// master dashboard prices each service here, and that service's subscribe page
// reads its own price back through /api/plans?service=<slug>.
ensureColumn("plans", "service", "service TEXT NOT NULL DEFAULT 'generic'");

// How a plan is sold. An empty `billing_unit` is the usual whole subscription —
// every plan predates the column, so that is what they are. A named unit
// ("class") means the plan is bought in *multiples* of it: the checkout asks for
// a count and bills that many, so the price is per unit rather than per plan.
ensureColumn("plans", "billing_unit", "billing_unit TEXT NOT NULL DEFAULT ''");

// What one unit costs, in cents, per month. Zero means no per-unit price is set
// — a plan can name a unit before it is priced, and quoting a per-unit amount
// that nobody set is the one thing the catalog must never do.
ensureColumn(
  "plans",
  "price_per_unit_cents",
  "price_per_unit_cents INTEGER NOT NULL DEFAULT 0",
);

// The token the Sage app redeems. A bought key used to be a string the buyer
// copied out of the success page by hand; now the page also offers a link that
// carries this token, and the app exchanges it for the key itself. The token is
// useless on its own — the claim endpoint answers only while the seat's window
// is open — so it is not a second credential to protect, just an address for
// the one that already exists.
ensureColumn("sage_sessions", "claim_token", "claim_token TEXT");

// Sessions minted before the column existed still get a token, so a buyer whose
// confirmation page is already open can claim the key that was issued to them.
db.prepare(
  "UPDATE sage_sessions SET claim_token = lower(hex(randomblob(18))) WHERE claim_token IS NULL",
).run();

// The recurring Stripe Price for ONE unit of a per-unit plan. A third price
// column because the other two are the plan-level amounts, which a per-unit plan
// leaves at zero ($0/month for the whole plan, multiplied by the count).
ensureColumn(
  "plans",
  "stripe_price_per_unit_id",
  "stripe_price_per_unit_id TEXT",
);

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code
    ON users(referral_code);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_events_referred
    ON referral_events(referred_user_id);
  CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id);
  CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at);
  -- One key per seat: the webhook retries until it is marked processed, and a
  -- seat that already holds a live key must not get a second one.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sage_sessions_seat
    ON sage_sessions(stripe_session_id, seat);
  CREATE INDEX IF NOT EXISTS idx_sage_sessions_state
    ON sage_sessions(state, expires_at);
  -- A claim token names exactly one seat; two rows sharing one would let a
  -- single purchase open two keys.
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sage_sessions_claim
    ON sage_sessions(claim_token);
`);

export interface Plan {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  price_monthly_cents: number;
  price_yearly_cents: number;
  stripe_product_id: string | null;
  stripe_price_monthly_id: string | null;
  stripe_price_yearly_id: string | null;
  features: string;
  highlighted: number;
  active: number;
  sort_order: number;
  service: string;
  /** The unit this plan is sold in multiples of (e.g. "class"); "" = one plan. */
  billing_unit: string;
  /** What one unit costs per month, in cents; 0 = no per-unit price set. */
  price_per_unit_cents: number;
  /**
   * Voice agents this plan includes, and what each ADDITIONAL agent costs per
   * month (0 = the plan sells no agents). One included agent is the usual
   * case: a phone line answers with its agent, and more agents answer more
   * calls at once, so the next ones are the add-on, sold per agent.
   */
  agents_included: number;
  agent_addon_cents: number;
  /**
   * 1 when the plan's agents may be put under time conditions — the hours an
   * agent answers, and the hours it hands off. It applies to voice agents and
   * to automation alike; 0 means the agents are always on.
   */
  time_conditions: number;
  /** The recurring Stripe Price for one unit, when the plan is sold per unit. */
  stripe_price_per_unit_id: string | null;
  /** Authentik paid-tier group for subscribers; null = PAID_GROUPS default. */
  authentik_group?: string | null;
  created_at: string;
}

export interface UserRow {
  id: number;
  email: string;
  username: string;
  jellyfin_user_id: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  plan_id: number | null;
  status: string;
  current_period_end: number | null;
  password_enc: string | null;
  credentials_claimed_at: string | null;
  provisioning_error: string | null;
  tenant_id: number;
  referral_code: string | null;
  referred_by: string | null;
  referrals_count: number;
  referral_earned_cents: number;
  payment_failed_count: number;
  last_payment_failed_at: string | null;
  winback_status: string | null;
  jellyfin_grant_until: number | null;
  zeus_number: string | null;
  mail_domain: string | null;
  created_at: string;
}

export interface Tenant {
  id: number;
  slug: string;
  name: string;
  tagline: string;
  description: string | null;
  domains: string;
  footer_note: string | null;
  active: number;
  created_at: string;
}

export function parseFeatures(plan: Pick<Plan, "features">): string[] {
  try {
    const parsed = JSON.parse(plan.features);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Parse a tenant's comma/JSON-separated domain list into hostnames. */
export function parseTenantDomains(tenant: Pick<Tenant, "domains">): string[] {
  const raw = tenant.domains.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // fall through to comma-separated parsing
  }
  return raw
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

interface DefaultPlan {
  name: string;
  slug: string;
  description: string;
  price_monthly_cents: number;
  price_yearly_cents: number;
  features: string;
  service: string;
  highlighted: number;
  sort_order: number;
  /** The unit the plan is sold in multiples of; "" = one subscription. */
  billing_unit?: string;
  /** What one unit costs, in cents (per session for a Sage plan). */
  price_per_unit_cents?: number;
  /** Voice agents included with the plan (0 = none). */
  agents_included?: number;
  /** What each additional agent costs per month, in cents. */
  agent_addon_cents?: number;
  /** 1 when the plan's agents may run under time conditions. */
  time_conditions?: number;
}

const DEFAULT_PLANS: DefaultPlan[] = [
  {
    // Basic/Standard/Premium ARE the Monarch streaming membership today — the
    // storefront grid is Monarch's funnel. The dashboard re-prices any of them.
    name: "Basic",
    slug: "basic",
    description: "Great for getting started on a single device.",
    price_monthly_cents: 300,
    price_yearly_cents: 3000,
    features: JSON.stringify([
      "Unlimited movies & TV shows",
      "Stream on 1 device at a time",
      "480p Standard Definition",
      "Watch on TV, phone & tablet",
    ]),
    service: "monarch",
    highlighted: 0,
    sort_order: 0,
  },
  {
    name: "Standard",
    slug: "standard",
    description: "Perfect for streaming on a couple of devices.",
    price_monthly_cents: 700,
    price_yearly_cents: 7000,
    features: JSON.stringify([
      "Unlimited movies & TV shows",
      "Stream on 2 devices at once",
      "1080p Full HD quality",
      "Watch on TV, phone & tablet",
    ]),
    service: "monarch",
    highlighted: 0,
    sort_order: 1,
  },
  {
    name: "Premium",
    slug: "premium",
    description: "The full experience for the whole household.",
    price_monthly_cents: 1000,
    price_yearly_cents: 10000,
    features: JSON.stringify([
      "Everything in Standard",
      "Stream on 4 devices at once",
      "4K HDR quality",
      "Priority support",
      "Early access to new content",
      "Exclusive movie & TV request access",
    ]),
    service: "monarch",
    highlighted: 1,
    sort_order: 2,
  },
  {
    name: "AI Agents",
    slug: "agents",
    // service="zeus": the Capstone voice-agents add-on is priced for (and sold
    // from) the Zeus funnel, not the generic storefront.
    service: "zeus",
    description:
      "AI voice agents for a plan that does not include one: one agent answers your calls, and every extra agent is $49/month. Home or business — the add-on is sold per agent, so more agents handle more calls at once.",
    price_monthly_cents: 4900,
    price_yearly_cents: 49000,
    features: JSON.stringify([
      "One AI voice agent answering your calls",
      "Inbound DID routing for voice agents",
      "Workflow Studio access",
      "Time conditions: the hours the agent answers",
      "Extra agents free — more agents answer more calls",
    ]),
    // The extra agents are free for now: nothing meters how much an agent
    // is used yet, so the plan quotes no per-agent price.
    agents_included: 1,
    agent_addon_cents: 0,
    time_conditions: 1,
    // highlighted=2 marks an add-on plan: purchasable via /signup?plan=agents
    // but hidden from the storefront pricing grid (listStorefrontPlans).
    highlighted: 2,
    sort_order: 100,
  },
  {
    // The Genie preview subdomain. Genie serves previews from a wildcard
    // (`*.genie.innotel.us`); an auto address is `p<port>`, and this plan is what
    // lets a subscriber hold a *name* instead — `acme.genie.innotel.us` — that
    // keeps pointing at their workspace across restarts. Magnate claims the name
    // from Genie after checkout (see lib/genie.ts), and Genie re-checks the
    // entitlement before it grants it.
    name: "Genie Subdomain",
    slug: "genie",
    service: "genie",
    description:
      "Your own name under genie.innotel.us for a preview you run in OnTrak Genie.",
    price_monthly_cents: 500,
    price_yearly_cents: 5000,
    features: JSON.stringify([
      "Your own address, e.g. acme.genie.innotel.us",
      "Routes to a preview server in your Genie workspace",
      "Cancel anytime — the address is released",
    ]),
    highlighted: 0,
    sort_order: 98,
  },
  {
    // The Zeus phone plan. Zeus's own subscribe page has always shown it at
    // $19.99/mo, but it was set up inside the Zeus portal, so the one funnel
    // that can actually create an account (Magnate's signup) had no plan to
    // sell it with — "Get Phone" dead-ended on an Authentik notice. Now it is
    // a Magnate plan like the agents add-on, and Zeus's page reads it back
    // through /api/plans?service=zeus instead of hard-coding the price.
    //
    // No yearly price: Zeus has never quoted one, and inventing a discount
    // here would put a number on the checkout that no page advertises.
    name: "Phone",
    slug: "phone",
    service: "zeus",
    description: "Your own number with calls, SMS, fax and voicemail — set up in the Zeus portal after checkout.",
    price_monthly_cents: 1999,
    price_yearly_cents: 0,
    features: JSON.stringify([
      "Your own phone number",
      "Softphone extension for every device",
      "SMS messaging",
      "Voicemail with transcription & AI summaries",
      "Fax (send and receive)",
      "One AI voice agent included",
      "Extra agents free — more agents answer more calls",
    ]),
    // One agent answers the line, and every further agent is the add-on: Home
    // is the one included agent; Business is more agents answering more calls
    // at once, each at the add-on price. Time conditions are included on both.
    // The extra agents are free for now: nothing meters how much an agent
    // is used yet, so the plan quotes no per-agent price.
    agents_included: 1,
    agent_addon_cents: 0,
    time_conditions: 1,
    highlighted: 0,
    sort_order: 99,
  },
  {
    // Jellyfin is the streaming engine Monarch runs on, sold as its own
    // product too. Two promotions attach to it: a general 7-day free trial for
    // anyone (applied at checkout), and a 3-month free add-on granted with any
    // other purchase (see lib/jellyfin.ts — the grant, not this plan, is what
    // "free with any purchase" means).
    name: "Jellyfin Streaming",
    slug: "jellyfin",
    service: "jellyfin",
    description:
      "Your own private streaming server — movies, shows and live TV, on your devices.",
    price_monthly_cents: 500,
    price_yearly_cents: 5000,
    features: JSON.stringify([
      "7-day free trial — no charge until it ends",
      "Free for 3 months with any other purchase",
      "Unlimited movies, shows & live TV",
      "Watch on TV, phone, tablet & browser",
      "Cancel anytime",
    ]),
    highlighted: 0,
    sort_order: 97,
  },
  /*
   * Sage sessions. Sage is not a monthly seat: what a buyer needs is a gateway
   * key for the length of one class or one exam, so its plans are priced per
   * SESSION (fifteen minutes by default, SAGE_SESSION_MINUTES) and are sold as a
   * one-time payment from /sage, never as a subscription — /api/checkout refuses
   * them. `highlighted: 2` keeps them off the storefront grid, which sells
   * Monarch's memberships; a service's own page reads its own plans.
   *
   * The tiers differ in what the key is allowed to spend on models: the session
   * length is the same for all three, and Sage caps spend at 40% of the session
   * price on the gateway.
   */
  {
    name: "Sage Trial Session",
    slug: "sage-session-trial",
    service: "sage",
    description:
      "Fifteen minutes of Sage for one exercise — one key, as many turns as you need inside the window.",
    price_monthly_cents: 0,
    price_yearly_cents: 0,
    billing_unit: "session",
    price_per_unit_cents: 300,
    features: JSON.stringify([
      "15 minutes of gateway access",
      "One key, reusable inside the window",
      "One exercise or short quiz",
      "Key revoked automatically at the end",
    ]),
    highlighted: 2,
    sort_order: 90,
  },
  {
    name: "Sage Standard Session",
    slug: "sage-session-standard",
    service: "sage",
    description:
      "Fifteen minutes for a full quiz or a short essay: the same window, a wider model budget behind it.",
    price_monthly_cents: 0,
    price_yearly_cents: 0,
    billing_unit: "session",
    price_per_unit_cents: 900,
    features: JSON.stringify([
      "15 minutes of gateway access",
      "One key, reusable inside the window",
      "A full quiz or short essay",
      "Higher model budget per session",
      "Key revoked automatically at the end",
    ]),
    highlighted: 2,
    sort_order: 91,
  },
  {
    name: "Sage Intensive Session",
    slug: "sage-session-intensive",
    service: "sage",
    description:
      "Fifteen minutes for an exam or a long paper, with the largest model budget a session can carry.",
    price_monthly_cents: 0,
    price_yearly_cents: 0,
    billing_unit: "session",
    price_per_unit_cents: 1900,
    features: JSON.stringify([
      "15 minutes of gateway access",
      "One key, reusable inside the window",
      "An exam or a long paper",
      "Largest model budget per session",
      "Key revoked automatically at the end",
    ]),
    highlighted: 2,
    sort_order: 92,
  },
];

/**
 * The services the master dashboard prices. Every service in the Innotel stack
 * that sells anything gets a row — the dashboard lists ALL of them (even ones
 * with no plan yet), and each service's subscribe page reads its price back via
 * /api/plans?service=<slug>. A service with no plan simply renders "not sold
 * here yet" on its page instead of a price.
 */
export const SERVICES: { slug: string; name: string; subscribe_url: string }[] = [
  { slug: "magnate", name: "Magnate (platform membership)", subscribe_url: "https://subscribe.innotel.us" },
  { slug: "monarch", name: "Monarch — streaming", subscribe_url: "https://subscribe.innotel.us/monarch.html" },
  { slug: "jellyfin", name: "Jellyfin — private streaming server", subscribe_url: "https://subscribe.innotel.us/jellyfin.html" },
  { slug: "zeus", name: "Zeus — voice & PBX", subscribe_url: "https://subscribe.innotel.us/zeus.html" },
  { slug: "capstone", name: "Capstone — voice AI", subscribe_url: "https://subscribe.innotel.us/capstone.html" },
  { slug: "oasis", name: "Oasis — mail & collaboration", subscribe_url: "https://subscribe.innotel.us/oasis.html" },
  { slug: "onyx", name: "Onyx — object storage", subscribe_url: "https://subscribe.innotel.us/onyx.html" },
  { slug: "signara", name: "Signara — trust & signing", subscribe_url: "https://subscribe.innotel.us/signara.html" },
  { slug: "atlas", name: "Atlas — DevOps platform", subscribe_url: "https://subscribe.innotel.us/atlas.html" },
  { slug: "atheniq", name: "AthenIQ — learning", subscribe_url: "https://subscribe.innotel.us/atheniq.html" },
  { slug: "olympus", name: "Olympus — AI studio", subscribe_url: "https://subscribe.innotel.us/olympus.html" },
  { slug: "plutus", name: "PLUTUS — AI shopping channel", subscribe_url: "https://subscribe.innotel.us/plutus.html" },
  { slug: "distro", name: "Distro — builder platform", subscribe_url: "https://subscribe.innotel.us/distro.html" },
  { slug: "genesis", name: "Genesis — business ops", subscribe_url: "https://subscribe.innotel.us/genesis.html" },
  { slug: "ontrak", name: "OnTrak — training ops", subscribe_url: "https://subscribe.innotel.us/ontrak.html" },
  { slug: "verifier", name: "Verifier — platform ops & conformity", subscribe_url: "https://subscribe.innotel.us/verifier.html" },
  { slug: "genie", name: "Genie — preview subdomains", subscribe_url: "https://subscribe.innotel.us/genie.html" },
  { slug: "sage", name: "Sage — session keys", subscribe_url: "https://magnate.innotel.us/sage" },
  { slug: "coursemate", name: "CourseMate — term keys", subscribe_url: "https://magnate.innotel.us/coursemate" },
  { slug: "rizzaura", name: "Rizz Aura — community", subscribe_url: "https://subscribe.rizzaura.net" },
  { slug: "zapit", name: "ZapIt — short links", subscribe_url: "https://subscribe.innotel.us/zapit.html" },
  { slug: "cerulean", name: "Cerulean — identity & trust", subscribe_url: "https://subscribe.innotel.us/cerulean.html" },
];

const DEFAULT_TENANT = {
  slug: "magnate",
  name: "Magnate",
  tagline: "Billing Platform",
  description:
    "Magnate is the billing platform for the whole stack — media streaming, PBX hosting, AI voice agents and every other service on one account with one invoice. Managed memberships, recurring billing and one-off purchases across the platform.",
  domains: JSON.stringify([
    "magnate.innotel.us",
    "magnate.innotel.us",
    // The canonical public billing/storefront domain for the whole Innotel
    // stack (Stripe webhook + checkout redirects are registered here).
    "subscribe.innotel.us",
  ]),
  footer_note: "Payments processed securely by Stripe.",
  active: 1,
};

function seedPlans() {
  const count = db.prepare("SELECT COUNT(*) AS c FROM plans").get() as {
    c: number;
  };
  if (count.c > 0) return;
  // INSERT OR IGNORE keeps seeding idempotent even when multiple processes
  // (e.g. build workers) initialize the database at the same time.
  const insert = db.prepare(`
    INSERT OR IGNORE INTO plans (name, slug, description, price_monthly_cents, price_yearly_cents, features, highlighted, sort_order, service, billing_unit, price_per_unit_cents,
       agents_included, agent_addon_cents, time_conditions)
    VALUES (@name, @slug, @description, @price_monthly_cents, @price_yearly_cents, @features, @highlighted, @sort_order, @service, @billing_unit, @price_per_unit_cents,
       @agents_included, @agent_addon_cents, @time_conditions)
  `);
  const tx = db.transaction(() => {
    for (const plan of DEFAULT_PLANS) {
      insert.run({
        billing_unit: "",
        price_per_unit_cents: 0,
        agents_included: 0,
        agent_addon_cents: 0,
        time_conditions: 0,
        ...plan,
      });
    }
  });
  try {
    tx();
  } catch {
    // Another process seeded the plans first — nothing to do.
  }
}

/**
 * Align existing plan rows with the DEFAULT_PLANS spec's service ownership
 * (e.g. `agents` → "zeus"). Only touches rows whose service is still the
 * column default — a service the admin set in the dashboard is never
 * overridden. Idempotent, so it runs on every boot.
 */
function backfillPlanServices() {
  const update = db.prepare(
    "UPDATE plans SET service = @service WHERE slug = @slug AND service = 'generic'",
  );
  const tx = db.transaction(() => {
    for (const plan of DEFAULT_PLANS) {
      if (plan.service && plan.service !== "generic") {
        update.run({ slug: plan.slug, service: plan.service });
      }
    }
  });
  try {
    tx();
  } catch {
    // Another worker migrated first — nothing to do.
  }
}

function seedMissingDefaultPlans() {
  // seedPlans() only runs against an EMPTY table, so a plan added to
  // DEFAULT_PLANS after the database was first created never reached it — the
  // catalog and the database drifted, and the only symptom was a subscribe
  // page whose "Continue to payment" answered "This plan isn't set up for
  // billing yet." This inserts by slug whatever is missing, and never touches
  // a row that exists: prices and copy edited in the master dashboard stay
  // authoritative. Idempotent, so it runs on every boot.
  const insert = db.prepare(`
    INSERT OR IGNORE INTO plans (name, slug, description, price_monthly_cents, price_yearly_cents, features, highlighted, sort_order, service, billing_unit, price_per_unit_cents,
       agents_included, agent_addon_cents, time_conditions)
    VALUES (@name, @slug, @description, @price_monthly_cents, @price_yearly_cents, @features, @highlighted, @sort_order, @service, @billing_unit, @price_per_unit_cents,
       @agents_included, @agent_addon_cents, @time_conditions)
  `);
  const tx = db.transaction(() => {
    for (const plan of DEFAULT_PLANS) {
      insert.run({
        billing_unit: "",
        price_per_unit_cents: 0,
        agents_included: 0,
        agent_addon_cents: 0,
        time_conditions: 0,
        ...plan,
      });
    }
  });
  try {
    tx();
  } catch {
    // Another worker migrated first — nothing to do.
  }
}

function seedTenant() {
  const row = db
    .prepare("SELECT COUNT(*) AS c FROM tenants WHERE slug = ?")
    .get(DEFAULT_TENANT.slug) as { c: number };
  if (row.c > 0) return;
  db.prepare(
    `INSERT OR IGNORE INTO tenants (slug, name, tagline, description, domains, footer_note, active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    DEFAULT_TENANT.slug,
    DEFAULT_TENANT.name,
    DEFAULT_TENANT.tagline,
    DEFAULT_TENANT.description,
    DEFAULT_TENANT.domains,
    DEFAULT_TENANT.footer_note,
    DEFAULT_TENANT.active,
  );
}

/* ---------- referral code backfill for pre-existing users ---------- */

// Unambiguous alphabet (no 0/O, 1/I/L) — safe to hand out in chat/print.
const REFERRAL_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateReferralCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += REFERRAL_ALPHABET[bytes[i] % REFERRAL_ALPHABET.length];
  }
  return out;
}

function backfillReferralCodes() {
  const missing = db
    .prepare("SELECT id FROM users WHERE referral_code IS NULL")
    .all() as Array<{ id: number }>;
  const setCode = db.prepare(
    "UPDATE users SET referral_code = ? WHERE id = ?",
  );
  const tx = db.transaction((rows: Array<{ id: number }>) => {
    for (const row of rows) {
      for (let attempt = 0; attempt < 10; attempt++) {
        const code = generateReferralCode();
        const taken = db
          .prepare("SELECT id FROM users WHERE referral_code = ?")
          .get(code);
        if (!taken) {
          setCode.run(code, row.id);
          break;
        }
      }
    }
  });
  try {
    tx(missing);
  } catch {
    // Another process is backfilling concurrently — safe to skip.
  }
}

/**
 * The Authentik group a plan's subscribers land in. Optional per plan: null
 * means "use the platform default" (PAID_GROUPS's first entry, default
 * `paid_users`). The Stripe webhook grants it on checkout and revokes it on
 * cancellation, so revenue drives access through the `groups` claim.
 */
function addPlanAuthentikGroup() {
  const columns = db.prepare("PRAGMA table_info(plans)").all() as Array<{ name: string }>;
  if (columns.some((c) => c.name === "authentik_group")) return;
  try {
    db.prepare("ALTER TABLE plans ADD COLUMN authentik_group TEXT").run();
  } catch {
    // Another worker migrated first — nothing to do.
  }
}

/**
 * Voice agents on plans.
 *
 * `agents_included` is the agent a plan carries (a phone line's agent);
 * `agent_addon_cents` is what each ADDITIONAL agent costs per month, because
 * more agents answer more calls at once; `time_conditions` is 1 when the
 * plan's agents may run under time conditions (the hours an agent answers and
 * the hours it hands off), in voice and in automation alike. 0 means the plan
 * sells no agents.
 */
function addPlanAgentColumns() {
  const columns = db.prepare("PRAGMA table_info(plans)").all() as Array<{ name: string }>;
  const add: Array<[string, string]> = [
    ["agents_included", "INTEGER NOT NULL DEFAULT 0"],
    ["agent_addon_cents", "INTEGER NOT NULL DEFAULT 0"],
    ["time_conditions", "INTEGER NOT NULL DEFAULT 0"],
  ];
  for (const [name, ddl] of add) {
    if (columns.some((c) => c.name === name)) continue;
    try {
      db.prepare(`ALTER TABLE plans ADD COLUMN ${name} ${ddl}`).run();
    } catch {
      // Another build worker migrated first — nothing to do.
    }
  }
}

/**
 * Give the two plans that carry agents their agent terms once. Only a row
 * that has never been configured (all three columns at 0) is touched, so a
 * number the dashboard set is never overwritten.
 */
function backfillPlanAgentTerms() {
  const update = db.prepare(
    `UPDATE plans SET agents_included = 1, agent_addon_cents = 4900, time_conditions = 1
     WHERE slug = ? AND agents_included = 0 AND agent_addon_cents = 0 AND time_conditions = 0`,
  );
  try {
    update.run("phone");
    update.run("agents");
  } catch {
    // A concurrent worker won the race — the values are the same.
  }
}

seedPlans();
seedMissingDefaultPlans();
seedTenant();
backfillPlanServices();
addPlanAuthentikGroup();
addPlanAgentColumns();
backfillPlanAgentTerms();
backfillReferralCodes();
/**
 * #200 acceptance: real Stripe TEST objects + locally signed HTTP webhooks.
 * Run inside rebuilt slseo-test-api only; no live charges or customer messages.
 * This covers API recovery, not Stripe-hosted delivery (see QA-242).
 * docker cp scripts/verify-billing-recovery.cjs slseo-test-api:/tmp/billing-recovery.cjs
 * docker exec slseo-test-api node /tmp/billing-recovery.cjs setup
 * docker exec slseo-test-api node /tmp/billing-recovery.cjs run
 * docker exec slseo-test-api node /tmp/billing-recovery.cjs cleanup
 * Optional checkout between setup/run pauses before payment for browser inspection.
 * setup/run leave a private temporary fixture for normal browser login; cleanup
 * deletes only IDs recorded by this script. A failed operation also cleans up.
 */
const assert = require('assert/strict');
const fs = require('fs');
const { randomUUID } = require('crypto');
const { db } = require('/app/dist/db/connection');
const { stripe, getOrCreateStripeCustomer } = require('/app/dist/services/stripe.service');
const { config } = require('/app/dist/config');
const { catalog } = require('/app/dist/config/plans');
const FILE = '/tmp/sls200-recovery-fixture.json';
const API = 'http://localhost:3000/api';
let state = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
function save() { fs.writeFileSync(FILE, JSON.stringify(state), { mode: 0o600 }); }
function pass(label) { console.log('PASS ' + label); }
function guard() {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(new URL(config.db.url).pathname, '/superlocalseo_test');
  assert(config.stripe.secretKey.startsWith('sk_test_'));
  assert(config.stripe.webhookSecret);
  assert.equal(process.env.DISABLE_WORKERS, 'true');
  assert.equal(process.env.RESEND_API_KEY, 're_test_placeholder');
}
async function request(path, body, expected = 200) {
  const res = await fetch(API + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(state?.token ? { Authorization: 'Bearer ' + state.token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await res.json(); assert.equal(res.status, expected, `${path}: ${res.status} ${JSON.stringify(result)}`); return result.data;
}
async function client() { return db('clients').where({ user_id: state.userId }).first(); }
async function latest() { return stripe.subscriptions.retrieve(state.subscriptionId, { expand: ['latest_invoice.payment_intent'] }); }
async function deliver(type, object, suffix) {
  const id = 'evt_recovery_' + state.runId + '_' + suffix;
  const payload = JSON.stringify({ id, object: 'event', livemode: false, type, data: { object } });
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: config.stripe.webhookSecret });
  const res = await fetch(API + '/billing/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': signature }, body: payload });
  assert.equal(res.status, 200, await res.text());
  assert.equal((await db('stripe_webhook_events').where({ id })).length, 1);
}
async function setup() {
  assert(!state, 'Clean up the prior fixture first');
  const runId = randomUUID();
  state = { runId, email: `billing-recovery-${runId}@example.invalid`, password: randomUUID() + '!aA1' }; save();
  await request('/auth/register', { email: state.email, password: state.password, businessName: 'Billing recovery QA' }, 201);
  const user = await db('users').where({ email: state.email }).first(); assert(user); state.userId = user.id; state.customerId = user.stripe_customer_id; save();
  await db('users').where({ id: user.id }).update({ email_verified: true });
  state.token = (await request('/auth/login', { email: state.email, password: state.password })).accessToken; save();
  state.customerId = await getOrCreateStripeCustomer(state.userId, state.email); save();
  // A missing pointer in our own fixture reproduces the historical error without
  // changing any real customer's billing or granting real access.
  await db('clients').where({ user_id: state.userId }).update({ onboarding_step: 5, stripe_subscription_id: 'sub_missing_' + runId.replaceAll('-', ''), subscription_status: 'active', subscription_current_period_end: new Date('2026-09-01') });
  const status = await request('/billing/status');
  assert.equal(status.billingIssue, 'SUBSCRIPTION_MISSING'); assert.equal(status.currentPrice, null); assert.equal(status.currentPeriodEnd, null);
  assert.equal(status.pricingVersion, catalog.version); assert.equal((await client()).subscription_status, 'active');
  pass('confirmed Stripe 404 returns usable billing with an explicit warning; GET makes no billing changes');
}
async function checkout() {
  assert(state?.userId && !state.subscriptionId, 'Run setup first; do not replay a completed checkout');
  const selection = { plan: 'starter', interval: 'month', extraLocations: 0 };
  const preview = await request('/billing/subscription-preview', selection);
  const user = await db('users').where({ id: state.userId }).first(); state.customerId = user.stripe_customer_id; save();
  assert.equal(preview.amountDue, catalog.plans.starter.monthly);
  state.previewToken = preview.previewToken; save();
  const intent = await request('/billing/subscription-intent', { ...selection, previewToken: preview.previewToken });
  state.subscriptionId = intent.subscriptionId; save();
  let sub = await latest(); assert.equal(sub.livemode, false); assert.equal(intent.paymentRequired, true);
  const all = await stripe.subscriptions.list({ customer: state.customerId, status: 'all', limit: 100 });
  assert.equal(all.data.filter(s => !['canceled', 'incomplete_expired'].includes(s.status)).length, 1);
  pass('explicit checkout recovers missing pointer, checks the existing customer and creates one TEST subscription');
  const pending = await request('/billing/status');
  assert.equal(pending.status, 'incomplete'); assert.equal(pending.currentPeriodEnd, null); assert.equal(pending.billingIssue, null);
  await request('/reviews', undefined, 402);
  pass('unpaid replacement has incomplete status, no stale renewal date and no paid access before any payment');
}
async function run() {
  assert(state?.userId, 'Run setup first');
  if (!state.subscriptionId) await checkout();
  let sub = await latest(); assert.equal(sub.status, 'incomplete');
  const selection = { plan: 'starter', interval: 'month', extraLocations: 0 };
  const preview = { previewToken: state.previewToken };
  const pi = sub.latest_invoice.payment_intent.id;
  await assert.rejects(stripe.paymentIntents.confirm(pi, { payment_method: 'pm_card_chargeDeclined' }), e => e.code === 'card_declined');
  sub = await latest(); state.invoiceId = sub.latest_invoice.id; save();
  await deliver('invoice.payment_failed', sub.latest_invoice, 'failed');
  await deliver('invoice.payment_failed', sub.latest_invoice, 'failed');
  assert.equal((await client()).subscription_status, 'past_due'); assert((await client()).payment_failed_at);
  assert.equal((await db('billing_effects').where({ id: 'payment-failed:' + state.invoiceId })).length, 1);
  pass('real TEST decline records past_due and queues one notification despite duplicate HTTP delivery');
  await db('clients').where({ user_id: state.userId }).update({ payment_failed_at: new Date(Date.now() - 4 * 86400000) });
  await request('/reviews', undefined, 402); await request('/billing/status');
  pass('overdue access is blocked after grace; billing remains accessible');
  await stripe.paymentIntents.confirm(pi, { payment_method: 'pm_card_visa' });
  sub = await latest(); assert.equal(sub.status, 'active'); assert.equal(sub.latest_invoice.paid, true);
  await deliver('invoice.payment_succeeded', sub.latest_invoice, 'paid');
  const recovered = await client(); assert.equal(recovered.subscription_status, 'active'); assert.equal(recovered.payment_failed_at, null); assert.equal(recovered.plan_key, 'starter'); assert(recovered.subscription_current_period_end instanceof Date);
  await request('/reviews');
  await deliver('invoice.payment_failed', sub.latest_invoice, 'late-failure');
  assert.equal((await client()).subscription_status, 'active');
  await request('/billing/subscription-intent', { ...selection, previewToken: preview.previewToken }, 409);
  pass('successful retry restores paid access, clears failure and ignores delayed failure; duplicate checkout blocked');
  console.log(JSON.stringify({ scope: 'Real Stripe TEST payments; locally signed HTTP webhooks; isolated database', productionWrites: 0, customerMessages: 0 }));
}
async function cleanup() {
  if (!state) return;
  // Record/resolve a partially completed registration before deleting only ours.
  const user = await db('users').where({ email: state.email }).first();
  if (user) { state.userId = user.id; state.customerId ||= user.stripe_customer_id; }
  if (state.customerId) {
    const customer = await stripe.customers.retrieve(state.customerId);
    if (!customer.deleted) { assert.equal(customer.livemode, false); await stripe.customers.del(state.customerId); }
  }
  if (state.invoiceId) await db('billing_effects').where({ id: 'payment-failed:' + state.invoiceId }).delete();
  await db('stripe_webhook_events').where('id', 'like', 'evt_recovery_' + state.runId + '_%').delete();
  if (state.userId) await db('users').where({ id: state.userId, email: state.email }).delete();
  fs.unlinkSync(FILE); state = null; pass('fixture customer/subscription, account, receipts and queued notification removed');
}
(async () => {
  guard();
  const action = process.argv[2]; assert(['setup', 'checkout', 'run', 'cleanup'].includes(action), 'Choose setup, checkout, run or cleanup');
  try { await ({ setup, checkout, run, cleanup })[action](); }
  catch (e) { await cleanup(); throw e; }
})().catch(e => { console.error('FAIL', e.message); process.exitCode = 1; }).finally(() => db.destroy());

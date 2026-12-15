import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('users', t => { t.timestamp('onboarding_unsubscribed_at', { useTz: true }); });
  await knex.schema.alterTable('campaign_setup_requests', t => { t.string('customer_action', 40); });
  await knex.schema.createTable('google_onboarding_checks', t => {
    t.uuid('location_id').primary().references('id').inTable('locations').onDelete('CASCADE');
    t.uuid('client_id').notNullable().references('id').inTable('clients').onDelete('CASCADE');
    t.string('phase', 40).notNullable(); t.string('status', 30).notNullable();
    t.string('reason_code', 80).notNullable(); t.text('reason').notNullable();
    t.string('binding', 64).notNullable(); t.jsonb('evidence').notNullable();
    t.timestamp('state_since', { useTz: true }).notNullable();
    t.timestamp('checked_at', { useTz: true }).notNullable();
  });
  await knex.schema.createTable('onboarding_stalls', t => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('client_id').notNullable().references('id').inTable('clients').onDelete('CASCADE');
    t.uuid('location_id').notNullable().references('id').inTable('locations').onDelete('CASCADE');
    t.string('step', 60).notNullable(); t.string('state', 100).notNullable();
    t.string('audience', 20).notNullable();
    t.timestamp('started_at', { useTz: true }).notNullable();
    t.timestamp('resolved_at', { useTz: true });
    t.index(['location_id', 'resolved_at']);
  });
  await knex.raw('CREATE UNIQUE INDEX onboarding_stalls_active ON onboarding_stalls (location_id, step) WHERE resolved_at IS NULL');
  await knex.schema.createTable('onboarding_deliveries', t => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('stall_id').notNullable().references('id').inTable('onboarding_stalls').onDelete('CASCADE');
    t.integer('ordinal').notNullable(); t.string('status', 30).notNullable();
    t.jsonb('payload').notNullable(); t.string('provider_id', 255);
    t.timestamp('first_attempt_at', { useTz: true }).notNullable();
    t.timestamp('last_attempt_at', { useTz: true }).notNullable();
    t.timestamp('sent_at', { useTz: true });
    t.unique(['stall_id', 'ordinal']);
  });
}
// Delivery receipts and agent evidence must survive an application rollback.
export async function down(): Promise<void> {}

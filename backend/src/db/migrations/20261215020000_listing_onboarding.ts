import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('citation_snapshots', t => { t.string('details_hash', 64); });
  await knex.schema.createTable('citation_listing_confirmations', t => {
    t.uuid('location_id').primary().references('id').inTable('locations').onDelete('CASCADE');
    t.uuid('client_id').notNullable().references('id').inTable('clients').onDelete('CASCADE');
    t.uuid('confirmed_by').notNullable(); // Immutable actor identity; do not block account deletion.
    t.timestamp('confirmed_at').notNullable();
    t.jsonb('details_snapshot').notNullable();
    t.string('details_hash', 64).notNullable();
  });
  await knex.schema.createTable('citation_listing_automation', t => {
    t.uuid('location_id').primary().references('id').inTable('locations').onDelete('CASCADE');
    t.uuid('client_id').notNullable().references('id').inTable('clients').onDelete('CASCADE');
    t.string('status').notNullable().defaultTo('waiting_payment');
    t.string('reason_code');
    t.string('campaign_id');
    t.string('campaign_details_hash', 64);
    t.string('paid_invoice_id');
    t.timestamp('paid_verified_at');
    t.timestamp('state_since').notNullable().defaultTo(knex.fn.now());
    t.jsonb('evidence').notNullable().defaultTo('{}');
    t.timestamps(true, true);
  });
  await knex.schema.createTable('citation_listing_events', t => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('location_id').notNullable().references('id').inTable('locations').onDelete('CASCADE');
    t.uuid('client_id').notNullable().references('id').inTable('clients').onDelete('CASCADE');
    t.string('actor').notNullable();
    t.string('event').notNullable();
    t.jsonb('evidence').notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });
}

// Keep confirmation and decision evidence available during rollback/recovery.
export async function down(): Promise<void> {}

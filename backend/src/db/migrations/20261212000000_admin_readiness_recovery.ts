import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('admin_readiness_recovery_events', t => {
    t.uuid('id').primary(); // Operator request ID also makes retries idempotent.
    // Keep a minimal operational record even after account deletion.
    t.uuid('client_id').notNullable();
    t.uuid('location_id').notNullable();
    t.uuid('actor_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('action', 40).notNullable();
    t.string('snapshot', 64).notNullable();
    t.jsonb('route').notNullable();
    t.text('note').notNullable();
    t.string('status', 30).notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['location_id', 'created_at']);
  });
}

// Preserve operator recovery history when rolling application code back.
export async function down(): Promise<void> {}

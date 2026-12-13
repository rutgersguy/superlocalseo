import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // A rolled-back application retains this evidence; reapplying is safe.
  if (await knex.schema.hasColumn('reviews', 'source_status')) return;
  // No default/backfill: pre-existing rows have no provider presence evidence.
  await knex.schema.alterTable('reviews', t => {
    t.string('source_status', 10).nullable();
    t.timestamp('source_presence_observed_at', { useTz: true }).nullable();
    t.timestamp('source_removed_at', { useTz: true }).nullable();
    t.timestamp('source_last_seen_at', { useTz: true }).nullable();
    t.timestamp('source_restored_at', { useTz: true }).nullable();
  });
  await knex.raw("ALTER TABLE reviews ADD CONSTRAINT reviews_source_status_check CHECK (source_status IN ('live', 'removed'))");
}

export async function down(_knex: Knex): Promise<void> {
  // Preserve provider removal/restoration evidence when rolling back application code.
  // Older application versions ignore these nullable columns; do not destroy them.
}

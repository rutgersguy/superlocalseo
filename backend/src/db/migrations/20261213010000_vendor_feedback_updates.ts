import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // down deliberately preserves this evidence; allow application rollback/reapply.
  if (await knex.schema.hasColumn('private_feedback', 'vendor_updated_at')) return;
  await knex.schema.alterTable('private_feedback', t => {
    t.timestamp('vendor_updated_at', { useTz: true, precision: 6 }).nullable();
    t.string('vendor_organization_id', 30).nullable();
    t.string('vendor_location_id', 30).nullable();
    t.boolean('vendor_replied').nullable();
    t.text('vendor_reply_message').nullable();
    t.timestamp('vendor_reply_published_at', { useTz: true, precision: 6 }).nullable();
    t.string('vendor_source', 100).nullable();
    t.string('vendor_source_name', 255).nullable();
  });
}

// Keep source ordering/provenance and replies if application code is rolled back.
export async function down(): Promise<void> {}

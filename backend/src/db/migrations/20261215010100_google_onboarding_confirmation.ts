import type { Knex } from 'knex';
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('google_onboarding_checks', t => { t.jsonb('human_verification'); });
}
export async function down(): Promise<void> {}

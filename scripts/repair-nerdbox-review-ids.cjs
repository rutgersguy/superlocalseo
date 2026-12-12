// One inspected incident only. Default: read-only preview. --apply requires a fresh
// private backup path as its next argument. Run inside the deployed API container.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const clientId = '5abd4ff5-9104-4626-9aaf-bbff9de7ff9e';
const locationId = '8e2c9e72-7a72-4963-abe8-61f606b9e81a';
const oldTime = '2026-12-12T06:00:48.709Z', duplicateTime = '2026-12-12T10:21:45.135Z';
const repairAction = 'review.nerdbox_reconnect_repair';
const pairs = [
  ['9', '257', 'dfaf0a3d-c78d-4487-9a95-c27c6dc8fb76', '0cc409ca-c122-4a76-bef9-3e48d174250c'],
  ['10', '258', 'c9a4b983-beca-4040-bddd-9fe0f63332bb', 'd0752f86-52b0-46a3-a14f-b7c99f4d736e'],
  ['11', '259', '75984bbb-ebd3-41ba-82b6-54640dac39cc', '37317f58-333c-43ef-8e45-7b8f3f1bef45'],
  ['12', '260', '838656cc-85d8-445b-a16e-b04acda380fd', 'a1e53016-d5ea-4b97-b934-6a20833e8fd8'],
  ['13', '261', 'dd832ac8-6d16-4bc6-9695-e292e8a1289d', '757a126f-54e4-4827-8e61-fb1eb5fd2260'],
  ['14', '262', '75c93df2-f22b-45cb-86d5-e0a1bea15f46', 'bed23401-43eb-40f6-a814-032ac858ea4f'],
  ['15', '263', '3d107ce2-66d6-453c-b175-a7ff5e6cae59', '3aae93b9-a755-4042-8fb1-668077d95c80'],
  ['16', '264', 'd3539172-b58a-42a8-9195-dc4e8c958367', '00c9333e-a716-466f-8865-af23f53cca30'],
];
const content = r => JSON.stringify([r.platform, r.author_name, r.rating, r.body, new Date(r.review_date).toISOString()]);
const same = (a, b, reason) => {
  try { assert.deepEqual(a, b); } catch { throw new Error(reason); }
};

function validatePlan({ rows, snapshot, foreignKeys, responses, audits, route }) {
  same([route.clientId, route.localLocationId, route.organizationId, route.providerLocationId], [clientId, locationId, '26', '33'], 'Provider route changed');
  same(foreignKeys, [{ table_name: 'review_responses', definition: 'FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE' }], 'Review FK dependencies changed; inspect before repair');
  same(rows.length, 16, 'Expected exactly the sixteen inspected client reviews');
  same(responses.length, 0, 'Review publication or draft history exists');
  same(snapshot.length, 8, 'Provider snapshot must contain exactly eight reviews');
  same(snapshot.map(r => r.id).sort(), pairs.map(p => p[1]).sort(), 'Provider IDs changed');
  const duplicateIds = new Set(pairs.map(p => p[3]));
  same(audits.filter(a => duplicateIds.has(a.resource_id)).length, 0, 'A duplicate has audit history');
  const result = [];
  const seenContent = new Set();
  for (const [oldId, newId, originalUuid, duplicateUuid] of pairs) {
    const original = rows.find(r => r.id === originalUuid), duplicate = rows.find(r => r.id === duplicateUuid);
    assert(original && duplicate, 'An inspected local review UUID is missing');
    same([original.external_review_id, duplicate.external_review_id], [oldId, newId], 'Inspected provider identity changed');
    same([new Date(original.ingested_at).toISOString(), new Date(duplicate.ingested_at).toISOString()], [oldTime, duplicateTime], 'Ingestion timestamps changed');
    for (const row of [original, duplicate]) {
      same([row.client_id, row.location_id, row.emr_provider_location_id, row.source, row.platform], [clientId, locationId, '33', 'emr', 'Google'], 'Review provenance changed');
      same([row.status, row.sentiment, row.platform_url], ['new', null, null], 'Local manual state changed');
      assert(typeof row.author_name === 'string' && row.author_name && typeof row.body === 'string' && row.review_date, 'Incomplete review identity');
    }
    // Include all other current columns: even an unknown new field must agree.
    const ignored = new Set(['id', 'external_review_id', 'ingested_at']);
    const comparable = row => Object.fromEntries(Object.entries(row).filter(([key]) => !ignored.has(key)));
    same(comparable(original), comparable(duplicate), `Pair ${oldId}/${newId} has differing saved data`);
    const current = snapshot.find(r => r.id === newId);
    same(content(original), content({ platform: current.platform, author_name: current.author, rating: current.rating, body: current.body, review_date: current.date }), `Pair ${oldId}/${newId} differs from the provider`);
    same(original.replied, ['9', '15'].includes(oldId), 'Saved reply state changed');
    same(current.replied, original.replied, 'Provider reply state changed');
    assert(!seenContent.has(content(original)), 'Ambiguous exact-content match');
    seenContent.add(content(original));
    result.push({ original, duplicate, newId });
  }
  return result;
}

async function applyPlan(trx, plan, route, backupSha256) {
  // Lock/read/validate and private backup happen before entering this function.
  assert(/^[a-f0-9]{64}$/.test(backupSha256), 'Private backup SHA256 is required');
  for (const { original, duplicate, newId } of plan) {
    same(await trx('reviews').where({ id: duplicate.id, client_id: clientId, external_review_id: newId }).delete(), 1, 'Duplicate changed during repair');
    same(await trx('reviews').where({ id: original.id, client_id: clientId, external_review_id: original.external_review_id }).update({ external_review_id: newId }), 1, 'Original changed during repair');
    await trx('audit_logs').insert({ action: repairAction, resource_type: 'review', resource_id: original.id,
      metadata: JSON.stringify({ clientId, route, originalUuid: original.id, removedDuplicateUuid: duplicate.id,
        oldExternalId: original.external_review_id, newExternalId: newId, backupSha256 }),
    });
  }
  const after = await trx('reviews').where({ client_id: clientId });
  same(after.length, 8, 'Post-repair count mismatch');
  same(after.map(r => r.id).sort(), pairs.map(p => p[2]).sort(), 'Original UUIDs were not retained');
  same(after.map(r => r.external_review_id).sort(), pairs.map(p => p[1]).sort(), 'Replacement provider IDs mismatch');
  same(after.filter(r => r.replied).length, 2, 'Reply count changed');
}

async function main() {
  const args = process.argv.slice(2), apply = args[0] === '--apply', backupPath = args[1];
  assert(args.length === 0 || (apply && args.length === 2 && path.isAbsolute(backupPath)), 'Usage: node repair.cjs [--apply /absolute/private-backup.json]');
  const { db } = require('/app/dist/db/connection');
  const { resolveProviderRoute, withProviderRoute } = require('/app/dist/services/provider_routing');
  const { fetchAllReviews } = require('/app/dist/services/embedmyreviews.service');
  const { getClientEMRKey } = require('/app/dist/services/emr_provisioning');
  try {
    const route = await resolveProviderRoute(clientId, locationId);
    assert(route, 'No current provider route');
    const key = await getClientEMRKey(clientId); assert(key, 'No provider key');
    const snapshot = await fetchAllReviews(key, route.providerLocationId, route.organizationId);
    const run = async trx => {
      const rowsQuery = trx('reviews').where({ client_id: clientId }).orderBy('id');
      const rows = await (apply ? rowsQuery.forUpdate() : rowsQuery);
      const ids = rows.map(r => r.id);
      const foreignKeys = (await trx.raw("SELECT conrelid::regclass::text AS table_name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE contype='f' AND confrelid='reviews'::regclass ORDER BY conrelid::regclass::text")).rows;
      const responses = await trx('review_responses').whereIn('review_id', ids);
      const audits = await trx('audit_logs').whereIn('resource_id', ids);
      const currentRoute = await resolveProviderRoute(clientId, locationId, trx);
      same(currentRoute, route, 'Route changed during provider fetch');
      const backup = { capturedAt: new Date().toISOString(), route, rows, snapshot, foreignKeys, responses, audits };
      const plan = validatePlan(backup);
      let backupSha256 = null;
      if (apply) {
        // Exclusive creation refuses overwrite/symlinks; fsync completes before SQL mutation.
        const backupText = JSON.stringify(backup, null, 2);
        backupSha256 = createHash('sha256').update(backupText).digest('hex');
        const fd = fs.openSync(backupPath, 'wx', 0o600);
        try { fs.writeFileSync(fd, backupText); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        await applyPlan(trx, plan, route, backupSha256);
      }
      return { mode: apply ? 'applied' : 'read-only preview', clientId, pairs: plan.map(p => ({ originalUuid: p.original.id, duplicateUuid: p.duplicate.id, oldId: p.original.external_review_id, newId: p.newId })), expectedReviews: 8, expectedReplied: 2, backupPath: apply ? backupPath : null, backupSha256 };
    };
    const result = apply ? await withProviderRoute(route, run) : await db.transaction(async trx => { await trx.raw('SET TRANSACTION READ ONLY'); return run(trx); });
    console.log(JSON.stringify(result, null, 2));
  } finally { await db.destroy(); }
}

module.exports = { validatePlan, applyPlan, clientId, locationId, pairs, oldTime, duplicateTime, repairAction };
if (!module.parent) main().catch(error => { console.error(`Repair refused: ${error.message}`); process.exitCode = 1; });

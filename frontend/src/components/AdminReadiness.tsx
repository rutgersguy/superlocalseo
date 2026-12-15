import { FormEvent, ReactNode, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';
import { apiFetch, fetcher } from '../services/api';

type RecoveryAction = 'provisioning_retry' | 'review_import_retry';
interface RecoveryOption { allowed: boolean; reason: string }
interface ReadinessRow {
  clientId: string; locationId: string; businessName: string; email: string;
  locationName: string; city: string | null; googlePlaceId: string | null; snapshot: string;
  mapping: {
    status: 'explicit' | 'legacy' | 'missing' | 'needs_attention';
    organizationId: string | number | null; providerLocationId: string | number | null;
    revision: number | null; verifiedAt: string | null; identityCurrent: boolean; reason: string;
  };
  provisioning: { status: string; credentialStatus: string };
  google: { currentStatus: 'unknown' | 'source_conflict'; historicalSelection: string; historicalSelectedAt: string | null; reason: string };
  onboardingCheck?: null | { status: string; reason: string; reasonCode: string; checkedAt: string;
    confirmationSnapshot: string | null; humanVerification: null | { actorId: string; confirmedAt: string };
    evidence: { actor: string; localImportStatus: string; googleIdentity: string } };
  reviewSync: { status: string; firstSuccessAt: string | null; firstSuccessStatus: string; lastSuccessAt: string | null; sourceCount: number | null; storedCount: number | null };
  campaign: {
    status: string; requestId: string | null; verifiedAt: string | null; campaignName: string | null;
    templateVersion: string | null; requiredTemplateVersion: string; destinationVerified: boolean;
  };
  report: null | { scope: 'customer'; id: string; status: string; emailStatus: string; generatedAt: string | null; periodMonth: number; periodYear: number };
  unresolvedTasks: string[];
  actions: Record<RecoveryAction, RecoveryOption>;
  lastRecovery: null | { action: RecoveryAction; status: string; createdAt: string };
}
interface ReadinessData { observedAt: string; page: number; pageSize: number; total: number; hasMore: boolean; locations: ReadinessRow[] }
interface RecoveryResponse {
  success: boolean;
  data?: { eventId: string; action: RecoveryAction; status: string; queued: boolean };
  error?: string | { message?: string; code?: string };
}
interface RecoveryRequest { clientId: string; action: RecoveryAction; snapshot: string; requestId: string; note: string }
interface RecoveryIntent { request: RecoveryRequest; phase: 'pending' | 'uncertain' }

const actionLabels: Record<RecoveryAction, string> = {
  provisioning_retry: 'Restore provider integration',
  review_import_retry: 'Retry review import',
};
const mappingLabels: Record<ReadinessRow['mapping']['status'], string> = {
  explicit: 'Location mapping recorded', legacy: 'Historical account route',
  missing: 'Mapping missing', needs_attention: 'Mapping needs attention',
};
const emailLabels: Record<string, string> = {
  accepted: 'Accepted by email provider', sent: 'Historical send recorded; delivery unknown',
  pending: 'Acceptance pending', sending: 'Acceptance pending', rejected: 'Rejected by email provider',
  failed: 'Acceptance not confirmed', uncertain: 'Outcome unknown', legacy_unknown: 'Historical outcome unknown',
  not_started: 'Not sent yet', not_recorded: 'Not recorded',
};
const stamp = (value: string | null) => value ? new Date(value).toLocaleString() : 'Not recorded';
const statusLabel = (value: string | null) => value ? value.replace(/_/g, ' ') : 'Not recorded';
const buttonClass = 'rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const linkClass = 'text-sm font-medium text-brand-700 underline';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-slate-500">{label}</dt><dd className="break-words [overflow-wrap:anywhere]">{children}</dd></div>;
}

function GoogleConfirmationForm({ row, onSaved }: { row: ReadinessRow; onSaved: () => Promise<unknown> }) {
  const [placeId, setPlaceId] = useState(''); const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false); const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  if (row.onboardingCheck?.reasonCode !== 'provider_identity_unavailable' || !row.onboardingCheck.confirmationSnapshot || !row.googlePlaceId) return null;
  async function confirm(event: FormEvent) {
    event.preventDefault(); if (busy || !checked) return; setBusy(true); setMessage('');
    try {
      const response = await apiFetch<{ success: boolean; error?: { message?: string } }>(`/admin/onboarding/google/${row.locationId}/confirm`, { method: 'POST',
        body: JSON.stringify({ snapshot: row.onboardingCheck!.confirmationSnapshot, googlePlaceId: placeId, note,
          identityConfirmed: true, ownershipConfirmed: true, upstreamImportCompleted: true }) });
      if (!response.success) throw new Error(response.error?.message ?? 'Could not record the inspection.');
      await onSaved(); setMessage('Manual Google inspection recorded.');
    } catch (error) { setMessage((error as Error).message); } finally { setBusy(false); }
  }
  return <details className="text-sm"><summary className="cursor-pointer font-medium">Record manual Google inspection</summary><form onSubmit={confirm} className="mt-3 space-y-3">
    <p>Inspect the attached business in the provider dashboard. This records your human verification of evidence the API does not supply.</p>
    <label className="block">Inspected Google Place ID<input required value={placeId} onChange={e => setPlaceId(e.target.value)} className="block w-full rounded-lg border-slate-300" /></label>
    <label className="flex items-start gap-2"><input type="checkbox" required checked={checked} onChange={e => setChecked(e.target.checked)} /><span>I matched the business name and exact Place ID, confirmed customer ownership, and checked that the upstream review import completed for this selected profile.</span></label>
    <label className="block">Inspection note<textarea required minLength={10} maxLength={2000} value={note} onChange={e => setNote(e.target.value)} className="block w-full rounded-lg border-slate-300" /></label>
    <button disabled={busy || !checked || placeId !== row.googlePlaceId} className={buttonClass}>{busy ? 'Recording…' : 'Record human verification'}</button>
    {message && <p role="status">{message}</p>}
  </form></details>;
}

function RecoveryForm({ row, onRecovered, unavailable, intent, onIntentChange }: {
  row: ReadinessRow; onRecovered: () => Promise<unknown>; unavailable: boolean;
  intent?: RecoveryIntent; onIntentChange: (intent: RecoveryIntent | null) => void;
}) {
  const [action, setAction] = useState<RecoveryAction | ''>(intent?.request.action ?? '');
  const [note, setNote] = useState(intent?.request.note ?? '');
  const [submitted, setSubmitted] = useState<RecoveryAction[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const uncertainRequest = intent?.phase === 'uncertain' ? intent.request : null;
  const busy = intent?.phase === 'pending';
  const inFlight = useRef(false);

  async function recover(event: FormEvent) {
    event.preventDefault();
    if (unavailable || busy || inFlight.current || (!uncertainRequest && (!action || submitted.includes(action) || !row.actions[action].allowed || note.trim().length < 5))) return;
    inFlight.current = true;
    setMessage(''); setError('');
    const payload: RecoveryRequest = uncertainRequest ?? { clientId: row.clientId, action: action as RecoveryAction, snapshot: row.snapshot, requestId: crypto.randomUUID(), note: note.trim() };
    onIntentChange({ request: payload, phase: 'pending' });
    try {
      const http = await apiFetch<RecoveryResponse>(`/admin/readiness/${row.locationId}/recover`, {
        method: 'POST', body: JSON.stringify(payload),
      }, true);
      const response = await http.json() as RecoveryResponse;
      if (!http.ok || !response.success || !response.data) {
        const rejected = http.status >= 400 && http.status < 500;
        onIntentChange(rejected ? null : { request: payload, phase: 'uncertain' });
        setError(rejected
          ? (typeof response.error === 'string' ? response.error : response.error?.message) || 'Recovery was not accepted. Refresh readiness and check this location before trying again.'
          : 'The recovery outcome could not be confirmed. Refresh readiness before retrying the same request.');
        return;
      }
      onIntentChange(null);
      setSubmitted(previous => [...previous, payload.action]);
      setMessage(response.data.queued
        ? 'Review import queued. Completion and current Google connection are not confirmed. Refresh readiness to check progress.'
        : 'Provider integration restored. Refresh readiness to check the remaining setup steps.');
      // The read has its own visible error state; a failed refresh does not undo an accepted recovery.
      await onRecovered().catch(() => undefined);
    } catch {
      onIntentChange({ request: payload, phase: 'uncertain' });
      setError('The recovery outcome could not be confirmed. Refresh readiness before retrying; the same request will not run twice.');
    } finally {
      inFlight.current = false;
    }
  }

  return <details className="rounded-lg border border-slate-200 p-3 text-sm">
    <summary className="cursor-pointer font-medium text-slate-900">Recovery actions</summary>
    <div className="mt-3 space-y-3">
      <p className="text-slate-600">Restore provider integration repairs this customer’s saved integration using existing provider IDs. Retry review import queues a read for this location. Record what you checked in the audit note.</p>
      {(Object.keys(actionLabels) as RecoveryAction[]).map(key => <p key={key} className="text-slate-600"><span className="font-medium text-slate-900">{actionLabels[key]}:</span> {row.actions[key].reason}{submitted.includes(key) ? ' Request already accepted in this view.' : ''}</p>)}
      <form onSubmit={event => void recover(event)} className="space-y-3">
        <fieldset disabled={busy || unavailable || !!uncertainRequest} className="space-y-3 disabled:opacity-60">
          <label className="block font-medium">Recovery action
            <select required value={intent?.request.action ?? action} onChange={event => setAction(event.target.value as RecoveryAction | '')} className="mt-1 block w-full rounded-lg border-slate-300">
              <option value="">Choose a recovery action</option>
              {(Object.keys(actionLabels) as RecoveryAction[]).map(key => <option key={key} value={key} disabled={!row.actions[key].allowed || submitted.includes(key)}>{actionLabels[key]}</option>)}
            </select>
          </label>
          <label className="block font-medium">Operator note (internal)
            <textarea required minLength={5} maxLength={2000} value={intent?.request.note ?? note} onChange={event => setNote(event.target.value)} placeholder="What did you check, and why is this retry needed?" className="mt-1 block w-full rounded-lg border-slate-300" />
          </label>
        </fieldset>
        <button type="submit" className={buttonClass} disabled={busy || unavailable || (!uncertainRequest && (!action || note.trim().length < 5 || !row.actions[action].allowed || submitted.includes(action)))}>{busy ? 'Submitting recovery…' : uncertainRequest ? 'Retry same recovery request' : 'Run recovery'}</button>
      </form>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-slate-50 p-3 text-slate-700">{message}</p>}
      {row.lastRecovery && <p className="text-xs text-slate-500">Last recovery: {actionLabels[row.lastRecovery.action]} · {statusLabel(row.lastRecovery.status)} · {stamp(row.lastRecovery.createdAt)}</p>}
    </div>
  </details>;
}

export default function AdminReadiness() {
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  // Location cards can unmount while searching or paging. Keep unresolved
  // requests here so returning to a location preserves its exact retry payload.
  const [intents, setIntents] = useState<Record<string, RecoveryIntent>>({});
  function saveIntent(locationId: string, intent: RecoveryIntent | null) {
    setIntents(previous => {
      const next = { ...previous };
      if (intent) next[locationId] = intent;
      else delete next[locationId];
      return next;
    });
  }
  const query = new URLSearchParams({ page: String(page), search });
  const { data, error, isLoading, isValidating, mutate } = useSWR<{ success: boolean; data: ReadinessData }>(
    `/admin/readiness?${query}`, fetcher, { refreshInterval: 30000 },
  );
  const result = data?.data;
  function submit(event: FormEvent) { event.preventDefault(); setPage(1); setSearch(draft.trim()); }

  return <section aria-labelledby="readiness-title" className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id="readiness-title" className="text-lg font-semibold text-slate-900">Location readiness</h2>
      <button className="text-sm underline disabled:opacity-50" disabled={isValidating} onClick={() => void mutate()}>{isValidating ? 'Refreshing…' : 'Refresh readiness'}</button>
    </div>
    <p className="text-sm text-slate-600">Saved setup and import facts for each active location. A historical Google selection or successful import does not confirm that Google is connected now. Campaign verification records an operator’s inspection; email acceptance does not confirm delivery.</p>
    {result && !error && <p className="text-xs text-slate-500">Readiness retrieved: {stamp(result.observedAt)}</p>}
    <div className="flex flex-wrap gap-4">
      <Link className={linkClass} to="/admin?tab=provider-mappings">Provider mappings</Link>
      <Link className={linkClass} to="/admin?tab=campaign-setup">Campaign setup</Link>
      <Link className={linkClass} to="/admin?tab=free-reports">Free report leads</Link>
    </div>
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <label className="min-w-0 w-full text-sm font-medium sm:w-auto sm:flex-1">Search locations
        <input value={draft} onChange={event => setDraft(event.target.value)} maxLength={100} placeholder="Business, customer email, location or ID" className="mt-1 block w-full rounded-lg border-slate-300" />
      </label>
      <button type="submit" className={buttonClass}>Search</button>
    </form>
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">Could not load readiness. Use Refresh readiness to try again.</p>}
    {error && result && <p className="text-sm text-amber-800">Showing last loaded facts. Recovery is disabled until readiness refresh succeeds.</p>}
    {isLoading && <p role="status" className="text-sm text-slate-600">Loading location readiness…</p>}
    {!error && result?.locations.length === 0 && <p className="text-sm text-slate-600">No locations match this search.</p>}
    {result?.locations.map(row => <article key={row.locationId} aria-labelledby={`readiness-${row.locationId}`} className="min-w-0 space-y-4 rounded-xl border border-slate-200 p-4 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 break-words [overflow-wrap:anywhere]">
          <h3 id={`readiness-${row.locationId}`} className="font-semibold text-slate-900">{row.businessName} — {row.locationName}</h3>
          <p className="text-sm text-slate-600">{row.email}{row.city ? ` · ${row.city}` : ''}</p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">{row.unresolvedTasks.length ? `${row.unresolvedTasks.length} next ${row.unresolvedTasks.length === 1 ? 'step' : 'steps'}` : 'No recorded blockers'}</span>
      </div>
      <div className="grid min-w-0 gap-5 md:grid-cols-2 xl:grid-cols-4">
        <section className="min-w-0 space-y-2"><h4 className="text-sm font-semibold text-slate-900">Provider setup</h4>
          <dl className="space-y-2 text-sm">
            <Fact label="Mapping">{mappingLabels[row.mapping.status]}</Fact>
            <Fact label="EMR organization ID">{row.mapping.organizationId ?? 'Not recorded'}</Fact>
            <Fact label="EMR location ID">{row.mapping.providerLocationId ?? 'Not recorded'}</Fact>
            <Fact label="Google Place ID">{row.googlePlaceId ?? 'Not recorded'}</Fact>
            <Fact label="Mapping identity">{row.mapping.identityCurrent ? 'Matches saved location details' : 'Not confirmed for saved location details'}</Fact>
            <Fact label="Mapping inspection">{stamp(row.mapping.verifiedAt)}{row.mapping.revision != null ? ` · Revision ${row.mapping.revision}` : ''}</Fact>
            <Fact label="Provisioning">{statusLabel(row.provisioning.status)}</Fact>
            <Fact label="Saved provider credential">{statusLabel(row.provisioning.credentialStatus)}</Fact>
          </dl>
          <p className="text-xs text-slate-600">{row.mapping.reason}</p>
        </section>
        <section className="min-w-0 space-y-2"><h4 className="text-sm font-semibold text-slate-900">Google and reviews</h4>
          <dl className="space-y-2 text-sm">
            <Fact label="Current Google connection">{row.google.currentStatus === 'source_conflict' ? 'Source conflict — check required' : 'Unknown — not checked live'}</Fact>
            <Fact label="Historical Google selection">{statusLabel(row.google.historicalSelection)}</Fact>
            <Fact label="Historical selection recorded">{stamp(row.google.historicalSelectedAt)}</Fact>
            <Fact label="Review import">{statusLabel(row.reviewSync.status)}</Fact>
            <Fact label="First successful import">{stamp(row.reviewSync.firstSuccessAt)}</Fact>
            <Fact label="Last successful import">{stamp(row.reviewSync.lastSuccessAt)}</Fact>
            <Fact label="Last observed source count">{row.reviewSync.sourceCount ?? 'Unknown'}</Fact>
            <Fact label="Stored reviews for this location">{row.reviewSync.storedCount ?? 'Unknown'}</Fact>
          </dl>
          <p className="text-xs text-slate-600">{row.google.reason}</p>
          {row.onboardingCheck && <div className="rounded-lg border border-slate-200 p-3 text-sm"><p className="font-medium">Agent check: {statusLabel(row.onboardingCheck.status)}</p><p>{row.onboardingCheck.reason}</p><p className="text-xs text-slate-500">{row.onboardingCheck.evidence.actor} · {stamp(row.onboardingCheck.checkedAt)} · {statusLabel(row.onboardingCheck.reasonCode)}</p></div>}
          {row.onboardingCheck?.humanVerification && <p className="text-xs text-slate-500">Last human inspection: {stamp(row.onboardingCheck.humanVerification.confirmedAt)} · Operator {row.onboardingCheck.humanVerification.actorId}</p>}
          <GoogleConfirmationForm key={`${row.locationId}-${row.onboardingCheck?.confirmationSnapshot ?? 'unavailable'}`} row={row} onSaved={mutate} />
        </section>
        <section className="min-w-0 space-y-2"><h4 className="text-sm font-semibold text-slate-900">Campaign setup</h4>
          <dl className="space-y-2 text-sm">
            <Fact label="Setup task">{statusLabel(row.campaign.status)}</Fact>
            <Fact label="Campaign">{row.campaign.campaignName ?? 'Not recorded'}</Fact>
            <Fact label="Required template">{row.campaign.requiredTemplateVersion}</Fact>
            <Fact label="Recorded template">{row.campaign.templateVersion ?? 'Not recorded'}</Fact>
            <Fact label="Review destination">{row.campaign.destinationVerified ? 'Operator verification recorded' : 'Verification needed'}</Fact>
            <Fact label="Setup verified">{stamp(row.campaign.verifiedAt)}</Fact>
          </dl>
          <Link className={linkClass} to="/admin?tab=campaign-setup">Open campaign setup</Link>
        </section>
        <section className="min-w-0 space-y-2"><h4 className="text-sm font-semibold text-slate-900">Latest customer report</h4>
          <p className="text-xs text-slate-600">Customer-wide monthly report; not specific to this location or a free report lead.</p>
          {row.report ? <dl className="space-y-2 text-sm">
            <Fact label="Report status">{statusLabel(row.report.status)}</Fact>
            <Fact label="Report period">{row.report.periodMonth}/{row.report.periodYear}</Fact>
            <Fact label="Report generated">{stamp(row.report.generatedAt)}</Fact>
            <Fact label="Report email">{emailLabels[row.report.emailStatus] ?? 'Unknown — check report history'}</Fact>
            <Fact label="Report ID">{row.report.id}</Fact>
          </dl> : <p className="text-sm text-slate-600">No customer report recorded.</p>}
        </section>
      </div>
      <section className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm"><h4 className="font-semibold text-slate-900">Next steps</h4>
        {row.unresolvedTasks.length ? <ul className="list-disc space-y-1 pl-5 text-slate-700">{row.unresolvedTasks.map((task, index) => <li key={index}>{task}</li>)}</ul> : <p className="text-slate-600">No unresolved setup tasks are recorded. Current Google connection remains unconfirmed.</p>}
        <Link className={linkClass} to="/admin?tab=provider-mappings">Open provider mappings</Link>
      </section>
      <RecoveryForm row={row} onRecovered={mutate} unavailable={!!error || isValidating} intent={intents[row.locationId]} onIntentChange={intent => saveIntent(row.locationId, intent)} />
      <details className="text-xs text-slate-500"><summary className="cursor-pointer">Customer and location IDs</summary><p className="mt-2 break-all">Customer: {row.clientId}<br />Location: {row.locationId}{row.campaign.requestId && <><br />Campaign setup request: {row.campaign.requestId}</>}</p></details>
    </article>)}
    <div className="flex flex-wrap items-center gap-4 text-sm">
      <button disabled={page === 1 || isLoading} onClick={() => setPage(value => value - 1)} className="underline disabled:opacity-40">Previous</button>
      <span>Page {page} · {error ? 'Unavailable' : result?.total ?? '…'} {result?.total === 1 ? 'location' : 'locations'}</span>
      <button disabled={!!error || !result?.hasMore || isLoading} onClick={() => setPage(value => value + 1)} className="underline disabled:opacity-40">Next</button>
    </div>
  </section>;
}

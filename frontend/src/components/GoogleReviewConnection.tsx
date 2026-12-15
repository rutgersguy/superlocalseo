import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { apiFetch, fetcher } from '../services/api';
import { useSearchParams } from 'react-router-dom';

interface ConnectionState {
  phase: string;
  profileSelected: boolean;
  selectedAt?: string | null;
  connectUrl: string | null;
  expiresAt?: string | null;
  reviewCount: number | null;
  lastSyncAt: string | null;
  syncError?: string | null;
  canDisconnectDirectGoogle?: boolean;
}
const descriptions: Record<string, [string, string]> = {
  needs_setup: ['Ready to connect', 'Connect the Google account that manages your business, then select the correct business profile.'],
  not_started: ['Not connected yet', 'Connect Google to begin importing reviews.'],
  awaiting_authorization: ['Waiting for Google authorization', 'Finish signing in with Google and keep the Business Profile permission enabled.'],
  select_business: ['Select your business', 'Google sign-in is complete. Continue in the connection tab and select the business you want to manage.'],
  profile_selected: ['Business profile selected', 'Your business selection is recorded. Review import status is shown below; selection alone does not confirm current access to Google.'],
  expired: ['Connection link expired', 'Start again to get a new connection link.'],
  revoked: ['Connection link no longer active', 'Start again to get a usable connection link.'],
  needs_attention: ['Setup needs a check', 'Contact hello@superlocalseo.com so we can check an incomplete setup before creating another review account.'],
  source_conflict: ['Choose one Google review connection', 'This account has direct Google access or saved direct Google reviews. Resolve that source before connecting or importing here. Your saved reviews are retained.'],
};
export default function GoogleReviewConnection() {
  const { data: locationData, error: locationError, isLoading: locationsLoading, mutate: refreshLocations } = useSWR<{ data: Array<{ id: string; name: string }> }>('/locations', fetcher);
  const locations = locationData?.data ?? [];
  const [locationId, setLocationId] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  const linkedLocation = locations.find(l => l.id === searchParams.get('locationId'))?.id ?? '';
  const selectedId = locationId ?? (linkedLocation || (locations.length === 1 ? locations[0].id : ''));
  const locationQuery = selectedId ? '?locationId=' + encodeURIComponent(selectedId) : '';
  const needsSelection = locations.length > 1 && !selectedId;
  const locationUnavailable = !locationData || Boolean(locationError);
  const { data, error: statusError, isLoading, mutate } = useSWR<{ data: ConnectionState }>(locationUnavailable || needsSelection ? null : '/integrations/emr/google/connect-link' + locationQuery, fetcher, { dedupingInterval: 30000, shouldRetryOnError: false });
  const [working, setWorking] = useState(false);
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [readyUrl, setReadyUrl] = useState<string | null>(null);
  const state = data?.data;
  const [syncMessage, setSyncMessage] = useState('');
  const [syncing, setSyncing] = useState(false);
  const autoImport = useRef<string | null>(null);
  async function importReviews() {
    setSyncing(true); setSyncMessage('');
    try {
      const result = await apiFetch<{ success: boolean; error?: { message: string } }>('/integrations/emr/google/sync', { method: 'POST', body: JSON.stringify({ locationId: selectedId || undefined }) });
      setSyncMessage(result.success ? 'Import requested. Check status shortly to see the result.' : result.error?.message || 'Could not request an import.');
    } catch(e) { setSyncMessage((e as Error).message); } finally { setSyncing(false); }
  }
  useEffect(() => {
    const selected = state?.selectedAt;
    if (!locationUnavailable && !needsSelection && !statusError && state?.phase === 'profile_selected' && selected && autoImport.current !== selected && (!state.lastSyncAt || new Date(state.lastSyncAt) < new Date(selected))) {
      autoImport.current = selected;
      void importReviews();
    }
  }, [state?.phase, state?.selectedAt, state?.lastSyncAt, statusError, locationUnavailable, needsSelection]);
  useEffect(() => {
    if (!waitingSince) return;
    if (state?.phase === 'profile_selected' && !statusError) { setWaitingSince(null); return; }
    const timer = setInterval(() => {
      if (Date.now() - waitingSince >= 10 * 60000) { setWaitingSince(null); return; }
      void mutate();
    }, 30000);
    return () => clearInterval(timer);
  }, [waitingSince, state?.phase, statusError, mutate]);
  async function connect() {
    if (working) return;
    // Open synchronously during the click, before the API await, to avoid popup blocking.
    const popup = window.open('about:blank', '_blank');
    if (popup) popup.opener = null;
    setWorking(true); setError(''); setReadyUrl(null);
    try {
      const result = await apiFetch<{ success: boolean; data?: { connectUrl: string }; error?: { message: string } }>('/integrations/emr/google/connect-link', { method: 'POST', body: JSON.stringify({ locationId: selectedId || undefined }) });
      if (!result.success || !result.data?.connectUrl) throw new Error(result.error?.message || 'Could not prepare your connection. Please retry.');
      setReadyUrl(result.data.connectUrl);
      if (popup && !popup.closed) popup.location.replace(result.data.connectUrl);
      await mutate().catch(() => undefined);
      setWaitingSince(Date.now());
    } catch (e) { if (popup && !popup.closed) popup.close(); setError((e as Error).message); }
    finally { setWorking(false); }
  }
  async function disconnectDirectGoogle() {
    if (working || !window.confirm('Disconnect unused direct Google access for this customer? This stops direct imports for all locations and keeps saved reviews. It does not revoke authorization in your Google account.')) return;
    setWorking(true); setError(''); setReadyUrl(null); setSyncMessage('');
    try {
      const response = await apiFetch('/integrations/google', { method: 'DELETE' }, true);
      if (!response.ok) {
        const body = await response.json();
        throw new Error(body.error?.message || 'Could not disconnect direct Google access. Please retry.');
      }
      autoImport.current = null;
      await mutate();
    } catch (e) { setError((e as Error).message); }
    finally { setWorking(false); }
  }
  useEffect(() => { setReadyUrl(null); setError(''); setSyncMessage(''); setWaitingSince(null); autoImport.current = null; }, [selectedId]);
  const [title, description] = descriptions[state?.phase ?? ''] ?? ['Check your connection', 'Check status or connect Google to continue.'];
  const blocked = state?.phase === 'needs_attention' || state?.phase === 'source_conflict';
  const link = blocked ? null : readyUrl ?? state?.connectUrl;
  return <section aria-label="Google review connection" className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
    <h3 className="font-semibold text-slate-900">Google review connection</h3>
    {locations.length > 1 && <label className="block text-sm">Business location<select value={selectedId} onChange={e => setLocationId(e.target.value)} disabled={working || syncing} className="block w-full rounded-lg border-slate-300"><option value="">Select a location</option>{locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
    <p className="text-sm font-medium text-slate-800" role="status">{locationError ? 'Unable to load business locations' : locationsLoading ? 'Loading business locations…' : needsSelection ? 'Select a business location' : isLoading ? 'Checking connection…' : statusError ? 'Unable to check connection status' : title}</p>
    <p className="text-sm text-slate-600">{locationError ? 'Retry the status check to load your locations before connecting Google.' : statusError ? 'Your existing data is retained. Retry the status check or reconnect if access needs renewing.' : description}</p>
    {state?.reviewCount !== null && state?.reviewCount !== undefined && <p className="text-sm text-slate-600">{state.reviewCount} Google review{state.reviewCount === 1 ? '' : 's'} imported through this connection.</p>}
    {state?.lastSyncAt ? <p className="text-xs text-slate-500">Last successful import: {new Date(state.lastSyncAt).toLocaleString()}</p> : <p className="text-xs text-slate-500">No successful import recorded for the current connection yet. An empty business profile may have no reviews.</p>}
    {state?.syncError && <p role="alert" className="text-sm text-amber-800">{state.syncError}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div className="flex flex-wrap items-center gap-4">
      <button type="button" disabled={locationUnavailable || needsSelection || working || blocked} onClick={() => void connect()} className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{working ? 'Updating connection…' : state?.profileSelected ? 'Reconnect Google' : 'Connect Google'}</button>
      {state?.profileSelected && !blocked && <button type="button" disabled={locationUnavailable || needsSelection || syncing || working} onClick={() => void importReviews()} className="text-sm text-slate-700 underline">{syncing ? 'Requesting import…' : 'Refresh reviews'}</button>}
      {state?.phase === 'source_conflict' && state.canDisconnectDirectGoogle && <button type="button" disabled={working} onClick={() => void disconnectDirectGoogle()} className="text-sm text-amber-800 underline">Disconnect unused direct Google access</button>}
      <button type="button" disabled={locationsLoading || isLoading || working} onClick={() => void (locationUnavailable ? refreshLocations() : mutate())} className="text-sm text-slate-700 underline">Check status</button>
    </div>
    {syncMessage && <p role="status" className="text-sm text-slate-600">{syncMessage}</p>}
    {link && <p className="text-sm"><a href={link} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline">Continue Google connection</a><span className="text-slate-500"> — use this link if the new tab did not open.</span></p>}
    {waitingSince && <p className="text-xs text-slate-500">Finish the steps in the connection tab, then return here. We check progress every 30 seconds for up to 10 minutes.</p>}
    <p className="text-xs text-slate-500">Use the Google account that manages the intended business. No separate review-platform login is required.</p>
  </section>;
}

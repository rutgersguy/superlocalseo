import { useState } from 'react';
import useSWR from 'swr';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch, fetcher } from '../services/api';

interface ListingSetup {
  locationId: string;
  details: { name: string; address: string; city: string; state: string; zip: string; phone: string; website: string; industry: string; serviceArea: string[] };
  detailsHash: string; confirmed: boolean; confirmedAt: string | null; status: string;
}
export default function ListingDetailsConfirmation() {
  const [params] = useSearchParams();
  const { data, error, mutate } = useSWR<{ success: boolean; data: { canConfirm: boolean; locations: ListingSetup[] } }>('/citations/setup', fetcher);
  const [checked, setChecked] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  async function confirm(location: ListingSetup) {
    setSaving(location.locationId); setMessage('');
    try {
      const response = await apiFetch<{ success: boolean; error?: { message: string } }>('/citations/confirm-details', {
        method: 'POST', body: JSON.stringify({ locationId: location.locationId, detailsHash: location.detailsHash, confirmed: true }),
      });
      if (!response.success) throw new Error(response.error?.message ?? 'Unable to save your confirmation.');
      await mutate();
      setMessage('Business details confirmed. We’ll review eligible listings after your first paid Pro payment.');
    } catch (err) { setMessage((err as Error).message); await mutate(); }
    finally { setSaving(null); }
  }
  if (error) return <p role="alert" className="text-sm text-red-700">Unable to load your listing setup. Refresh to try again.</p>;
  if (!data?.data.locations.length) return null;
  const requestedLocation = params.get('locationId');
  const locations = data.data.locations.some(location => location.locationId === requestedLocation)
    ? data.data.locations.filter(location => location.locationId === requestedLocation) : data.data.locations;
  return <section aria-labelledby="listing-confirmation-heading" className="rounded-xl border border-slate-200 bg-white p-5 shadow-card space-y-4">
    <div><h2 id="listing-confirmation-heading" className="font-semibold text-slate-900">Confirm your business details</h2>
      <p className="mt-1 text-sm text-slate-600">Review the details below for your initial Pro listing campaign. After a successful Pro subscription payment, we’ll submit eligible corrections or new listings where the evidence is clear. Your allowance is one initial campaign per paid location, up to 15 credits.</p></div>
    {requestedLocation && <Link className="text-sm font-medium text-brand-700 underline" to="/dashboard/citations">Show all locations</Link>}
    {locations.map(location => <div key={location.locationId} className="border-t border-slate-100 pt-4 space-y-3">
      <h3 className="font-medium text-slate-900">{location.details.name}</h3>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 text-sm">
        {[['Business name', location.details.name], ['Address', [location.details.address, location.details.city, location.details.state, location.details.zip].filter(Boolean).join(', ') || 'No street address'],
          ['Phone', location.details.phone], ['Website', location.details.website], ['Industry', location.details.industry],
          ...(location.details.serviceArea.length ? [['Service area', location.details.serviceArea.join(', ')]] : [])].map(([label, value]) => <div key={label}><dt className="text-slate-500">{label}</dt><dd className="font-medium text-slate-900 break-words">{value || 'Not provided'}</dd></div>)}
      </dl>
      {location.status === 'submitted' ? <p className="text-sm text-brand-700">Your listings have been submitted. We’ll track their progress; some directories may still need your verification.</p>
        : location.status === 'needs_review' ? <p className="text-sm text-slate-700">Our team is reviewing this location before any further submission. You don’t need to submit it again.</p>
          : location.confirmed ? <p className="text-sm text-brand-700">Details confirmed{location.confirmedAt ? ` on ${new Date(location.confirmedAt).toLocaleDateString()}` : ''}. {location.status === 'lookup_pending' || location.status === 'preparing' ? 'We’re checking available directories.' : 'Submission begins after a successful paid Pro payment and listing checks.'}</p> : null}
      {!location.confirmed && <>
        <p className="text-sm"><Link className="font-medium text-brand-700 underline" to="/dashboard/settings?tab=locations">Edit location details</Link><span className="text-slate-400"> · </span><Link className="font-medium text-brand-700 underline" to="/dashboard/settings?tab=account">Edit industry</Link></p>
        {data.data.canConfirm ? <><label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" checked={checked[location.locationId] === location.detailsHash} onChange={event => setChecked(current => ({ ...current, [location.locationId]: event.target.checked ? location.detailsHash : '' }))} className="mt-0.5 rounded border-slate-300 text-brand-600" />I confirm this is the correct name, address or service area, phone, website and industry for {location.details.name}.</label>
          <button type="button" disabled={saving !== null || checked[location.locationId] !== location.detailsHash} onClick={() => void confirm(location)} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving === location.locationId ? 'Saving…' : 'Confirm business details'}</button></>
          : <p className="text-sm text-slate-600">The account owner must confirm these details.</p>}
      </>}
    </div>)}
    {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
  </section>;
}

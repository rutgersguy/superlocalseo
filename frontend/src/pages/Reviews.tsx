import FeedbackFollowUp from '../components/FeedbackFollowUp';
import ReviewSyncStatus from '../components/ReviewSyncStatus';
import { PageHeader, EmptyState } from '../components/ui/Workspace';
import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import useSWR from 'swr';
import EMRSetupBanner from '../components/EMRSetupBanner';
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  ResponsiveContainer,
} from 'recharts';
import { apiFetch, fetcher } from '../services/api';
import { useClient } from '../hooks/useClient';
import { canUseFeature } from '../config/planFeatures';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Review {
  id: string;
  authorName: string;
  rating: number;
  platform: string;
  reviewDate: string;
  body: string;
  status: 'new' | 'responded';
  source?: string | null;
  replied?: boolean | null;
  replyDate?: string | null;
  platformUrl?: string | null;
  sourceStatus?: 'live' | 'removed' | null;
  sourceRemovedAt?: string | null;
  sourceLastSeenAt?: string | null;
  sourceRestoredAt?: string | null;
  emrReplyText?: string | null;
}

interface ReviewResponse {
  id: string;
  reviewId: string;
  draftBody: string;
  finalBody: string | null;
  status: 'draft' | 'approved' | 'publishing' | 'uncertain' | 'posted' | 'failed' | 'reply_conflict';
  lastPublishError?: string | null;
  approvedAt: string | null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function Stars({ rating }: { rating: number }) {
  return (
    <span className="text-yellow-400 text-sm">
      {'★'.repeat(Math.max(0, Math.min(5, rating)))}
      <span className="text-slate-300">{'★'.repeat(5 - Math.max(0, Math.min(5, rating)))}</span>
    </span>
  );
}

function PlatformBadge({ platform }: { platform: string }) {
  const colors: Record<string, string> = {
    Google: 'bg-blue-100 text-blue-700',
    Yelp: 'bg-red-100 text-red-600',
    Facebook: 'bg-indigo-100 text-indigo-700',
  };
  return <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${colors[platform] ?? 'bg-slate-100 text-slate-600'}`}>{platform}</span>;
}

function Avatar({ name }: { name: string }) {
  const initials = (name || '?').split(' ').slice(0, 2).map((s) => s[0] ?? '').join('').toUpperCase() || '?';
  return (
    <div className="w-9 h-9 rounded-full bg-brand-500 text-white text-sm font-semibold flex items-center justify-center flex-shrink-0">
      {initials}
    </div>
  );
}

const PLATFORM_COLORS: Record<string, string> = {
  Google: '#4285F4', Yelp: '#FF1A1A', Facebook: '#1877F2',
};
type TrendRange = 30 | 90 | 180;
const TREND_RANGES: { label: string; value: TrendRange }[] = [
  { label: '30d', value: 30 }, { label: '90d', value: 90 }, { label: '180d', value: 180 },
];

// ─── AI Response Panel ────────────────────────────────────────────────────────

function ResponsePanel({ reviewId, reviewBody, removed }: { reviewId: string; reviewBody: string; removed: boolean }) {
  const { data, mutate, isLoading } = useSWR<{ success: boolean; data: ReviewResponse | null }>(
    `/reviews/${reviewId}/response`, fetcher,
  );

  const [drafting, setDrafting] = useState(false);
  const [checkMessage, setCheckMessage] = useState('');
  const checkPublication = async () => {
    setSaving(true);
    try {
      const result = await apiFetch<{success:boolean;data?:{published:boolean};error?:{message:string}}>(`/reviews/${reviewId}/reconcile`, {method:'POST'});
      if (!result.success) throw new Error(result.error?.message ?? 'Unable to check publication.');
      setCheckMessage(result.data?.published ? 'Publication confirmed.' : 'No reply is visible yet. No resend was attempted.');
      await mutate();
    } catch (error) { setCheckMessage((error as Error).message); } finally { setSaving(false); }
  };
  const [editText, setEditText] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const response = data?.data;
  const displayText = editing ? editText : (response?.finalBody ?? response?.draftBody ?? '');

  const draftResponse = async () => {
    setDrafting(true);
    try {
      await apiFetch(`/reviews/${reviewId}/response/draft`, { method: 'POST' });
      await mutate();
      setEditing(false);
    } finally {
      setDrafting(false);
    }
  };

  const startEdit = () => {
    setEditText(response?.finalBody ?? response?.draftBody ?? '');
    setEditing(true);
  };

  const saveEdit = async () => {
    setSaving(true);
    try {
      await apiFetch(`/reviews/${reviewId}/response`, {
        method: 'PATCH',
        body: JSON.stringify({ body: editText }),
      });
      await mutate();
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const approve = async () => {
    setSaving(true);
    try {
      const body: Record<string, unknown> = { approve: true };
      if (editing) body.body = editText;
      await apiFetch(`/reviews/${reviewId}/response`, { method: 'PATCH', body: JSON.stringify(body) });
      await mutate();
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const copyText = async () => {
    const text = response?.finalBody ?? response?.draftBody ?? '';
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (response && ['publishing', 'uncertain', 'reply_conflict', 'posted'].includes(response.status)) return <div className="mt-3 space-y-2 text-sm">
    <p className="font-medium">{response.status === 'posted' ? 'Published reply' : response.status === 'reply_conflict' ? 'A different reply exists at the provider' : 'Publication needs confirmation'}</p>
    <p className="whitespace-pre-wrap">{response.finalBody ?? response.draftBody}</p>
    {response.lastPublishError && <p className="text-amber-800">{response.lastPublishError}</p>}
    {['publishing', 'uncertain'].includes(response.status) && <button disabled={saving} onClick={() => void checkPublication()} className="text-brand-600 underline disabled:opacity-50">{saving ? 'Checking…' : 'Check publication status'}</button>}
    {checkMessage && <p role="status">{checkMessage}</p>}
  </div>;

  if (isLoading) return <div className="mt-3 pt-3 border-t border-slate-100 text-xs text-slate-400">Loading response…</div>;

  if (removed) return <div className="mt-3 text-sm text-slate-600"><p>Reply history is retained. New replies are unavailable while the review is reported removed.</p>{response && <p className="mt-2 whitespace-pre-wrap">{response.finalBody ?? response.draftBody}</p>}</div>;

  if (!reviewBody) return (
    <div className="mt-3 pt-3 border-t border-slate-100 text-xs text-slate-400 italic">
      This review has no text — nothing to respond to.
    </div>
  );

  return (
    <div className="mt-3 pt-3 border-t border-slate-100">
      {!response ? (
        <button
          onClick={() => void draftResponse()}
          disabled={drafting}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-brand-600 border border-brand-200 rounded-lg hover:bg-brand-50 disabled:opacity-50"
        >
          {drafting ? (
            <><span className="w-3 h-3 border-2 border-brand-400 border-t-transparent rounded-full animate-spin inline-block" /> Drafting…</>
          ) : (
            <><span>✦</span> Draft AI response</>
          )}
        </button>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${response.status === 'approved' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
              {response.status === 'approved' ? 'Approved' : response.status === 'failed' ? 'Publication failed' : 'Draft'}
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => void draftResponse()}
                disabled={drafting}
                className="text-xs text-slate-400 hover:text-slate-600 disabled:opacity-50"
                title="Regenerate"
              >
                {drafting ? '…' : '↺ Regenerate'}
              </button>
            </div>
          </div>

          {editing ? (
            <textarea
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              rows={4}
              className="w-full border border-brand-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none"
            />
          ) : (
            <p className="text-sm text-slate-700 leading-relaxed bg-slate-50 rounded-lg px-3 py-2.5">{displayText}</p>
          )}

          <div className="flex gap-2 flex-wrap">
            {response.status !== 'approved' && !editing && (
              <button
                onClick={() => void approve()}
                disabled={saving}
                className="px-3 py-1.5 text-xs font-medium bg-brand-500 text-white rounded-lg hover:bg-brand-600 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Approve'}
              </button>
            )}
            {editing ? (
              <>
                <button onClick={() => void saveEdit()} disabled={saving} className="px-3 py-1.5 text-xs font-medium bg-brand-500 text-white rounded-lg hover:bg-brand-600 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button onClick={() => void approve()} disabled={saving} className="px-3 py-1.5 text-xs font-medium bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50">
                  Save & Approve
                </button>
                <button onClick={() => setEditing(false)} className="px-3 py-1.5 text-xs text-slate-500 border border-slate-200 rounded-lg hover:bg-slate-50">
                  Cancel
                </button>
              </>
            ) : (
              <button onClick={startEdit} className="px-3 py-1.5 text-xs text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50">
                Edit
              </button>
            )}
            {response.status === 'failed' && response.lastPublishError && <p className="text-xs text-amber-800">{response.lastPublishError}</p>}
          {response.status === 'approved' && (
              <button onClick={() => void copyText()} className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50">
                {copied ? 'Copied!' : 'Copy to clipboard'}
              </button>
            )}
          </div>
          {response.status === 'approved' && (
            // No longer copy/paste: "Post to Google" on the review publishes this live via EMR.
            <p className="text-xs text-slate-400">Ready to publish — use <span className="font-medium text-slate-500">Post to Google</span> above to put this live on your listing.</p>
          )}
          {response.status === 'posted' && (
            <p className="text-xs text-green-600">Published live on Google.</p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Sync BL button ───────────────────────────────────────────────────────────

function SyncBLButton({ onSynced }: { onSynced: () => void }) {
  const [syncing, setSyncing] = useState(false);
  const handleSync = async () => {
    setSyncing(true);
    try {
      await apiFetch('/reputation/sync', { method: 'POST' });
      onSynced();
    } catch {
      // non-fatal
    } finally {
      setSyncing(false);
    }
  };
  return (
    <button onClick={() => void handleSync()} disabled={syncing}
      className="whitespace-nowrap px-1.5 py-1 text-xs sm:px-4 sm:py-2 sm:text-sm font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50">
      {syncing ? 'Syncing…' : 'Sync Reviews'}
    </button>
  );
}

// ─── BL Reply Modal ───────────────────────────────────────────────────────────

function PostReplyModal({ review, onClose, onPosted }: { review: Review; onClose: () => void; onPosted: () => void }) {
  const { data: responseData, mutate } = useSWR<{ success: boolean; data: ReviewResponse | null }>(
    `/reviews/${review.id}/response`, fetcher,
  );
  const aiDraft = responseData?.data?.finalBody ?? responseData?.data?.draftBody ?? '';
  const [text, setText] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Pre-fill with AI draft once loaded
  const effectiveText = text ?? aiDraft;
  const uncertain = ['publishing', 'uncertain', 'reply_conflict', 'posted'].includes(responseData?.data?.status ?? '');
  const checkStatus = async () => {
    setPosting(true); setError(null);
    try { const r = await apiFetch<{ success: boolean; data?: { published: boolean }; error?: { message: string } }>(`/reviews/${review.id}/reconcile`, { method: 'POST' }); if (!r.success) throw new Error(r.error?.message || 'Unable to check publication.'); if (r.data?.published) onPosted(); else setError('No reply is visible at the provider yet. No resend was attempted.'); } catch(e) { setError((e as Error).message); } finally { await mutate(); setPosting(false); }
  };

  const handlePost = async () => {
    setPosting(true);
    setError(null);
    try {
      // Publishes live on Google via EMR — BrightLocal cannot reply via API at all.
      const res = await apiFetch<{ success: boolean; error?: { message: string } }>(
        `/reviews/${review.id}/publish`,
        { method: 'POST', body: JSON.stringify({ body: effectiveText }) },
      );
      if (!res.success) throw new Error(res.error?.message ?? 'Failed to post reply');
      onPosted();
    } catch (e) {
      setError((e as Error).message ?? 'Failed to post reply');
    } finally {
      await mutate();
      setPosting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg flex flex-col">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">Approve and post reply</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 font-bold text-xl">×</button>
        </div>
        <div className="px-6 py-4 space-y-3">
          <p className="text-sm text-slate-500">
            Replying to <span className="font-medium text-slate-700">{review.authorName}</span>
          </p>
          <textarea
            value={effectiveText}
            disabled={posting || uncertain}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            maxLength={4000}
            className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none"
            placeholder="Write your reply…"
          />
          <p className="text-xs text-slate-400 text-right">{effectiveText.length}/4000</p>
          <p className="text-sm text-slate-600">Approving and posting publishes this text publicly on {review.platform}. An uncertain publication must be checked before another attempt.</p>
          {responseData?.data?.lastPublishError && <p role="status" className="text-sm text-amber-800">{responseData.data.lastPublishError}</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
        <div className="px-6 py-4 border-t border-slate-100 flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50">Cancel</button>
          <button onClick={() => void (uncertain ? checkStatus() : handlePost())} disabled={posting || (!uncertain && !effectiveText.trim())}
            className="px-4 py-2 text-sm font-medium bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
            {posting ? 'Working…' : uncertain ? 'Check publication status' : 'Approve and post'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Review card ──────────────────────────────────────────────────────────────

function ReviewCard({ review, onReplyPosted }: { review: Review; onReplyPosted: () => void }) {
  const [showResponse, setShowResponse] = useState(false);
  const [showReplyModal, setShowReplyModal] = useState(false);

  // Replies publish through EMR, so only EMR-sourced reviews qualify. A GBP/Facebook-sourced
  // row carries that platform's own id, which EMR's reply endpoint would not recognise.
  const removed = review.sourceStatus === 'removed';
  const canReply = !removed && review.source === 'emr' && ['google', 'facebook'].includes(review.platform.toLowerCase()) && !review.replied;
  const alreadyPosted = !!review.replied;

  return (
    <div className="bg-white rounded-xl shadow-card p-5">
      {showReplyModal && !removed && (
        <PostReplyModal
          review={review}
          onClose={() => setShowReplyModal(false)}
          onPosted={() => { setShowReplyModal(false); onReplyPosted(); }}
        />
      )}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 flex-1 min-w-0">
          <Avatar name={review.authorName} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-slate-900 text-sm">{review.authorName}</span>
              <PlatformBadge platform={review.platform} />
              <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${removed ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>{removed ? 'Reported removed' : review.sourceStatus === 'live' ? review.sourceRestoredAt ? 'Restored' : 'Provider reports live' : 'Presence unverified'}</span>
              {!removed && review.status === 'new' && !review.replied && (
                <span className="text-xs bg-yellow-100 text-yellow-700 font-medium px-2 py-0.5 rounded-full">New</span>
              )}
              {alreadyPosted && (
                <span className="text-xs bg-green-100 text-green-700 font-medium px-2 py-0.5 rounded-full">
                  ✓ Replied {review.replyDate ? new Date(review.replyDate).toLocaleDateString() : ''}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <Stars rating={review.rating} />
              <span className="text-xs text-slate-400">
                {review.reviewDate ? new Date(review.reviewDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {canReply && (
            <button
              onClick={() => setShowReplyModal(true)}
              className="px-3 py-1.5 text-xs font-medium text-blue-600 border border-blue-200 rounded-lg hover:bg-blue-50"
            >
              Post to {review.platform}
            </button>
          )}
          {review.platformUrl ? (
            <a
              href={review.platformUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="p-1.5 text-slate-400 hover:text-brand-500 hover:bg-brand-50 rounded-lg transition-colors"
              title="View on platform"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          ) : null}
          <button
            onClick={() => setShowResponse((v) => !v)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
              showResponse ? 'bg-brand-50 text-brand-600 border-brand-200' : 'text-slate-500 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {showResponse ? 'Hide' : removed ? 'Reply history' : 'Respond'}
          </button>
        </div>
      </div>
      <p className="mt-3 text-sm text-slate-700 leading-relaxed line-clamp-3">{review.body}</p>
      {removed && <p className="mt-2 text-xs text-amber-800">Removed from the review site{review.sourceRemovedAt ? ` · Reported ${new Date(review.sourceRemovedAt).toLocaleDateString()}` : ''}{review.sourceLastSeenAt ? ` · Last seen ${new Date(review.sourceLastSeenAt).toLocaleDateString()}` : ''}. Retained in your inbox; excluded from current totals.</p>}
      {!removed && review.sourceStatus === 'live' && review.sourceRestoredAt && <p className="mt-2 text-xs text-slate-500">Restored on {new Date(review.sourceRestoredAt).toLocaleDateString()} according to the review provider.</p>}
      {removed && review.emrReplyText && <p className="mt-2 text-sm text-slate-600">Saved reply: {review.emrReplyText}</p>}
      {showResponse && <ResponsePanel reviewId={review.id} reviewBody={review.body} removed={removed} />}
    </div>
  );
}

// ─── Feedback tab ─────────────────────────────────────────────────────────────

function FeedbackTab() {
  const { productLine } = useClient();
  const [page, setPage] = useState(1);
  const [locationId, setLocationId] = useState('');
  const [rating, setRating] = useState('');
  const [status, setStatus] = useState('');
  const [exportError, setExportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const { data: locations } = useSWR<{ data: Array<{ id: string; name: string }> }>('/locations', fetcher);
  const query = new URLSearchParams({ page: String(page) });
  if (locationId) query.set('locationId', locationId);
  if (rating) query.set('rating', rating);
  if (status) query.set('status', status);
  const { data, error, isLoading, mutate } = useSWR<{ success: boolean; data: { feedback: any[]; total: number; pages: number; canManage: boolean; assignees: Array<{ id: string; email: string }>; coverage: string } }>(`/reviews/feedback?${query}`, fetcher);
  const feedback = data?.data?.feedback ?? [];
  const total = data?.data?.total ?? 0;


  async function download() {
    setExportError(''); setExporting(true);
    try {
      const response = await apiFetch(`/reviews/feedback/export?${query}`, {}, true);
      if (!response.ok) { const body = await response.json(); throw new Error(typeof body.error === 'string' ? body.error : body.error?.message || 'Unable to export feedback.'); }
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement('a'); a.href = url; a.download = 'private-feedback.csv'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setExportError(e instanceof Error ? e.message : 'Unable to export feedback.'); }
    finally { setExporting(false); }
  }
  return (
    <>
      <details className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
        <summary className="cursor-pointer font-medium">How private feedback works</summary>
        <p className="mt-2">Customers can send feedback directly to your business through your review page. It appears in this inbox for your team to review and does not become a public Google review. Customers can share private feedback, leave a public review, or do both, at any rating.</p>
        <p className="mt-2">Assign a team member, mark feedback as In progress while you follow up, and record the outcome before marking it Resolved. Account owners and admins can manage follow-up. Saving a status or internal note does not send a message to the customer or publish a review. Reassign feedback if its owner has left your team.</p>
        <p className="mt-2">Only contact a customer using details they agreed to share for follow-up. Hidden or partially masked details cannot be used to contact them. Private feedback is optional and never limits access to public reviews.</p>
        <p className="mt-2">Owners and admins on Pro can export up to 5,000 responses matching the current filters, across all pages. Export uses the inbox contact masking and excludes internal notes. Store downloaded files securely and delete them when no longer needed. Saved feedback is retained until an authorized privacy request is handled by support; no automatic retention period is configured.</p>
      </details>
      <p className="mb-4 text-sm text-slate-500">{data?.data.coverage ?? 'This inbox shows feedback received through your review page and connected review campaigns. Older submissions may be missing. Connected campaign feedback can refresh from provider updates; some older responses may need support before changes can appear.'}</p>
      <div className="mb-4 flex flex-wrap gap-4">
        <label className="text-sm">Feedback location<select value={locationId} onChange={e => { setLocationId(e.target.value); setPage(1); }} className="ml-2 rounded border-slate-300"><option value="">All locations</option>{locations?.data.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label className="text-sm">Feedback rating<select value={rating} onChange={e => { setRating(e.target.value); setPage(1); }} className="ml-2 rounded border-slate-300"><option value="">All ratings</option>{[1,2,3,4,5].map(n => <option key={n} value={n}>{n} stars</option>)}</select></label>
        <label className="text-sm">Follow-up status<select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} className="ml-2 rounded border-slate-300"><option value="">All statuses</option><option value="new">New</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option></select></label>
        {data?.data.canManage && canUseFeature(productLine, 'csvExport') && <button disabled={exporting} onClick={download} className="text-sm underline disabled:opacity-50">{exporting ? 'Exporting…' : 'Export private feedback'}</button>}
      </div>
      {exportError && <p role="alert" className="text-sm text-red-700">{exportError}</p>}
      {error && <p role="alert">Unable to load private feedback. Refresh to retry.</p>}
      {isLoading && <p role="status">Loading private feedback…</p>}
      {!error && !isLoading && (feedback.length === 0 ? (
        <div className="text-center py-16 text-slate-400">
          <p className="font-medium text-slate-600 mb-1">No saved feedback matches these filters</p>
          <p className="text-sm">Optional private feedback appears here at any rating. Everyone has the same opportunity to leave an honest public review.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-slate-500">{total} private responses</p>
          {feedback.map((f: any) => (
            <div key={f.id} className="bg-white rounded-xl p-4 shadow-card">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    {f.contactName && <span className="text-sm font-medium text-slate-800">{f.contactName}</span>}
                    <span className="text-xs bg-amber-50 text-amber-700 px-2 py-0.5 rounded-full font-medium">Private</span>
                    {f.rating && (
                      <span className="text-xs text-slate-500">{'★'.repeat(f.rating)}{'☆'.repeat(5 - f.rating)}</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">Follow-up: {f.status === 'in_progress' ? 'In progress' : f.status === 'resolved' ? 'Resolved' : 'New'} · {f.assignedUserId ? (data?.data.assignees.find(a => a.id === f.assignedUserId)?.email ?? 'Assigned teammate') : 'Unassigned'}</p>
                  <p className="text-xs text-slate-500">{f.source === 'native' && f.contactConsent ? 'Contact follow-up consent recorded' : 'No verified contact follow-up consent'}</p>
                  {f.contactEmail && <p className="text-xs text-slate-400">{f.contactEmail}</p>}
                  {f.message && <p className="text-sm text-slate-700 mt-2">{f.message}</p>}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-xs text-slate-400 whitespace-nowrap">
                    {new Date(f.receivedAt).toLocaleDateString()}
                  </span>

                </div>
              </div>
              {data?.data.canManage && <FeedbackFollowUp key={`${f.id}:${f.version}`} feedback={f} assignees={data.data.assignees} onSaved={() => mutate()} />}
            </div>
          ))}
        </div>
      ))}
      {(data?.data.pages ?? 0) > 1 && <div className="mt-4 flex items-center gap-4 text-sm"><button disabled={page === 1} onClick={() => setPage(p => p - 1)} className="underline disabled:opacity-40">Previous feedback</button><span>Page {page} of {data?.data.pages}</span><button disabled={page >= (data?.data.pages ?? 0)} onClick={() => setPage(p => p + 1)} className="underline disabled:opacity-40">Next feedback</button></div>}
    </>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

const PLATFORMS = ['All', 'Google', 'Yelp', 'Facebook'];
const RATINGS = ['All', '5', '4', '3', '2', '1'];
const STATUSES = ['All', 'New', 'Responded'];

type ActiveTab = 'reviews' | 'feedback';

export default function Reviews() {
  // CSV export is Pro (#157). The button used to render for Starter and 403.
  const { productLine } = useClient();
  const [activeTab, setActiveTab] = useState<ActiveTab>('reviews');
  const [locationId, setLocationId] = useState('');
  const { data: locationData } = useSWR<{ data: Array<{ id: string; name: string }> }>('/locations', fetcher);
  const [platform, setPlatform] = useState('All');
  const [rating, setRating] = useState('All');
  const [status, setStatus] = useState('All');
  const [sourceStatus, setSourceStatus] = useState('');
  const [search, setSearch] = useState('');
  const [trendRange, setTrendRange] = useState<TrendRange>(30);

  const filterKey=JSON.stringify([locationId,platform,rating,status,sourceStatus,search]);
  const [pagination,setPagination]=useState({key:'',page:1});
  const page=pagination.key===filterKey?pagination.page:1;
  const params = new URLSearchParams();
  params.set('page',String(page));
  if (locationId) params.set('locationId', locationId);
  if (platform !== 'All') params.set('platform', platform);
  if (rating !== 'All') params.set('rating', rating);
  if (status !== 'All') params.set('status', status.toLowerCase());
  if (sourceStatus) params.set('sourceStatus', sourceStatus);
  if (search) params.set('search', search);
  const queryString = params.toString();

  const { data, isLoading, error, mutate: mutateReviews } = useSWR<{ success: boolean; data: { reviews: Review[]; total: number; page: number; pages: number } }>(
    `/reviews${queryString ? `?${queryString}` : ''}`, fetcher,
  );
  const reviews = data?.data?.reviews ?? [];

  const { data: feedbackData } = useSWR<{ success: boolean; data: { feedback: any[]; total: number } }>('/reviews/feedback', fetcher);
  const feedbackTotal = feedbackData?.data?.total ?? 0;

  const { data: trendData } = useSWR<{ success: boolean; data: { volume: Array<{ date: string; [k: string]: string | number }>; sentiment: Array<{ date: string; avgRating: number | null }> } }>(
    `/analytics/reviews/trend?days=${trendRange}`, fetcher,
  );

  const volumeData = trendData?.data?.volume ?? [];
  const sentimentData = trendData?.data?.sentiment ?? [];
  const presentPlatforms = Array.from(new Set(volumeData.flatMap((d) => Object.keys(d).filter((k) => k !== 'date'))));

  const totalReviews = data?.data?.total ?? 0;
  // Every client gets an EMR sub-account at onboarding, but reviews only flow once they log
  // into the review portal and link their profiles. This banner is that handoff — it used to
  // be gated to operator admins, so normal clients were never told the account existed and
  // their Reviews page stayed empty forever.
  const hasFilters = !!locationId || platform !== 'All' || rating !== 'All' || status !== 'All' || sourceStatus !== '' || search.trim() !== '';
  const showEMRBanner = !error && !hasFilters && !isLoading && totalReviews === 0 && feedbackTotal === 0;

  return (
    <div className="space-y-6">
      {showEMRBanner && <EMRSetupBanner context="reviews" />}
      <ReviewSyncStatus locationId={locationId} />
      <div>
        <div className="flex items-center justify-between">
          <PageHeader title="Your review inbox" />
          <div className="flex gap-2">
            <SyncBLButton onSynced={() => void mutateReviews()} />
            {/* A plain navigation sends no Authorization header, and auth is a
                Bearer token held in memory — so this always 401'd. Rankings was
                fixed for this in 99c1ca6; Reviews was missed (issue #151). */}
            {canUseFeature(productLine, 'csvExport') && (
            <button
              onClick={async () => {
                const res = await apiFetch<never>('/analytics/export?type=reviews', {}, true);
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'reviews-export.csv';
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="whitespace-nowrap px-1.5 py-1 text-xs sm:px-4 sm:py-2 sm:text-sm font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors">
              Export CSV
            </button>
            )}

          </div>
        </div>
        <p className="text-sm text-slate-500 mt-1">Manage and monitor customer reviews across platforms</p>
      </div>

      {/* Hide empty charts until observations exist. */}
      {(volumeData.length > 0 || sentimentData.some(p => p.avgRating != null)) && <details className="workspace-secondary"><summary>Review trends</summary><div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-xl shadow-card p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-slate-900">Review Volume by Platform</h2>
            <div className="flex gap-1">
              {TREND_RANGES.map((r) => (
                <button key={r.value} onClick={() => setTrendRange(r.value)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors ${trendRange === r.value ? 'bg-brand-500 text-white' : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'}`}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          {volumeData.length === 0 ? (
            <div className="h-40 flex items-center justify-center text-sm text-slate-400">No data yet</div>
          ) : (
            <ResponsiveContainer width="100%" height={180}>
              <BarChart data={volumeData} margin={{ top: 2, right: 8, bottom: 2, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }}
                  tickFormatter={(v: string) => new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} />
                <YAxis tick={{ fontSize: 10, fill: '#9ca3af' }} width={24} allowDecimals={false} />
                <Tooltip labelFormatter={(label: string) => new Date(label).toLocaleDateString()} />
                <Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} />
                {presentPlatforms.map((p) => <Bar key={p} dataKey={p} stackId="a" fill={PLATFORM_COLORS[p] ?? '#94a3b8'} />)}
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
        <div className="bg-white rounded-xl shadow-card p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-4">Average Rating Over Time</h2>
          {sentimentData.length === 0 ? (
            <div className="h-40 flex items-center justify-center text-sm text-slate-400">No data yet</div>
          ) : (
            <ResponsiveContainer width="100%" height={180}>
              <LineChart data={sentimentData} margin={{ top: 2, right: 8, bottom: 2, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#9ca3af' }}
                  tickFormatter={(v: string) => new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} />
                <YAxis domain={[1, 5]} tick={{ fontSize: 10, fill: '#9ca3af' }} width={24} />
                <Tooltip formatter={(value: number) => [`${value} ★`, 'Avg Rating']}
                  labelFormatter={(label: string) => new Date(label).toLocaleDateString()} />
                <Line type="monotone" dataKey="avgRating" name="Avg Rating" stroke="#F59E0B" strokeWidth={2}
                  dot={{ r: 3, fill: '#F59E0B' }} activeDot={{ r: 5 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      </details>}

      {/* Tab bar */}
      <div className="flex gap-1 border-b border-slate-200">
        <button
          onClick={() => setActiveTab('reviews')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'reviews' ? 'border-brand-500 text-brand-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
        >
          Reviews
        </button>
        <button
          onClick={() => setActiveTab('feedback')}
          className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'feedback' ? 'border-brand-500 text-brand-600' : 'border-transparent text-slate-500 hover:text-slate-700'}`}
        >
          Private Feedback
          {feedbackTotal > 0 && (
            <span className="text-xs bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-medium">{feedbackTotal}</span>
          )}
        </button>
      </div>

      {activeTab === 'feedback' ? (
        <FeedbackTab />
      ) : (
        <>
          {/* Filter bar */}
          <div className="bg-white rounded-xl shadow-card p-4 flex flex-wrap gap-3 items-center">
            {(locationData?.data.length ?? 0) > 1 && <select aria-label="Review list location" value={locationId} onChange={e => setLocationId(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm"><option value="">All locations</option>{locationData?.data.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>}
            {locationId && <p className="w-full text-xs text-slate-500">Only the review list is filtered. Trends and private feedback cover all locations. Earlier unassigned reviews remain under All locations.</p>}
            <select aria-label="Review platform" value={platform} onChange={(e) => setPlatform(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500">
              {PLATFORMS.map((p) => <option key={p}>{p}</option>)}
            </select>
            <select aria-label="Review rating" value={rating} onChange={(e) => setRating(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500">
              {RATINGS.map((r) => <option key={r} value={r}>{r === 'All' ? 'All ratings' : `${r}★`}</option>)}
            </select>
            <select aria-label="Review status" value={status} onChange={(e) => setStatus(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500">
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
            <select aria-label="Review source presence" value={sourceStatus} onChange={e => setSourceStatus(e.target.value)} className="border border-slate-300 rounded-lg px-3 py-2 text-sm"><option value="">All source states</option><option value="live">Provider reports live</option><option value="removed">Reported removed</option><option value="restored">Restored</option><option value="unknown">Presence unverified</option></select>
            <input aria-label="Search reviews" type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search reviews..."
              className="flex-1 min-w-[160px] border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
            <p className="w-full text-xs text-slate-500">Source state comes from your review provider. “Live” may include sources that are not checked for removals. Current totals and trends exclude reported removals; the inbox and exports retain them.</p>
          </div>

          {error && <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">Failed to load reviews. Please refresh.</div>}

          {isLoading ? (
            <div className="grid gap-4">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="bg-white rounded-xl shadow-card p-5 animate-pulse">
                  <div className="flex gap-3 mb-3">
                    <div className="w-9 h-9 bg-slate-100 rounded-full" />
                    <div className="flex-1 space-y-2"><div className="h-4 bg-slate-100 rounded w-32" /><div className="h-3 bg-slate-100 rounded w-20" /></div>
                  </div>
                  <div className="space-y-2"><div className="h-3 bg-slate-100 rounded w-full" /><div className="h-3 bg-slate-100 rounded w-4/5" /></div>
                </div>
              ))}
            </div>
          ) : error ? null : reviews.length === 0 ? (
            <div className="bg-white rounded-xl shadow-card p-12 text-center">
              <EmptyState title={hasFilters ? 'No reviews match these filters' : 'No review data yet'} description={hasFilters ? 'Try another platform or rating, or clear your search.' : 'Reviews appear after your review source synchronizes. Check your connection if you already have reviews on Google.'} action={hasFilters ? <button className="workspace-button workspace-button-secondary" onClick={() => { setPlatform('All'); setRating('All'); setStatus('All'); setSourceStatus(''); setSearch(''); }}>Clear filters</button> : undefined} />
            </div>
          ) : (
            <div className="grid gap-4">
              {reviews.map((review) => <ReviewCard key={review.id} review={review} onReplyPosted={() => void mutateReviews()} />)}
            </div>
          )}
          {(data?.data.pages??0)>1&&<nav aria-label="Review pages" className="flex gap-4 items-center text-sm"><button disabled={page===1} onClick={()=>setPagination({key:filterKey,page:page-1})}>Previous reviews</button><span>Page {page} of {data?.data.pages} · {totalReviews} matching reviews</span><button disabled={page>=(data?.data.pages??0)} onClick={()=>setPagination({key:filterKey,page:page+1})}>Next reviews</button></nav>}
        </>
      )}
    </div>
  );
}

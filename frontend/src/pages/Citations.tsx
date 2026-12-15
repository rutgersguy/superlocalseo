import { useState } from 'react';
import ListingDetailsConfirmation from '../components/ListingDetailsConfirmation';
import useSWR from 'swr';
import { Link } from 'react-router-dom';
import { useClient } from '../hooks/useClient';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts';
import { fetcher } from '../services/api';
import UnauditedDirectories from '../components/UnauditedDirectories';


// ─── Types ────────────────────────────────────────────────────────────────────

interface NapDetail {
  nameMatch: boolean | null;
  addressMatch: boolean | null;
  phoneMatch: boolean | null;
  listedName: string | null;
  listedAddress: string | null;
  listedPhone: string | null;
}

type VerificationStatus = 'listed' | 'not_found' | 'unverified';

interface Directory {
  id: string;
  name: string;
  locationName?: string;
  pulledAt?: string;
  /** Legacy boolean, kept for older payloads. verificationStatus is the truth. */
  listed: boolean;
  verificationStatus?: VerificationStatus;
  unverifiedReason?: string | null;
  claimedAt?: string | null;
  napMatch: boolean | null;
  napDetail?: NapDetail;
}

interface CitationsResponse {
  success: boolean;
  data: {
    directories: Directory[];
    totalDirectories: number;
    listedCount: number;
    notFoundCount?: number;
    unverifiedCount?: number;
    /** Directories that produced a definite answer — the honest denominator. */
    checkedCount?: number;
    napAccuratePercent: number | null;
    /** ISO timestamp of the newest snapshot, or null if there is no data at all. */
    lastPulledAt: string | null;
  };
}

interface TrendPoint {
  date: string;
  listedCount: number;
  totalCount: number;
  completeness: number | null;
}

interface TrendResponse {
  success: boolean;
  data: { history: TrendPoint[] };
}

type TrendDays = 30 | 90;
type CitationsTab = 'directories' | 'submissions';

const TREND_RANGES: { label: string; value: TrendDays }[] = [
  { label: '30d', value: 30 },
  { label: '90d', value: 90 },
];

interface SubmissionRow {
  id: string;
  locationId: string;
  directory: string;
  status: 'pending' | 'submitted' | 'live' | 'rejected' | 'duplicate';
  listingUrl: string | null;
  rejectionReason: string | null;
  submittedAt: string;
  liveAt: string | null;
}
interface SubmissionsResponse { success: boolean; data: { submissions: SubmissionRow[] }; }


const DIRECTORY_NAMES: Record<string, string> = {
  google:        'Google Business Profile',
  bing:          'Bing Places',
  apple:         'Apple Maps',
  yelp:          'Yelp',
  facebook:      'Facebook',
  bbb:           'Better Business Bureau',
  yellowpages:   'Yellow Pages',
  foursquare:    'Foursquare',
  nextdoor:      'Nextdoor',
  manta:         'Manta',
  merchantcircle:'Merchant Circle',
  trustpilot:    'Trustpilot',
  linkedin:      'LinkedIn',
  tripadvisor:   'TripAdvisor',
  angi:          'Angi',
  houzz:         'Houzz',
  thumbtack:     'Thumbtack',
  porch:         'Porch',
  homeadvisor:   'HomeAdvisor',
  bark:          'Bark',
  healthgrades:  'Healthgrades',
  zocdoc:        'ZocDoc',
  webmd:         'WebMD',
  vitals:        'Vitals',
  ratemds:       'RateMDs',
  avvo:          'Avvo',
  justia:        'Justia',
  findlaw:       'FindLaw',
  lawyers:       'Lawyers.com',
  opentable:     'OpenTable',
  zomato:        'Zomato',
  happycow:      'HappyCow',
  vagaro:        'Vagaro',
  mindbody:      'Mindbody',
  styleseat:     'StyleSeat',
  repairpal:     'RepairPal',
  carwise:       'CarWise',
  expertise:     'Expertise.com',
  zoominfo:      'ZoomInfo',
  zillow:        'Zillow',
  realtor:       'Realtor.com',
  trulia:        'Trulia',
};

function directoryDisplayName(key: string): string {
  return DIRECTORY_NAMES[key.toLowerCase()] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

const DIRECTORY_PRIORITY: Record<string, number> = {
  google: 0, yelp: 1, facebook: 2, bing: 3, apple: 4,
  yellowpages: 5, bbb: 6, foursquare: 7, nextdoor: 8, trustpilot: 9,
  linkedin: 10, manta: 11, merchantcircle: 12,
  tripadvisor: 13, houzz: 14, angi: 15, thumbtack: 16, homeadvisor: 17,
  porch: 18, bark: 19, healthgrades: 20, zocdoc: 21, webmd: 22,
  avvo: 23, justia: 24, findlaw: 25, zillow: 26,
};

function sortDirectories<T extends { name: string }>(dirs: T[]): T[] {
  return [...dirs].sort((a, b) => {
    const pa = DIRECTORY_PRIORITY[a.name.toLowerCase()] ?? 999;
    const pb = DIRECTORY_PRIORITY[b.name.toLowerCase()] ?? 999;
    if (pa !== pb) return pa - pb;
    return a.name.localeCompare(b.name);
  });
}

const STATUS_COLORS: Record<string, string> = {
  pending: 'bg-gray-100 text-gray-600',
  submitted: 'bg-blue-100 text-blue-700',
  live: 'bg-green-100 text-green-700',
  rejected: 'bg-red-100 text-red-600',
  duplicate: 'bg-yellow-100 text-yellow-700',
};


// ─── Icon helpers ─────────────────────────────────────────────────────────────

function CheckIcon() {
  return (
    <svg className="w-5 h-5 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg className="w-5 h-5 text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

function SmallCheckIcon() {
  return (
    <svg className="w-4 h-4 text-green-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    </svg>
  );
}

function SmallXIcon() {
  return (
    <svg className="w-4 h-4 text-red-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

/**
 * "We could not determine this" — deliberately grey, never red.
 *
 * A directory we failed to check is our limitation, not the customer's problem,
 * and colouring it as a failure would push them to fix something that may not
 * be broken.
 */
function QuestionIcon() {
  return (
    <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
        d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

/** A field we could not read. Distinct from "matches" — see SmallCheckIcon. */
function SmallDashIcon() {
  return (
    <svg className="w-4 h-4 text-gray-300 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14" />
    </svg>
  );
}

/**
 * The directory's state, tolerating payloads that predate verificationStatus.
 *
 * Older snapshots only carried a boolean, so they can only be listed/not_found.
 */
function statusOf(dir: Directory): VerificationStatus {
  return dir.verificationStatus ?? (dir.listed ? 'listed' : 'not_found');
}


function hasNapError(dir: Directory): boolean {
  if (statusOf(dir) !== 'listed') return false;
  const d = dir.napDetail;
  if (!d) return false;
  return d.nameMatch === false || d.addressMatch === false || d.phoneMatch === false;
}

// ─── Main component ───────────────────────────────────────────────────────────

/**
 * How stale the citation data is.
 *
 * The scan runs monthly (first day, 07:00 UTC), so anything past 35 days means the
 * pull is failing.
 * That state used to be invisible: the page rendered whatever was in the table as
 * if it were current, so when BrightLocal's Data API began returning 401 for every
 * request, clients kept seeing listing status that was months old with no
 * indication anything was wrong (issue #149).
 */
const STALE_AFTER_DAYS = 35;

function FreshnessNotice({ lastPulledAt }: { lastPulledAt: string | null }) {
  if (!lastPulledAt) {
    return (
      <span className="text-sm text-gray-500">
        No scan results yet. Initial scans start after location setup; paid Pro listings are checked monthly.
      </span>
    );
  }

  const pulled = new Date(lastPulledAt);
  const ageDays = (Date.now() - pulled.getTime()) / 86_400_000;
  const when = pulled.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

  if (ageDays <= STALE_AFTER_DAYS) {
    return <span className="text-sm text-gray-500">Last scanned {when}</span>;
  }

  return (
    <span className="text-sm font-medium text-amber-700" title={`Last successful scan: ${pulled.toISOString()}`}>
      ⚠ Last scanned {when} ({Math.floor(ageDays)} days ago) — this data may be out of date
    </span>
  );
}

export default function Citations() {
  const { client } = useClient();
  const isTrial = client?.billing.status === 'trialing';
  const [showTrend, setShowTrend] = useState(false);
  const [trendDays, setTrendDays] = useState<TrendDays>(90);
  const [expandedDir, setExpandedDir] = useState<string | null>(null);
  const [showErrorsOnly, setShowErrorsOnly] = useState(false);
  const [activeTab, setActiveTab] = useState<CitationsTab>('directories');

  const { data, isLoading, error } = useSWR<CitationsResponse>('/citations', fetcher);
  const { data: trendData, isLoading: trendLoading } = useSWR<TrendResponse>(
    showTrend && activeTab === 'directories' ? `/citations/history?days=${trendDays}` : null,
    fetcher,
  );
  const { data: submissionsData } = useSWR<SubmissionsResponse>('/citations/submissions', fetcher);

  const summary = data?.data;
  const directories = summary?.directories ?? [];
  const trendSeries = trendData?.data?.history ?? [];
  const submissions = submissionsData?.data?.submissions ?? [];

  const napErrorCount = directories.filter(hasNapError).length;

  const filteredDirs = sortDirectories(
    showErrorsOnly
      ? directories.filter((dir) => {
          // Only genuine problems. An `unverified` directory is our gap, not the
          // customer's — putting it in the fix-list sends them chasing something
          // that may be perfectly fine.
          const status = statusOf(dir);
          if (status === 'unverified') return false;
          if (status === 'not_found') return true;
          if (!dir.napDetail) return false;
          return hasNapError(dir);
        })
      : directories,
  );

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Business listings</h1>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => setShowErrorsOnly((v) => !v)}
              className={`whitespace-nowrap px-1.5 py-1 text-xs sm:px-4 sm:py-2 sm:text-sm font-medium rounded-lg border transition-colors ${
                showErrorsOnly ? 'bg-brand-500 text-white border-brand-500' : 'text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Show differences only
            </button>
          </div>
        </div>
        <p className="text-sm text-gray-500 mt-1">Business listing status across online directories</p>
        {napErrorCount > 0 && (
          <p className="text-sm text-red-600 font-medium mt-1">
            {napErrorCount} citation{napErrorCount !== 1 ? 's' : ''} have NAP differences
          </p>
        )}
      </div>

      {isTrial && <section aria-label="Listing submissions after your trial" className="rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-slate-700">
        <h2 className="font-semibold text-slate-900">Turn these insights into stronger business listings</h2>
        <p className="mt-1">Your Pro trial includes listing scans and audit results. Directory submissions use paid provider credits and become available after you subscribe and confirm your business details. Submission review is separate from scan access.</p>
        <p className="mt-2">Monthly checks then help spot new gaps and outdated details, so you can keep your business information consistent.</p>
        <Link to="/billing?subscribe=1" className="mt-3 inline-block font-semibold text-brand-700 underline">View plans</Link>
      </section>}

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          Failed to load citation data. Please refresh.
        </div>
      )}

      <ListingDetailsConfirmation />

      {/* Tab bar */}
      <div className="flex gap-1 border-b border-gray-200">
        <button onClick={() => setActiveTab('directories')}
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'directories' ? 'border-brand-500 text-brand-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
          Directories
        </button>
        <button onClick={() => setActiveTab('submissions')}
          className={`flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'submissions' ? 'border-brand-500 text-brand-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
          Submissions
          {submissions.length > 0 && <span className="text-xs bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full">{submissions.length}</span>}
        </button>
      </div>

      {activeTab === 'submissions' ? (
        submissions.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-12 text-center">
            <p className="text-gray-400 text-sm mb-4">No submissions yet.</p>
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100">
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Directory</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Submitted</th>
                  <th className="px-6 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Live</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {submissions.map((s) => (
                  <tr key={s.id}>
                    <td className="px-6 py-3 font-medium text-gray-900">
                      {s.directory}
                      {s.listingUrl && <a href={s.listingUrl} target="_blank" rel="noopener noreferrer" className="ml-2 text-xs text-blue-500 hover:underline">↗</a>}
                    </td>
                    <td className="px-6 py-3">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${STATUS_COLORS[s.status] ?? 'bg-gray-100 text-gray-600'}`}>
                        {s.status}
                      </span>
                      {s.rejectionReason && <span className="ml-2 text-xs text-red-500">{s.rejectionReason}</span>}
                    </td>
                    <td className="px-6 py-3 text-gray-500 text-xs">{new Date(s.submittedAt).toLocaleDateString()}</td>
                    <td className="px-6 py-3 text-gray-500 text-xs">{s.liveAt ? new Date(s.liveAt).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (<>

      {/* Summary bar */}
      {isLoading ? (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 animate-pulse">
          <div className="h-5 bg-gray-200 rounded w-72" />
        </div>
      ) : summary ? (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-6 py-4 flex flex-wrap gap-6 items-center">
          <div>
            <span className="text-2xl font-bold text-gray-900">{summary.listedCount}</span>
            {/*
              Denominator is what we actually CHECKED, not every directory we
              know about. Dividing by the full list silently counts our own
              blind spots as the customer's missing listings.
            */}
            <span className="text-sm text-gray-500">
              {' '}listed / {summary.checkedCount ?? summary.totalDirectories} checked
            </span>
            {!!summary.unverifiedCount && (
              <span className="text-sm text-gray-400">
                {' '}· {summary.unverifiedCount} couldn't be checked
              </span>
            )}
          </div>
          <div className="h-6 w-px bg-gray-200" />
          <div>
            <span className="text-sm text-gray-600">Exact NAP match: </span>
            <span
              className={`text-sm font-semibold ${
                (summary.napAccuratePercent ?? -1) >= 80 ? 'text-green-600' :
                (summary.napAccuratePercent ?? -1) >= 50 ? 'text-yellow-600' : 'text-red-600'
              }`}
            >
              {summary.napAccuratePercent == null ? 'Not checked' : `${summary.napAccuratePercent}%`}
            </span>
          </div>
          <div className="h-6 w-px bg-gray-200" />
          <FreshnessNotice lastPulledAt={summary.lastPulledAt ?? null} />
        </div>
      ) : null}

      {/* Directory grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="bg-white rounded-xl border border-gray-100 shadow-sm p-5 animate-pulse">
              <div className="h-4 bg-gray-200 rounded w-32 mb-3" />
              <div className="flex gap-4">
                <div className="h-3 bg-gray-200 rounded w-20" />
                <div className="h-3 bg-gray-200 rounded w-24" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredDirs.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-12 text-center">
          <p className="text-gray-400 text-sm">
            {showErrorsOnly ? 'No NAP differences found.' : 'No directory data available yet.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredDirs.map((dir) => {
            const isExpanded = expandedDir === dir.id;
            const d = dir.napDetail;
            const status = statusOf(dir);
            const hasDetail = d && (d.nameMatch !== null || d.addressMatch !== null || d.phoneMatch !== null);

            return (
              <div
                key={dir.id ?? dir.name}
                className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden"
              >
                <div
                  className={`p-5 ${hasDetail ? 'cursor-pointer hover:bg-gray-50' : ''}`}
                  onClick={() => {
                    if (hasDetail) setExpandedDir(isExpanded ? null : dir.id);
                  }}
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-gray-900 text-sm">{directoryDisplayName(dir.name)}</h3>
                    {hasDetail && (
                      <span className="text-gray-400 text-xs">{isExpanded ? '▲' : '▼'}</span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">{dir.locationName}{dir.pulledAt ? ` · Checked ${new Date(dir.pulledAt).toLocaleDateString()}` : ''}</p>
                  <div className="flex gap-6 mt-3">
                    <div className="flex items-center gap-1.5">
                      {status === 'listed' ? <CheckIcon /> : status === 'not_found' ? <XIcon /> : <QuestionIcon />}
                      <span
                        className={`text-xs font-medium ${
                          status === 'listed' ? 'text-green-600'
                            : status === 'not_found' ? 'text-red-500'
                            : 'text-gray-500'
                        }`}
                      >
                        {status === 'listed' ? 'Listed' : status === 'not_found' ? 'Not listed' : "Couldn't check"}
                      </span>
                    </div>
                    {status === 'listed' && dir.napMatch !== null && (
                      <div className="flex items-center gap-1.5">
                        {dir.napMatch ? <CheckIcon /> : <XIcon />}
                        <span className={`text-xs font-medium ${dir.napMatch ? 'text-green-600' : 'text-red-500'}`}>
                          NAP {dir.napMatch ? 'match' : 'mismatch'}
                        </span>
                      </div>
                    )}
                    {status === 'listed' && dir.napMatch === null && (
                      <span className="text-xs text-gray-400">Listing found — details not readable</span>
                    )}
                  </div>
                </div>

                {isExpanded && hasDetail && d && (
                  <div className="border-t border-gray-100 px-5 py-3 bg-gray-50 space-y-2">
                    <div className="flex items-center gap-2">
                      {d.nameMatch === false ? <SmallXIcon /> : d.nameMatch === true ? <SmallCheckIcon /> : <SmallDashIcon />}
                      <span className="text-xs text-gray-600 font-medium w-14">Name</span>
                      {d.nameMatch === false && d.listedName && (
                        <span className="text-xs text-red-600 truncate">{d.listedName}</span>
                      )}
                      {d.nameMatch === true && (
                        <span className="text-xs text-gray-400">matches</span>
                      )}
                      {d.nameMatch === null && (
                        <span className="text-xs text-gray-400">not checked</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {d.addressMatch === false ? <SmallXIcon /> : d.addressMatch === true ? <SmallCheckIcon /> : <SmallDashIcon />}
                      <span className="text-xs text-gray-600 font-medium w-14">Address</span>
                      {d.addressMatch === false && d.listedAddress && (
                        <span className="text-xs text-red-600 truncate">{d.listedAddress}</span>
                      )}
                      {d.addressMatch === true && (
                        <span className="text-xs text-gray-400">matches</span>
                      )}
                      {d.addressMatch === null && (
                        <span className="text-xs text-gray-400">not checked</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {d.phoneMatch === false ? <SmallXIcon /> : d.phoneMatch === true ? <SmallCheckIcon /> : <SmallDashIcon />}
                      <span className="text-xs text-gray-600 font-medium w-14">Phone</span>
                      {d.phoneMatch === false && d.listedPhone && (
                        <span className="text-xs text-red-600 truncate">{d.listedPhone}</span>
                      )}
                      {d.phoneMatch === true && (
                        <span className="text-xs text-gray-400">matches</span>
                      )}
                      {d.phoneMatch === null && (
                        <span className="text-xs text-gray-400">not checked</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* Apple Maps and Bing Places cannot be audited by any search-based
          method — we link the customer to the self-serve portals instead (#173). */}
      <UnauditedDirectories />

      <details open={showTrend} onToggle={e => setShowTrend(e.currentTarget.open)} className="bg-white border border-gray-200 rounded-xl shadow-sm p-5">
        <summary className="cursor-pointer text-sm font-semibold text-gray-900">Listing coverage history</summary>
        {showTrend && <div className="mt-4">
        <p className="mb-4 text-sm text-gray-600">The percentage of checked directory entries where a listing was found. Entries we could not verify are excluded. The directories checked can change between scans, so use the listing cards above to see what needs attention.</p>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-medium text-gray-700">Listings found across scans</h2>
          <div className="flex gap-1">
            {TREND_RANGES.map((r) => (
              <button
                key={r.value}
                onClick={() => setTrendDays(r.value)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                  trendDays === r.value ? 'bg-brand-500 text-white' : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
        {trendLoading ? (
          <div className="h-48 bg-gray-50 rounded-lg animate-pulse" />
        ) : trendSeries.length === 0 ? (
          <div className="h-48 flex items-center justify-center text-gray-400 text-sm">
            History will appear after your first completed listing check.
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={trendSeries} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis
                dataKey="date"
                tick={{ fontSize: 11, fill: '#6b7280' }}
                tickFormatter={(v: string) => {
                  const d = new Date(v);
                  return `${d.getMonth() + 1}/${d.getDate()}`;
                }}
              />
              <YAxis
                domain={[0, 100]}
                tick={{ fontSize: 11, fill: '#6b7280' }}
                tickFormatter={(v: number) => `${v}%`}
                width={40}
              />
              <Tooltip
                formatter={(value: number) => [`${value}%`, 'Listings found']}
                labelFormatter={(label: string) => label}
              />
              <Line
                type="monotone"
                dataKey="completeness"
                stroke="#1b4339"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
        </div>}
      </details>

      </>)}
      <details className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700">
        <summary className="cursor-pointer font-semibold text-slate-900">How listing submissions and monthly checks work</summary>
        <p className="mt-1">Paid Pro locations are checked on the first day of each month at 07:00 UTC. Accurate listings are left alone; missing listings or differences are flagged for review.</p>
        <p className="mt-2">Each paid location includes one initial allocation of up to 15 submission credits, after payment and confirmation of business details. Credits do not refill monthly. Further paid submissions require a separately approved and paid add-on; we will not automatically purchase repeat submissions.</p>
      </details>
    </div>
  );
}

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { config } from '../config';
import { DIRECTORIES } from '../config/directories.config';
import type { CbLookupResult } from './brightlocal.service';
import { directoryDomain, submissionDomains } from './citation_submission.service';

export interface ListingScanEvidence {
  id: string; directory: string; pulled_at: string | Date; verification_status: string;
  listing_url: string | null; nap_name_match: boolean | null; nap_address_match: boolean | null; nap_phone_match: boolean | null;
  listed_name: string | null; listed_address: string | null; listed_phone: string | null;
}
export interface ListingCandidate { domain: string; action: 'correct'; scanId: string; differences: string[] }
export interface ListingEvidence { candidates: ListingCandidate[]; issues: Array<{ domain: string; reason: string }> }
const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const phone = (value: string) => value.replace(/\D/g, '').slice(-10);
function profile(value: string | null): string {
  try { const url = new URL(value ?? ''); return `${url.hostname.toLowerCase().replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}${url.search}`; } catch { return ''; }
}
function belongsToDirectory(value: string | null, domain: string): boolean {
  try { const url = new URL(value ?? ''); return ['http:', 'https:'].includes(url.protocol) && (url.hostname === domain || url.hostname.endsWith(`.${domain}`)); } catch { return false; }
}

/** Search absence is not proof of a missing listing. Only corroborated readable
 * corrections reach the agent; unknowns are explicit operator work. */
export function assessListingEvidence(lookup: CbLookupResult, scans: ListingScanEvidence[], industry: string | null, now = new Date()): ListingEvidence {
  const result: ListingEvidence = { candidates: [], issues: [] };
  const allowed = new Set(submissionDomains(industry));
  const available = [...new Set(lookup.availableCitations.map(directoryDomain))].filter(domain => allowed.has(domain));
  const snapshots = new Map(scans.map(scan => [directoryDomain(DIRECTORIES[scan.directory]?.domain ?? scan.directory), scan]));
  for (const domain of available) {
    const scan = snapshots.get(domain);
    const found = lookup.citations.filter(citation => directoryDomain(citation.domain) === domain);
    const issue = (reason: string) => result.issues.push({ domain, reason });
    const scannedAt = scan ? new Date(scan.pulled_at).getTime() : NaN;
    if (!scan || !Number.isFinite(scannedAt) || now.getTime() - scannedAt > 35 * 86400000 || scannedAt > now.getTime()) { issue('scan_missing_or_stale'); continue; }
    if (scan.verification_status !== 'listed') { issue(scan.verification_status === 'not_found' ? 'absence_is_not_proof' : 'unreadable_listing'); continue; }
    const matches = [scan.nap_name_match, scan.nap_address_match, scan.nap_phone_match];
    if (matches.some(value => typeof value !== 'boolean') || !scan.listed_name || !scan.listed_address || !scan.listed_phone) { issue('unreadable_listing'); continue; }
    if (found.length !== 1 || !belongsToDirectory(scan.listing_url, domain) || !belongsToDirectory(found[0].profileUrl, domain) || !profile(scan.listing_url) || profile(scan.listing_url) !== profile(found[0].profileUrl)) { issue('lookup_scan_conflict'); continue; }
    const nap = found[0].nap;
    if (!nap.name?.trim() || !nap.address?.trim() || !nap.phone || normalize(nap.name) !== normalize(scan.listed_name) || normalize(nap.address) !== normalize(scan.listed_address) || phone(nap.phone).length !== 10 || phone(nap.phone) !== phone(scan.listed_phone)) { issue('unreadable_or_conflicting_nap'); continue; }
    if (matches.every(Boolean)) continue;
    result.candidates.push({ domain, action: 'correct', scanId: scan.id, differences: ['name', 'address', 'phone'].filter((_, index) => matches[index] === false) });
  }
  if (!available.length) result.issues.push({ domain: '', reason: 'no_relevant_available_directories' });
  if (!result.candidates.length && !result.issues.length) result.issues.push({ domain: '', reason: 'no_listing_changes_needed' });
  return result;
}

export const listingAgentDecisionSchema = z.object({
  decision: z.enum(['submit', 'review']),
  domains: z.array(z.string()).max(15),
  reason: z.enum(['corroborated_corrections', 'insufficient_evidence', 'no_clear_choice']),
}).strict();
export type ListingAgentDecision = z.infer<typeof listingAgentDecisionSchema>;
export const LISTING_AGENT_MODEL = 'claude-haiku-4-5-20251001';

export async function decideListingDirectories(evidence: ListingEvidence): Promise<ListingAgentDecision> {
  if (!config.anthropic.apiKey) throw new Error('Listing decision agent is unavailable');
  const client = new Anthropic({ apiKey: config.anthropic.apiKey, maxRetries: 0, timeout: 30000 });
  // Only registry domains and evidence flags leave the service. No names,
  // addresses, phone numbers, URLs, tokens or free-form customer/provider text.
  const response = await client.messages.create({
    model: LISTING_AGENT_MODEL, max_tokens: 600,
    system: 'Choose the initial listing correction order from server-verified evidence. Return JSON only: {"decision":"submit"|"review","domains":string[],"reason":"corroborated_corrections"|"insufficient_evidence"|"no_clear_choice"}. Choose only supplied candidates, maximum 15. Do not fill unused capacity. Any issues or uncertainty require review and an empty domains array. No tools, payments, or eligibility overrides are available to you.',
    messages: [{ role: 'user', content: JSON.stringify({ candidates: evidence.candidates.map(({ domain, action, differences }) => ({ domain, action, differences })), issues: evidence.issues }) }],
  });
  const text = response.content.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join('');
  return listingAgentDecisionSchema.parse(JSON.parse(text));
}

export function validateListingDecision(decision: ListingAgentDecision, evidence: ListingEvidence): boolean {
  const candidateDomains = new Set(evidence.candidates.map(candidate => candidate.domain));
  return decision.decision === 'submit' && decision.reason === 'corroborated_corrections' && !evidence.issues.length
    && decision.domains.length > 0 && decision.domains.length <= 15 && new Set(decision.domains).size === decision.domains.length
    && decision.domains.every(domain => candidateDomains.has(domain));
}

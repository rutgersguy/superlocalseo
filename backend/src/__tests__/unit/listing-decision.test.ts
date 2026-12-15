import { assessListingEvidence, validateListingDecision, ListingScanEvidence } from '../../services/listing_decision.service';
import type { CbLookupResult } from '../../services/brightlocal.service';
jest.mock('../../db/connection', () => ({ db: {} }));
jest.mock('../../services/stripe.service', () => ({ stripe: {} }));

const now = new Date('2026-12-15T12:00:00Z');
const scan: ListingScanEvidence = { id: 'scan-1', directory: 'yelp', pulled_at: now, verification_status: 'listed', listing_url: 'https://yelp.com/biz/fixture', nap_name_match: false, nap_address_match: true, nap_phone_match: true, listed_name: 'Old Name', listed_address: '10 Main St', listed_phone: '(303) 555-0110' };
const lookup: CbLookupResult = { lookupStatus: 'complete', lookupCompletedAt: now.toISOString(), availableCitations: ['yelp.com'], citations: [{ domain: 'yelp.com', profileUrl: 'https://www.yelp.com/biz/fixture/', nap: { name: 'Old Name', address: '10 Main St', phone: '3035550110' } }] };

describe('bounded listing decision evidence', () => {
  it('selects only corroborated readable corrections', () => {
    expect(assessListingEvidence(lookup, [scan], 'Personal Training', now)).toEqual({ candidates: [{ domain: 'yelp.com', action: 'correct', scanId: 'scan-1', differences: ['name'] }], issues: [] });
  });
  it('leaves correct listings alone', () => {
    const evidence = assessListingEvidence(lookup, [{ ...scan, nap_name_match: true }], 'Personal Training', now);
    expect(evidence.candidates).toEqual([]); expect(evidence.issues[0].reason).toBe('no_listing_changes_needed');
  });
  it.each([
    { verification_status: 'not_found' }, { verification_status: 'unverified' }, { nap_phone_match: null },
    { listed_phone: null }, { listing_url: 'https://yelp.com/biz/someone-else' }, { pulled_at: '2026-10-01' },
    { pulled_at: '2027-01-01' }, { pulled_at: 'invalid' },
  ])('does not infer a need from incomplete scan %j', override => {
    const evidence = assessListingEvidence(lookup, [{ ...scan, ...override }], 'Personal Training', now);
    expect(evidence.candidates).toHaveLength(0); expect(evidence.issues).toHaveLength(1);
  });
  it('rejects unknown NAP and duplicate or different lookup profiles', () => {
    for (const citations of [[], [...lookup.citations, ...lookup.citations], [{ ...lookup.citations[0], nap: {} }], [{ ...lookup.citations[0], nap: { ...lookup.citations[0].nap, phone: '3035550999' } }]]) {
      expect(assessListingEvidence({ ...lookup, citations }, [scan], 'Personal Training', now).candidates).toHaveLength(0);
    }
  });
  it('never pads the order with irrelevant or unavailable directories', () => {
    const irrelevant = assessListingEvidence({ ...lookup, availableCitations: ['healthgrades.com'] }, [scan], 'Personal Training', now);
    expect(irrelevant.candidates).toEqual([]);
    expect(assessListingEvidence({ ...lookup, availableCitations: [] }, [scan], 'Personal Training', now).candidates).toEqual([]);
  });
  it('cannot let model output override evidence, duplicate domains or package allowance', () => {
    const evidence = assessListingEvidence(lookup, [scan], 'Personal Training', now);
    const decision = { decision: 'submit' as const, reason: 'corroborated_corrections' as const, domains: ['yelp.com'] };
    expect(validateListingDecision(decision, evidence)).toBe(true);
    expect(validateListingDecision({ ...decision, domains: ['healthgrades.com'] }, evidence)).toBe(false);
    expect(validateListingDecision({ ...decision, domains: ['yelp.com', 'yelp.com'] }, evidence)).toBe(false);
    expect(validateListingDecision({ ...decision, domains: Array(16).fill('yelp.com') }, evidence)).toBe(false);
    expect(validateListingDecision(decision, { ...evidence, issues: [{ domain: 'yelp.com', reason: 'unreadable_listing' }] })).toBe(false);
  });
});

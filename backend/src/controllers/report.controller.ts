import { csvCell } from '../utils/csv';
import { napVerdict } from '../services/measurement.service';
import {z} from 'zod';
import fs from 'fs';
import { Request, Response, NextFunction } from 'express';
import { db } from '../db/connection';
import { reportsQueue } from '../jobs/queue';
import { ok, notFound, err } from '../utils/response';

// ─── list ──────────────────────────────────────────────────────────────────────

export async function list(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await db('reports')
      .where('client_id', req.clientId)
      .select(
        'id',
        'period_month as periodMonth',
        'period_year as periodYear',
        'status',
        'email_status as emailStatus',
        'email_provider_id as emailProviderId',
        'file_path as filePath',
        'generation_started_at as generationStartedAt',
        'generated_at as generatedAt',
        'sent_at as sentAt',
        'email_recipient as emailRecipient',
      )
      .orderBy('period_year', 'desc')
      .orderBy('period_month', 'desc') as Array<{
      id: string;
      periodMonth: number;
      periodYear: number;
      status: string;
      generatedAt: string | null;
      sentAt: string | null;
      emailRecipient: string | null;
    }>;

    ok(res, rows.map((row:any)=>({...row,filePath:undefined,available:!!row.filePath,stalled:row.status==='generating'&&row.generationStartedAt&&Date.now()-new Date(row.generationStartedAt).getTime()>15*60000})));
  } catch (e) {
    next(e);
  }
}

// ─── download ─────────────────────────────────────────────────────────────────

export async function download(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;

    const report = await db('reports')
      .where({ id })
      .first() as {
      id: string;
      client_id: string;
      file_path: string | null;
      status: string;
      period_month: number;
      period_year: number;
    } | undefined;

    if (!report) {
      notFound(res, 'Report not found');
      return;
    }

    if (report.client_id !== req.clientId) {
      notFound(res, 'Report not found');
      return;
    }

    if (!report.file_path) {
      err(res, 'Report file is not yet available', 422);
      return;
    }

    // Check file exists
    try {
      await fs.promises.access(report.file_path, fs.constants.R_OK);
    } catch {
      notFound(res, 'Report file not found on disk');
      return;
    }

    const monthStr = String(report.period_month).padStart(2, '0');
    const filename = `SEO-Report-${report.period_year}-${monthStr}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const stream = fs.createReadStream(report.file_path);
    stream.on('error', (streamErr) => {
      if (!res.headersSent) {
        next(streamErr);
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  } catch (e) {
    next(e);
  }
}

// ─── view (inline) ───────────────────────────────────────────────────────────

export async function view(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;

    const report = await db('reports')
      .where({ id })
      .first() as {
      id: string;
      client_id: string;
      file_path: string | null;
      status: string;
      period_month: number;
      period_year: number;
    } | undefined;

    if (!report) {
      notFound(res, 'Report not found');
      return;
    }

    if (report.client_id !== req.clientId) {
      notFound(res, 'Report not found');
      return;
    }

    if (!report.file_path) {
      err(res, 'Report file is not yet available', 422);
      return;
    }

    // Check file exists
    try {
      await fs.promises.access(report.file_path, fs.constants.R_OK);
    } catch {
      notFound(res, 'Report file not found on disk');
      return;
    }

    const monthStr = String(report.period_month).padStart(2, '0');
    const filename = `SEO-Report-${report.period_year}-${monthStr}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);

    const stream = fs.createReadStream(report.file_path);
    stream.on('error', (streamErr) => {
      if (!res.headersSent) {
        next(streamErr);
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  } catch (e) {
    next(e);
  }
}

// ─── CSV helpers ─────────────────────────────────────────────────────────────────

function csvRow(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}

function sendCsv(res: Response, filename: string, headers: string[], rows: (string | number | null | undefined)[][]): void {
  const lines = [headers.join(','), ...rows.map(csvRow)].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('﻿' + lines); // BOM for Excel compatibility
}

// ─── export: rankings over time ────────────────────────────────────────────────

export async function exportRankings(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await db('ranking_snapshots')
      .join('keywords', 'ranking_snapshots.keyword_id', 'keywords.id')
      .join('active_locations as locations', 'ranking_snapshots.location_id', 'locations.id')
      .where('locations.client_id', req.clientId)
      .select(
        'keywords.keyword',
        'locations.name as location',
        'ranking_snapshots.rank',
        'ranking_snapshots.url_ranked',
        'ranking_snapshots.search_engine',
        'ranking_snapshots.geo_location',
        'ranking_snapshots.rank_type',
        'ranking_snapshots.pulled_at',
      )
      .orderBy('ranking_snapshots.pulled_at', 'desc') as Array<{
        keyword: string;
        location: string;
        rank: number | null;
        url_ranked: string | null;
        search_engine: string;
        geo_location: string | null;
        rank_type: string | null;
        pulled_at: Date;
      }>;

    const headers = ['Date', 'Keyword', 'Location', 'Rank', 'Search Engine', 'Ranked URL', 'Search Area', 'Result Type', 'Observed At'];
    const data = rows.map((r) => [
      new Date(r.pulled_at).toISOString().split('T')[0],
      r.keyword,
      r.location,
      r.rank,
      r.search_engine,
      r.url_ranked,
      r.geo_location,
      r.rank_type,
      new Date(r.pulled_at).toISOString(),
    ]);

    sendCsv(res, 'rankings-history.csv', headers, data);
  } catch (e) { next(e); }
}

// ─── export: keywords with latest rank ─────────────────────────────────────────

export async function exportKeywords(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await db('keywords')
      .join('active_locations as locations', 'keywords.location_id', 'locations.id')
      .leftJoin(
        db('ranking_snapshots')
          .select('keyword_id', 'location_id', 'search_engine', 'geo_location', 'rank_type', 'rank', 'url_ranked', 'pulled_at')
          .distinctOn(['keyword_id', 'location_id', 'search_engine', 'geo_location'])
          .orderBy([
            { column: 'keyword_id' },
            { column: 'location_id' },
            { column: 'search_engine' },
            { column: 'geo_location' },
            { column: 'pulled_at', order: 'desc' },
            { column: 'id', order: 'desc' },
          ])
          .as('latest'),
        function () {
          this.on('latest.keyword_id', 'keywords.id').andOn('latest.location_id', 'keywords.location_id');
        },
      )
      .where('locations.client_id', req.clientId)
      .select(
        'keywords.keyword',
        'locations.name as location',
        'latest.rank',
        'latest.search_engine',
        'latest.geo_location',
        'latest.rank_type',
        'latest.url_ranked',
        'latest.pulled_at as last_checked',
        'keywords.created_at',
      )
      .orderBy('locations.name')
      .orderBy('latest.rank') as Array<{
        keyword: string;
        location: string;
        rank: number | null;
        search_engine: string | null;
        geo_location: string | null;
        rank_type: string | null;
        url_ranked: string | null;
        last_checked: Date | null;
        created_at: Date;
      }>;

    const headers = ['Keyword', 'Location', 'Current Rank', 'Ranked URL', 'Last Checked', 'Date Added', 'Search Engine', 'Search Area', 'Result Type', 'Observation Status', 'Observed At'];
    const data = rows.map((r) => [
      r.keyword,
      r.location,
      r.rank,
      r.url_ranked,
      r.last_checked ? new Date(r.last_checked).toISOString().split('T')[0] : null,
      new Date(r.created_at).toISOString().split('T')[0],
      r.search_engine,
      r.geo_location,
      r.rank_type,
      r.last_checked == null ? 'not_checked' : r.rank == null ? 'not_found' : 'ranked',
      r.last_checked ? new Date(r.last_checked).toISOString() : null,
    ]);

    sendCsv(res, 'keywords.csv', headers, data);
  } catch (e) { next(e); }
}

// ─── export: reviews ────────────────────────────────────────────────────────────

export async function exportReviews(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await db('reviews')
      .leftJoin('active_locations as locations', 'reviews.location_id', 'locations.id')
      .where('reviews.client_id', req.clientId)
      .select(
        'reviews.review_date',
        'reviews.platform',
        'locations.name as location',
        'reviews.author_name',
        'reviews.rating',
        'reviews.sentiment',
        'reviews.status',
        'reviews.body',
        'reviews.platform_url',
        'reviews.source_status',
        'reviews.source_removed_at',
        'reviews.source_last_seen_at',
        'reviews.source_restored_at',
      )
      .orderBy('reviews.review_date', 'desc') as Array<{
        review_date: Date | null;
        platform: string;
        location: string | null;
        author_name: string | null;
        rating: number;
        sentiment: string | null;
        status: string;
        body: string | null;
        platform_url: string | null;
        source_status: string | null;
        source_removed_at: Date | null;
        source_last_seen_at: Date | null;
        source_restored_at: Date | null;
      }>;

    const headers = ['Date', 'Platform', 'Location', 'Author', 'Rating', 'Sentiment', 'Status', 'Review Text', 'URL', 'Source Status', 'Source Removed At', 'Source Last Seen At', 'Source Restored At'];
    const data = rows.map((r) => [
      r.review_date ? new Date(r.review_date).toISOString().split('T')[0] : null,
      r.platform,
      r.location,
      r.author_name,
      r.rating,
      r.sentiment,
      r.status,
      r.body,
      r.platform_url,
      r.source_status ?? 'unknown',
      r.source_removed_at?.toISOString() ?? null,
      r.source_last_seen_at?.toISOString() ?? null,
      r.source_restored_at?.toISOString() ?? null,
    ]);

    sendCsv(res, 'reviews.csv', headers, data);
  } catch (e) { next(e); }
}

// ─── export: citations ──────────────────────────────────────────────────────────

export async function exportCitations(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rows = await db('citation_snapshots')
      .join('active_locations as locations', 'citation_snapshots.location_id', 'locations.id')
      .where('locations.client_id', req.clientId)
      .distinctOn(['citation_snapshots.location_id', 'citation_snapshots.directory'])
      .orderBy([
        { column: 'citation_snapshots.location_id' },
        { column: 'citation_snapshots.directory' },
        { column: 'citation_snapshots.pulled_at', order: 'desc' },
        { column: 'citation_snapshots.id', order: 'desc' },
      ])
      .select(
        'locations.name as location',
        'citation_snapshots.directory',
        'citation_snapshots.listed',
        'citation_snapshots.verification_status',
        'citation_snapshots.nap_match',
        'citation_snapshots.nap_name_match',
        'citation_snapshots.nap_address_match',
        'citation_snapshots.nap_phone_match',
        'citation_snapshots.listed_name',
        'citation_snapshots.listed_address',
        'citation_snapshots.listed_phone',
        'citation_snapshots.listing_url',
        'citation_snapshots.pulled_at',
      ) as Array<{
        location: string;
        directory: string;
        listed: boolean;
        nap_match: boolean | null;
        verification_status: string | null;
        nap_name_match: boolean | null;
        nap_address_match: boolean | null;
        nap_phone_match: boolean | null;
        listed_name: string | null;
        listed_address: string | null;
        listed_phone: string | null;
        listing_url: string | null;
        pulled_at: Date;
      }>;

    const headers = [
      'Location', 'Directory', 'Listed', 'NAP Match',
      'Name Match', 'Address Match', 'Phone Match',
      'Listed Name', 'Listed Address', 'Listed Phone',
      'Listing URL', 'Last Checked', 'Verification Status',
    ];
    const verdict = (value: boolean | null) => value == null ? 'Unknown' : value ? 'Yes' : 'No';
    const data = rows.map((r) => {
      const status = r.verification_status ?? (r.listed ? 'listed' : 'not_found');
      const listed = status === 'listed';
      return [
        r.location,
        r.directory,
        listed ? 'Yes' : status === 'not_found' ? 'No' : 'Unverified',
        verdict(listed ? napVerdict(r) : null),
        verdict(listed ? r.nap_name_match : null),
        verdict(listed ? r.nap_address_match : null),
        verdict(listed ? r.nap_phone_match : null),
        r.listed_name,
        r.listed_address,
        r.listed_phone,
        r.listing_url,
        new Date(r.pulled_at).toISOString().split('T')[0],
        status,
      ];
    });

    sendCsv(res, 'citations.csv', headers, data);
  } catch (e) { next(e); }
}

// ─── generate ────────────────────────────────────────────────────────────────────

export async function generate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const now=new Date();
    const body=z.object({clientId:z.string().uuid().optional(),month:z.number().int().min(1).max(12).optional(),year:z.number().int().min(2020).max(now.getUTCFullYear()).optional()}).strict().parse(req.body);
    if(body.clientId&&body.clientId!==req.clientId){notFound(res,'Customer not found');return;}
    const clientId=req.clientId;
    const month=body.month??(now.getUTCMonth()===0?12:now.getUTCMonth()), year=body.year??(now.getUTCMonth()===0?now.getUTCFullYear()-1:now.getUTCFullYear());
    if(year===now.getUTCFullYear()&&month>=now.getUTCMonth()+1){err(res,'Choose a completed month for your report',422);return;}
    const job = await reportsQueue.add('generate-report', {
      clientId,
      month,
      year,
    });

    ok(res, { queued: true, jobId: job.id });
  } catch (e) {
    next(e);
  }
}

/**
 * AUN Bathhouse client: reads the public session feed behind the venue's own
 * booking page, aunbathhouse.com.au/book.
 *
 * AUN left Mindbody for a site of its own. The page loads one endpoint,
 * `GET /api/sessions`, with no auth. Read on 2026-12-29:
 *
 * - One flat array, 644 rows, covering the next month. `capacity` and
 *   `bookedCount` are both published, and `bookedCount + remainingCapacity`
 *   equalled `capacity` on every row.
 * - Upcoming only. Late that evening the feed held no row for the day itself,
 *   and `startDate`/`endDate` are ignored, so a session missed before it starts
 *   can never be read again. The poller has to run all day.
 * - Sold-out sessions stay in the feed (`availabilityStatus: "full"`).
 * - `date` and `startTime` are Melbourne wall clock with no offset.
 *
 * Each row is an entry: 70 minutes long, a new one every 30 minutes, so two or
 * three overlap. Bookings across overlapping entries exceed a single entry's
 * `capacity`, so that field is places at that start time and not the room.
 * Per-entry utilisation is sound; sessions per day counts entries. Capybara and
 * Sink have the same shape.
 */

import type { MomenceSession } from '@/types/momence';
import type { AunConfig } from '@/config/api';
import { localToUtc } from '@/lib/punchpassClient';
import { mergeWithCachedPast } from '@/lib/utils';

export interface AunSession {
  id: string;
  sessionTypeName: string;
  /** Dollars, without towel hire. */
  price: number;
  /** Venue-local date, YYYY-MM-DD. */
  date: string;
  /** Venue-local time, HH:MM:SS. */
  startTime: string;
  endTime: string;
  capacity: number;
  bookedCount: number;
  status: string;
}

/**
 * How close to its start a session may leave the feed and still be kept from
 * the cache. The feed's exact cut-off is not documented. If it closes a session
 * some minutes early, that session is still in the future when it disappears,
 * and the usual rule (keep the past, trust the feed for the future) would
 * discard its last reading.
 */
const CLOSING_GRACE_MS = 2 * 60 * 60 * 1000;

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/**
 * Reject a feed that no longer has the shape we read. AUN's site is bespoke and
 * can change without notice, and a missing count must fail the poll rather than
 * be stored as an empty session.
 */
export function parseAunFeed(data: unknown): AunSession[] {
  if (!Array.isArray(data)) throw new Error('AUN feed: expected an array of sessions');
  if (data.length === 0) throw new Error('AUN feed: no sessions returned');

  for (const row of data as Partial<AunSession>[]) {
    const ok =
      typeof row?.id === 'string' &&
      typeof row.sessionTypeName === 'string' &&
      typeof row.price === 'number' &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.date ?? '') &&
      /^\d{2}:\d{2}/.test(row.startTime ?? '') &&
      /^\d{2}:\d{2}/.test(row.endTime ?? '') &&
      isCount(row.capacity) &&
      isCount(row.bookedCount);
    if (!ok) throw new Error(`AUN feed: unexpected session shape (id ${row?.id ?? 'missing'})`);
  }
  return data as AunSession[];
}

export function aunToSession(row: AunSession, cfg: AunConfig): MomenceSession {
  const start = localToUtc(row.date, row.startTime, cfg.timezone);
  let end = localToUtc(row.date, row.endTime, cfg.timezone);
  // An event that runs past midnight carries its start date only.
  if (end <= start) end = new Date(end.getTime() + 24 * 60 * 60 * 1000);

  return {
    id: row.id,
    sessionName: row.sessionTypeName,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    durationMinutes: Math.round((end.getTime() - start.getTime()) / 60_000),
    capacity: row.capacity,
    ticketsSold: row.bookedCount,
    fixedTicketPrice: row.price,
    location: cfg.location,
    inPerson: true,
    capacitySource: 'reported',
    soldSource: 'reported',
    measure: 'seats',
    ...(/cancel/i.test(row.status ?? '') ? { isCancelled: true } : {}),
  };
}

/** Fresh rows win by id; past sessions and ones about to start are kept. */
export function mergeAunSessions(
  fresh: MomenceSession[],
  existing: MomenceSession[],
  now: number = Date.now(),
): MomenceSession[] {
  const freshIds = new Set(fresh.map(s => s.id));
  const closing = existing.filter(s => {
    const start = new Date(s.startsAt).getTime();
    return start >= now && start - now <= CLOSING_GRACE_MS && !freshIds.has(s.id);
  });
  return mergeWithCachedPast([...fresh, ...closing], existing);
}

export async function fetchAllAunSessions(
  cfg: AunConfig,
  existingSessions: MomenceSession[],
  onProgress?: (count: number) => void,
): Promise<MomenceSession[]> {
  const res = await fetch(`${cfg.baseUrl}/sessions`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`AUN feed: ${res.status} ${res.statusText}`);

  const fresh = parseAunFeed(await res.json()).map(row => aunToSession(row, cfg));
  onProgress?.(fresh.length);

  const merged = mergeAunSessions(fresh, existingSessions);
  console.log(`[AUN] ${fresh.length} upcoming, ${merged.length - fresh.length} retained from cache`);
  return merged;
}

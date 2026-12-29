/** Rows below are copied from the live feed, read 2026-12-29. */

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import { aunToSession, fetchAllAunSessions, mergeAunSessions, parseAunFeed } from '@/lib/aunClient';
import type { AunSession } from '@/lib/aunClient';
import { AUN_CONFIG } from '@/config/api';

function row(overrides: Partial<AunSession> = {}): AunSession {
  return {
    id: '790bfcfb-fe0f-4a9a-a93b-184ab953087e',
    sessionTypeName: 'Peaceful Session',
    price: 46.5,
    date: '2026-12-30',
    startTime: '07:00:00',
    endTime: '08:10:00',
    capacity: 10,
    bookedCount: 2,
    status: 'active',
    ...overrides,
  };
}

const NOW = Date.parse('2026-12-30T02:00:00Z');
const at = (id: string, iso: string) => ({ ...aunToSession(row({ id }), AUN_CONFIG), startsAt: iso });

describe('aunToSession', () => {
  it('maps the published counts, price and Melbourne summer time', () => {
    expect(aunToSession(row(), AUN_CONFIG)).toMatchObject({
      sessionName: 'Peaceful Session',
      startsAt: '2026-12-29T20:00:00.000Z',
      endsAt: '2026-12-29T21:10:00.000Z',
      durationMinutes: 70,
      capacity: 10,
      ticketsSold: 2,
      fixedTicketPrice: 46.5,
      location: 'North Melbourne',
    });
  });

  it('uses the winter offset outside daylight saving', () => {
    expect(aunToSession(row({ date: '2027-07-01' }), AUN_CONFIG).startsAt).toBe('2027-06-30T21:00:00.000Z');
  });

  it('gives a session that ends after midnight a positive duration', () => {
    const s = aunToSession(row({ startTime: '23:00:00', endTime: '00:30:00' }), AUN_CONFIG);
    expect(s.durationMinutes).toBe(90);
  });

  it('flags only cancelled sessions', () => {
    expect(aunToSession(row({ status: 'cancelled' }), AUN_CONFIG).isCancelled).toBe(true);
    expect(aunToSession(row(), AUN_CONFIG).isCancelled).toBeUndefined();
  });
});

describe('parseAunFeed', () => {
  it('rejects anything that would be stored as a false empty', () => {
    expect(() => parseAunFeed({ error: 'x' })).toThrow('expected an array');
    expect(() => parseAunFeed([])).toThrow('no sessions');
    expect(() => parseAunFeed([{ ...row(), bookedCount: undefined }])).toThrow('unexpected session shape');
    expect(() => parseAunFeed([{ ...row(), capacity: null }])).toThrow('unexpected session shape');
  });
});

describe('mergeAunSessions', () => {
  it('keeps past sessions and ones that left the feed just before starting', () => {
    const past = at('past', '2026-12-30T01:00:00.000Z');
    const closing = at('closing', '2026-12-30T02:10:00.000Z');
    const withdrawn = at('withdrawn', '2026-12-31T02:00:00.000Z');
    const fresh = at('fresh', '2026-12-30T03:00:00.000Z');
    vi.useFakeTimers({ now: NOW });
    const ids = mergeAunSessions([fresh], [past, closing, withdrawn], NOW).map(s => s.id);
    vi.useRealTimers();
    expect(ids).toEqual(['past', 'closing', 'fresh']);
  });

  it('prefers the fresh reading of a session in both', () => {
    const cached = at('a', '2026-12-30T02:30:00.000Z');
    const fresh = { ...cached, ticketsSold: 7 };
    expect(mergeAunSessions([fresh], [cached], NOW)).toEqual([fresh]);
  });
});

describe('fetchAllAunSessions', () => {
  it('fails on an HTTP error rather than returning only the cache', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable' });
    await expect(fetchAllAunSessions(AUN_CONFIG, [])).rejects.toThrow('503');
  });
});

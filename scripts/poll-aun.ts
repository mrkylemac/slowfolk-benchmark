#!/usr/bin/env tsx
/**
 * Poll AUN Bathhouse and merge fresh data into its cached file.
 *
 * AUN's feed lists upcoming sessions only, so the last read before a session
 * starts is the only record of its final booking count. See src/lib/aunClient.ts.
 *
 * Run:  yarn poll:aun
 */

import fs from 'node:fs';
import path from 'node:path';
import { AUN_CONFIG } from '../src/config/api';
import { fetchAllAunSessions } from '../src/lib/aunClient';
import type { CachedVenueEntry } from '../src/lib/venueCache';
import type { MomenceSession } from '../src/types/momence';

const FILE = path.join(process.cwd(), 'src', 'data', 'venues', 'aun-aun.json');

async function main() {
  console.log(`=== Polling ${AUN_CONFIG.name} at ${new Date().toISOString()} ===`);

  // A cache that exists but will not parse stops the poll: it is the only copy
  // of past sessions, so starting fresh would erase them.
  let existing: MomenceSession[] = [];
  if (fs.existsSync(FILE)) {
    existing = (JSON.parse(fs.readFileSync(FILE, 'utf-8')) as CachedVenueEntry).sessions ?? [];
    console.log(`  Loaded ${existing.length} cached sessions`);
  } else {
    console.log('  No existing cache, first poll');
  }

  // Sorted by start time, and never empty: the client throws on an empty feed.
  const sessions = await fetchAllAunSessions(AUN_CONFIG, existing);

  const entry: CachedVenueEntry = {
    key: 'aun|aun',
    hostId: 'aun',
    platform: 'aun',
    venueName: AUN_CONFIG.name,
    dateRange: { from: sessions[0].startsAt, to: sessions[sessions.length - 1].startsAt },
    cachedAt: new Date().toISOString(),
    sessions,
    metrics: null,
    monthlyData: [],
    venueConfig: null,
    hostInfo: null,
  };

  fs.writeFileSync(FILE, JSON.stringify(entry, null, 2), 'utf-8');
  console.log(`  Written ${sessions.length} sessions to ${path.relative(process.cwd(), FILE)}`);
}

main().catch((err) => {
  console.error('Poll failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

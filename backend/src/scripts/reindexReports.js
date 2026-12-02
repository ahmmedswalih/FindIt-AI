import db from '../config/db.js';
import { runMatchingJob } from '../services/matchingService.js';

// Safe, repeatable local backfill. It upserts vectors/matches and never deletes reports,
// users, claims, or existing valid match rows.
async function main() {
  const [[lost], [found]] = await Promise.all([
    db.query('SELECT id FROM lost_items ORDER BY id ASC'),
    db.query('SELECT id FROM found_items ORDER BY id ASC'),
  ]);
  const reports = [...lost.map((row) => ({ type: 'lost', id: row.id })), ...found.map((row) => ({ type: 'found', id: row.id }))];
  const totals = { reports: reports.length, indexed: 0, suggestions: 0, errors: 0 };
  console.log(`Reindexing ${totals.reports} report(s) against ${process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000'}…`);

  for (const report of reports) {
    try {
      const result = await runMatchingJob(report.type, report.id);
      totals.indexed += 1;
      totals.suggestions += result.suggestions;
      console.log(`${report.type}:${report.id} complete — ${result.suggestions} suggestion(s), ${result.candidates} candidate(s).`);
    } catch (error) {
      totals.errors += 1;
      console.error(`${report.type}:${report.id} failed — ${error.message}`);
    }
  }
  console.log(`Finished. Indexed: ${totals.indexed}/${totals.reports}; suggestions refreshed: ${totals.suggestions}; errors: ${totals.errors}.`);
  process.exitCode = totals.errors ? 1 : 0;
}

main().catch((error) => { console.error('Reindexing could not start:', error); process.exitCode = 1; }).finally(() => db.end());

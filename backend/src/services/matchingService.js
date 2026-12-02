import db from '../config/db.js';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';

const AI_URL = process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000';
const AI_TIMEOUT_MS = Number(process.env.AI_REQUEST_TIMEOUT_MS || 60000);
const RECOVERY_RETRY_MS = Number(process.env.MATCHING_RECOVERY_RETRY_MS || 60000);
const inMemoryQueue = [];
const queuedKeys = new Set();
let workerRunning = false;
let recoveryTimer = null;
const validType = (type) => type === 'lost' || type === 'found';
const table = (type) => type === 'lost' ? 'lost_items' : 'found_items';
const otherType = (type) => type === 'lost' ? 'found' : 'lost';
const parseJson = (value, fallback) => { if (typeof value !== 'string') return value ?? fallback; try { return JSON.parse(value); } catch { return fallback; } };

const itemPayload = (item, reportType, ocrTokens = []) => ({ id: item.id, report_type: reportType, title: item.title, description: item.description, category: item.category, location: item.location, date: item.item_date, image_url: item.image_url, ocr_tokens: ocrTokens });

async function ai(pathname, method = 'POST', body) {
  const response = await fetch(`${AI_URL}${pathname}`, { method, signal: AbortSignal.timeout(AI_TIMEOUT_MS), headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`AI service ${response.status} for ${pathname}${detail ? `: ${detail.slice(0, 300)}` : ''}`);
  }
  return response.json();
}
async function getItem(type, id) { const [rows] = await db.query(`SELECT * FROM ${table(type)} WHERE id=?`, [id]); return rows[0] || null; }

async function updateJob(type, id, fields) {
  const entries = Object.entries(fields); if (!entries.length) return;
  const columns = entries.map(([key]) => `${key}=?`).join(',');
  await db.query(`UPDATE matching_jobs SET ${columns} WHERE report_type=? AND item_id=?`, [...entries.map(([, value]) => value), type, id]);
}
async function queueJobRecord(type, id) { await db.query(`INSERT INTO matching_jobs(report_type,item_id,status,last_error) VALUES(?,?, 'Queued', NULL) ON DUPLICATE KEY UPDATE status='Queued',last_error=NULL`, [type, id]); }

export async function indexItem(type, id) {
  if (!validType(type)) throw new Error('Invalid report type');
  const report = await getItem(type, id); if (!report) throw new Error(`${type} report ${id} no longer exists`);
  return ai('/ai/index', 'POST', { item: itemPayload(report, type) });
}
export async function deleteItemVector(type, id) { try { return await ai(`/ai/index/${type}/${id}`, 'DELETE'); } catch (error) { console.warn(`AI vector deletion skipped for ${type}:${id}:`, error.message); return null; } }

async function getOcrData(type, id) {
  try {
    const [rows] = await db.query('SELECT processing_status,normalized_text,useful_tokens,quality,processing_ms,error_message FROM ocr_results WHERE report_type=? AND item_id=?', [type, id]);
    const row = rows[0];
    if (!row) return { status: 'NotProcessed', tokens: [], evidence: { used: false, reason: 'OCR was not processed for this report' } };
    const useful = parseJson(row.useful_tokens, []);
    return { status: row.processing_status, tokens: useful.map((entry) => typeof entry === 'string' ? entry : entry.token).filter(Boolean), useful, quality: parseJson(row.quality, {}), processingMs: row.processing_ms, error: row.error_message, evidence: { used: false, reason: row.processing_status === 'NoUsefulText' ? 'OCR found no reliable text' : row.processing_status === 'Failed' ? 'OCR processing failed' : 'OCR tokens available' } };
  } catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_BAD_FIELD_ERROR') return { status: 'Unavailable', tokens: [], evidence: { used: false, reason: 'OCR migration has not been applied' } };
    throw error;
  }
}

async function replaceOcrTokens(type, id, tokens) {
  await db.query('DELETE FROM ocr_tokens WHERE report_type=? AND item_id=?', [type, id]);
  for (const token of tokens) await db.query('INSERT INTO ocr_tokens(report_type,item_id,token,token_type,confidence) VALUES(?,?,?,?,?)', [type, id, token.token, token.type || 'term', token.confidence]);
}

// OCR is cached by the SHA-256 fingerprint of the actual saved upload. It runs once
// per image revision and persists status even if recognition yields no useful text.
export async function extractOcr(type, id, { retryFailed = true } = {}) {
  try {
    const report = await getItem(type, id);
    if (!report?.image_url) {
      await db.query(`INSERT INTO ocr_results(report_type,item_id,recognized_text,normalized_text,useful_tokens,results,processing_status,quality,error_message,processed_at) VALUES(?,?,NULL,NULL,?,?,'NoImage',?,NULL,NOW()) ON DUPLICATE KEY UPDATE recognized_text=NULL,normalized_text=NULL,useful_tokens=VALUES(useful_tokens),results=VALUES(results),processing_status='NoImage',quality=VALUES(quality),error_message=NULL,processed_at=NOW()`, [type, id, JSON.stringify([]), JSON.stringify([]), JSON.stringify({ reason: 'No uploaded image' })]);
      await replaceOcrTokens(type, id, []); return { status: 'NoImage', tokens: [] };
    }
    const filename = path.basename(new URL(report.image_url).pathname);
    const bytes = await fs.readFile(path.resolve('uploads', filename));
    const fingerprint = crypto.createHash('sha256').update(bytes).digest('hex');
    const [existingRows] = await db.query('SELECT processing_status,useful_tokens FROM ocr_results WHERE report_type=? AND item_id=? AND image_fingerprint=?', [type, id, fingerprint]);
    const existing = existingRows[0];
    if (existing && (['Completed', 'NoUsefulText'].includes(existing.processing_status) || (!retryFailed && existing.processing_status === 'Failed'))) return { status: existing.processing_status, tokens: parseJson(existing.useful_tokens, []).map((entry) => typeof entry === 'string' ? entry : entry.token).filter(Boolean), cached: true };

    await db.query(`INSERT INTO ocr_results(report_type,item_id,processing_status,image_fingerprint,processed_at) VALUES(?,?, 'Processing', ?, NOW()) ON DUPLICATE KEY UPDATE processing_status='Processing',image_fingerprint=VALUES(image_fingerprint),error_message=NULL,processed_at=NOW()`, [type, id, fingerprint]);
    const form = new FormData(); form.append('image', new Blob([bytes], { type: 'image/jpeg' }), filename);
    const response = await fetch(`${AI_URL}/ai/ocr`, { method: 'POST', body: form, signal: AbortSignal.timeout(AI_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`AI OCR ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const result = await response.json();
    const tokens = result.useful_tokens || [];
    const normalized = result.normalized_text || '';
    const recognized = (result.results || []).map((entry) => entry.text).join('\n') || null;
    const status = result.status || (tokens.length ? 'Completed' : 'NoUsefulText');
    const quality = { ...(result.quality || {}), attempts: result.attempts || [], available: result.available !== false };
    await db.query(`UPDATE ocr_results SET recognized_text=?,normalized_text=?,useful_tokens=?,results=?,processing_status=?,quality=?,processing_ms=?,image_fingerprint=?,error_message=NULL,processed_at=NOW() WHERE report_type=? AND item_id=?`, [recognized, normalized || null, JSON.stringify(tokens), JSON.stringify(result.results || []), status, JSON.stringify(quality), result.processing_ms || null, fingerprint, type, id]);
    await replaceOcrTokens(type, id, tokens);
    console.info(`OCR ${status} for ${type}:${id}; ${tokens.length} useful token(s), ${result.processing_ms || 0}ms.`);
    return { status, tokens: tokens.map((entry) => entry.token), quality, processingMs: result.processing_ms };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 5000) : String(error);
    console.warn(`OCR failed for ${type}:${id}:`, message);
    try { await db.query(`INSERT INTO ocr_results(report_type,item_id,processing_status,error_message,processed_at) VALUES(?,?, 'Failed', ?, NOW()) ON DUPLICATE KEY UPDATE processing_status='Failed',error_message=VALUES(error_message),processed_at=NOW()`, [type, id, message]); } catch (persistError) { console.error('Could not persist OCR failure:', persistError.message); }
    return { status: 'Failed', tokens: [], error: message };
  }
}

async function candidateIdsFor(type, report) { const response = await ai('/ai/candidates', 'POST', { item: itemPayload(report, type) }); return [...new Set((response.candidate_ids || []).map(Number).filter(Number.isInteger))]; }
async function ocrCandidateIds(type, id) {
  const source = await getOcrData(type, id); const opposite = otherType(type); const identifiers = source.useful?.filter((entry) => entry.type === 'identifier').map((entry) => entry.token) || []; const terms = source.useful?.filter((entry) => entry.type === 'term').map((entry) => entry.token) || [];
  const ids = new Set();
  if (identifiers.length) {
    const [rows] = await db.query(`SELECT DISTINCT item_id FROM ocr_tokens WHERE report_type=? AND token_type='identifier' AND token IN (${identifiers.map(() => '?').join(',')}) LIMIT 10`, [opposite, ...identifiers]);
    rows.forEach((row) => ids.add(row.item_id));
  }
  if (terms.length >= 2) {
    const [rows] = await db.query(`SELECT item_id FROM ocr_tokens WHERE report_type=? AND token_type='term' AND token IN (${terms.map(() => '?').join(',')}) GROUP BY item_id HAVING COUNT(DISTINCT token)>=2 LIMIT 10`, [opposite, ...terms]);
    rows.forEach((row) => ids.add(row.item_id));
  }
  return [...ids];
}

export async function createPotentialMatches(type, id) {
  if (!validType(type)) throw new Error('Invalid report type');
  const source = await getItem(type, id); if (!source) return { suggestions: 0, candidates: 0 };
  await indexItem(type, id);
  const [clipIds, textIds] = await Promise.all([candidateIdsFor(type, source), ocrCandidateIds(type, id)]);
  const candidateIds = [...new Set([...clipIds, ...textIds])].slice(0, 15);
  if (!candidateIds.length) return { suggestions: 0, candidates: 0 };
  const opposite = otherType(type); const [candidates] = await db.query(`SELECT * FROM ${table(opposite)} WHERE id IN (${candidateIds.map(() => '?').join(',')})`, candidateIds);
  const sourceOcr = await getOcrData(type, id); const scored = [];
  for (const candidate of candidates) {
    // Cached OCR is ensured before the OCR-dependent score is finalized.
    await extractOcr(opposite, candidate.id, { retryFailed: false }); const candidateOcr = await getOcrData(opposite, candidate.id);
    const lost = type === 'lost' ? itemPayload(source, 'lost', sourceOcr.tokens) : itemPayload(candidate, 'lost', candidateOcr.tokens);
    const found = type === 'found' ? itemPayload(source, 'found', sourceOcr.tokens) : itemPayload(candidate, 'found', candidateOcr.tokens);
    const result = await ai('/ai/match', 'POST', { lost, found }); scored.push({ candidate, result });
  }
  const top = scored.sort((a, b) => b.result.potential_match_score - a.result.potential_match_score).slice(0, 5);
  for (const entry of top) {
    const lostId = type === 'lost' ? source.id : entry.candidate.id; const foundId = type === 'found' ? source.id : entry.candidate.id;
    // Do not overwrite Dismissed/Confirmed/Claimed manual review status on recalculation.
    await db.query(`INSERT INTO matches(lost_item_id,found_item_id,score,reasons,breakdown) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE score=VALUES(score),reasons=VALUES(reasons),breakdown=VALUES(breakdown)`, [lostId, foundId, entry.result.potential_match_score, JSON.stringify(entry.result.reasons || []), JSON.stringify({ ...(entry.result.breakdown || {}), ocr_evidence: entry.result.ocr_evidence || {} })]);
  }
  return { suggestions: top.length, candidates: candidates.length };
}

export async function runMatchingJob(type, id) {
  if (!validType(type)) throw new Error('Invalid report type'); await queueJobRecord(type, id);
  await db.query(`UPDATE matching_jobs SET status='Processing',attempts=attempts+1,last_error=NULL,started_at=NOW(),completed_at=NULL WHERE report_type=? AND item_id=?`, [type, id]);
  try {
    await extractOcr(type, id);
    const outcome = await createPotentialMatches(type, id);
    await updateJob(type, id, { status: 'Completed', suggestion_count: outcome.suggestions, last_error: null, completed_at: new Date() });
    console.info(`Matching completed for ${type}:${id}; ${outcome.suggestions} suggestion(s), ${outcome.candidates} candidate(s).`); return outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 5000) : String(error); await updateJob(type, id, { status: 'Failed', last_error: message, completed_at: new Date() }); console.error(`Matching failed for ${type}:${id}:`, error); throw error;
  }
}

function keyFor(type, id) { return `${type}:${id}`; }
function scheduleJob(type, id) { const key = keyFor(type, id); if (queuedKeys.has(key)) return; queuedKeys.add(key); inMemoryQueue.push({ type, id, key }); void drainMatchingQueue(); }
async function drainMatchingQueue() { if (workerRunning) return; workerRunning = true; try { while (inMemoryQueue.length) { const job = inMemoryQueue.shift(); try { await runMatchingJob(job.type, job.id); } catch {} finally { queuedKeys.delete(job.key); } } } finally { workerRunning = false; } }
export async function queueMatchingJob(type, id) { if (!validType(type)) throw new Error('Invalid report type'); await queueJobRecord(type, id); scheduleJob(type, id); }
async function createMissingJobRecords() { await db.query(`INSERT IGNORE INTO matching_jobs(report_type,item_id,status) SELECT 'lost', id, 'Queued' FROM lost_items`); await db.query(`INSERT IGNORE INTO matching_jobs(report_type,item_id,status) SELECT 'found', id, 'Queued' FROM found_items`); }
export async function recoverMatchingJobs({ includeFailed = true, startup = false } = {}) {
  try {
    await createMissingJobRecords();
    if (startup) await db.query("UPDATE matching_jobs SET status='Queued',last_error=COALESCE(last_error,'Recovered after Express restart') WHERE status='Processing'");
    else await db.query("UPDATE matching_jobs SET status='Queued',last_error=COALESCE(last_error,'Recovered stale job') WHERE status='Processing' AND started_at < DATE_SUB(NOW(), INTERVAL 3 MINUTE)");
    const where = includeFailed ? "status IN ('Queued','Failed')" : "status='Queued'"; const [jobs] = await db.query(`SELECT report_type,item_id FROM matching_jobs WHERE ${where} ORDER BY updated_at ASC`); jobs.forEach((job) => scheduleJob(job.report_type, job.item_id)); if (jobs.length) console.info(`Recovered ${jobs.length} matching job(s) into the in-process worker.`); return jobs.length;
  } catch (error) { console.error('Matching job recovery failed:', error); return 0; }
}
export function startMatchingWorker() { void recoverMatchingJobs({ startup: true }); if (recoveryTimer) return; recoveryTimer = setInterval(() => { void recoverMatchingJobs({ includeFailed: true }); }, RECOVERY_RETRY_MS); recoveryTimer.unref?.(); console.info(`Matching worker started; failed/queued jobs retry every ${RECOVERY_RETRY_MS}ms.`); }

export async function getMatchesForUser(userId, isAdmin = false) {
  let sql = `SELECT m.*,reviewer.name reviewed_by_name,
    l.title lost_title,l.description lost_description,l.category lost_category,l.location lost_location,l.item_date lost_date,l.image_url lost_image,l.created_at lost_report_created_at,
    lu.id lost_reporter_id,lu.name lost_reporter_name,lu.email lost_reporter_email,lu.role lost_reporter_role,lu.student_id lost_reporter_identifier,lu.department lost_reporter_department,
    f.title found_title,f.description found_description,f.category found_category,f.location found_location,f.item_date found_date,f.image_url found_image,f.created_at found_report_created_at,
    fu.id found_reporter_id,fu.name found_reporter_name,fu.email found_reporter_email,fu.role found_reporter_role,fu.student_id found_reporter_identifier,fu.department found_reporter_department
    FROM matches m
    JOIN lost_items l ON l.id=m.lost_item_id JOIN users lu ON lu.id=l.user_id
    JOIN found_items f ON f.id=m.found_item_id JOIN users fu ON fu.id=f.user_id
    LEFT JOIN users reviewer ON reviewer.id=m.reviewed_by`;
  const args = []; if (!isAdmin) { sql += ' WHERE l.user_id=? OR f.user_id=?'; args.push(userId, userId); } sql += ' ORDER BY m.score DESC LIMIT 100';
  const [rows] = await db.query(sql, args);
  if (!isAdmin) return rows.map((row) => {
    const { lost_reporter_id, lost_reporter_name, lost_reporter_email, lost_reporter_role, lost_reporter_identifier, lost_reporter_department, found_reporter_id, found_reporter_name, found_reporter_email, found_reporter_role, found_reporter_identifier, found_reporter_department, reviewed_by_name, ...safe } = row;
    return { ...safe, reasons: parseJson(row.reasons, []), breakdown: parseJson(row.breakdown, {}) };
  });

  const foundIds = [...new Set(rows.map((row) => row.found_item_id))]; const claimsByFound = new Map();
  if (foundIds.length) {
    const [claims] = await db.query(`SELECT c.id,c.found_item_id,c.claimant_id,c.proof_text,c.proof_image_url,c.status,c.admin_note,c.created_at,c.updated_at,
      claimant.name claimant_name,claimant.email claimant_email,claimant.role claimant_role,claimant.student_id claimant_identifier,claimant.department claimant_department,
      reviewer.name claim_reviewer_name
      FROM claims c JOIN users claimant ON claimant.id=c.claimant_id LEFT JOIN users reviewer ON reviewer.id=c.reviewed_by
      WHERE c.found_item_id IN (${foundIds.map(() => '?').join(',')}) ORDER BY c.created_at ASC`, foundIds);
    for (const claim of claims) {
      const list = claimsByFound.get(claim.found_item_id) || [];
      list.push({ id: claim.id, claimant_id: claim.claimant_id, status: claim.status, proof_text: claim.proof_text, evidence_available: Boolean(claim.proof_image_url), created_at: claim.created_at, updated_at: claim.updated_at, admin_note: claim.admin_note, reviewer_name: claim.claim_reviewer_name || null, claimant: { id: claim.claimant_id, name: claim.claimant_name || 'Reporter unavailable', email: claim.claimant_email || null, role: claim.claimant_role || null, identifier: claim.claimant_identifier || null, department: claim.claimant_department || null } });
      claimsByFound.set(claim.found_item_id, list);
    }
  }
  return rows.map((row) => ({ ...row, reasons: parseJson(row.reasons, []), breakdown: parseJson(row.breakdown, {}), lost_reporter: { id: row.lost_reporter_id, name: row.lost_reporter_name || 'Reporter unavailable', email: row.lost_reporter_email || null, role: row.lost_reporter_role || null, identifier: row.lost_reporter_identifier || null, department: row.lost_reporter_department || null }, found_reporter: { id: row.found_reporter_id, name: row.found_reporter_name || 'Reporter unavailable', email: row.found_reporter_email || null, role: row.found_reporter_role || null, identifier: row.found_reporter_identifier || null, department: row.found_reporter_department || null }, claims: claimsByFound.get(row.found_item_id) || [] }));
}
export async function getMatchingJobs(limit = 100) { const [rows] = await db.query('SELECT report_type,item_id,status,attempts,suggestion_count,last_error,started_at,completed_at,updated_at FROM matching_jobs ORDER BY updated_at DESC LIMIT ?', [limit]); return rows; }

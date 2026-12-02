import db from '../config/db.js';
import fs from 'fs';
import path from 'path';
import { getMatchingJobs, runMatchingJob } from '../services/matchingService.js';

const image = (req, file) => (file ? `${req.protocol}://${req.get('host')}/uploads/${file.filename}` : null);
const claimSql = `SELECT c.*, f.title item, f.image_url, u.name claimant, reviewer.name reviewer_name
  FROM claims c
  JOIN found_items f ON c.found_item_id=f.id
  JOIN users u ON c.claimant_id=u.id
  LEFT JOIN users reviewer ON c.reviewed_by=reviewer.id`;

async function audit(adminId, action, entityType, entityId, details = null) {
  // The activity table is added by migrate_roles.sql. Do not make an otherwise
  // successful administrative action fail when an older database has not migrated yet.
  try {
    await db.query('INSERT INTO admin_activity(admin_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)', [adminId, action, entityType, entityId, details ? JSON.stringify(details) : null]);
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
  }
}

export async function profile(req, res) { res.json(req.user); }

export async function updateProfile(req, res, next) {
  try {
    const name = req.body.name === undefined ? null : String(req.body.name).trim().slice(0, 100);
    const department = req.body.department === undefined ? null : String(req.body.department).trim().slice(0, 100);
    const studentId = req.body.student_id === undefined ? null : String(req.body.student_id).trim().slice(0, 50);
    if (name === '') return res.status(400).json({ message: 'Name cannot be empty' });
    await db.query(
      'UPDATE users SET name=COALESCE(?,name),department=COALESCE(?,department),student_id=COALESCE(?,student_id) WHERE id=?',
      [name, department, studentId, req.user.id],
    );
    const [rows] = await db.query('SELECT id,name,email,role,department,student_id,status FROM users WHERE id=?', [req.user.id]);
    return res.json(rows[0]);
  } catch (error) { return next(error); }
}

export async function memberDashboard(req, res, next) {
  try {
    const [[lost], [found], [claims], [notifications]] = await Promise.all([
      db.query('SELECT COUNT(*) total FROM lost_items WHERE user_id=?', [req.user.id]),
      db.query('SELECT COUNT(*) total FROM found_items WHERE user_id=?', [req.user.id]),
      db.query("SELECT COUNT(*) total FROM claims WHERE claimant_id=? AND status='Pending'", [req.user.id]),
      db.query('SELECT COUNT(*) total FROM notifications WHERE user_id=? AND is_read=0', [req.user.id]),
    ]);
    return res.json({ lost: lost.total, found: found.total, pendingClaims: claims.total, unreadNotifications: notifications.total });
  } catch (error) { return next(error); }
}

export async function createClaim(req, res, next) {
  try {
    const foundItemId = Number(req.body.found_item_id);
    const proofText = String(req.body.proof_text || '').trim().slice(0, 10000) || null;
    if (!Number.isInteger(foundItemId) || foundItemId < 1) return res.status(400).json({ message: 'A valid found item is required' });
    const [items] = await db.query('SELECT id,title,user_id,status FROM found_items WHERE id=?', [foundItemId]);
    const item = items[0];
    if (!item) return res.status(404).json({ message: 'Found item not found' });
    if (item.user_id === req.user.id) return res.status(400).json({ message: 'You cannot submit a claim for your own found report' });
    const [matches] = await db.query(
      'SELECT m.id FROM matches m JOIN lost_items l ON l.id=m.lost_item_id WHERE m.found_item_id=? AND l.user_id=? LIMIT 1',
      [foundItemId, req.user.id],
    );
    if (!matches.length) return res.status(403).json({ message: 'Claims can only be submitted for a possible match to one of your lost reports' });
    const [existing] = await db.query("SELECT id FROM claims WHERE found_item_id=? AND claimant_id=? AND status='Pending'", [foundItemId, req.user.id]);
    if (existing.length) return res.status(409).json({ message: 'You already have a pending claim for this item' });

    const [result] = await db.query(
      'INSERT INTO claims(found_item_id,claimant_id,proof_text,proof_image_url) VALUES(?,?,?,?)',
      [foundItemId, req.user.id, proofText, image(req, req.file)],
    );
    await db.query("INSERT INTO notifications(user_id,title,message,type) SELECT id,'New claim received',?, 'claim' FROM users WHERE role='Admin' AND status='Active'", [`A claim was submitted for ${item.title}`]);
    return res.status(201).json({ id: result.insertId, message: 'Claim submitted' });
  } catch (error) { return next(error); }
}

export async function myClaims(req, res, next) {
  try {
    const [rows] = await db.query(`${claimSql} WHERE c.claimant_id=? ORDER BY c.created_at DESC`, [req.user.id]);
    return res.json(rows);
  } catch (error) { return next(error); }
}

export async function claim(req, res, next) {
  try {
    const [rows] = await db.query(`${claimSql} WHERE c.id=?`, [req.params.id]);
    const result = rows[0];
    if (!result) return res.status(404).json({ message: 'Claim not found' });
    if (result.claimant_id !== req.user.id && req.user.role !== 'Admin') return res.status(403).json({ message: 'You do not have permission to view this claim' });
    return res.json(result);
  } catch (error) { return next(error); }
}

export async function getNotifications(req, res, next) {
  try {
    const [rows] = await db.query('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC', [req.user.id]);
    return res.json(rows);
  } catch (error) { return next(error); }
}

export async function readNotification(req, res, next) {
  try {
    const [result] = await db.query('UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    if (!result.affectedRows) return res.status(404).json({ message: 'Notification not found' });
    return res.json({ message: 'Marked as read' });
  } catch (error) { return next(error); }
}

export async function dashboard(req, res, next) {
  try {
    const [[lost], [found], [pending], [users], [matches], [activity]] = await Promise.all([
      db.query('SELECT COUNT(*) total FROM lost_items'),
      db.query('SELECT COUNT(*) total FROM found_items'),
      db.query("SELECT COUNT(*) total FROM claims WHERE status='Pending'"),
      db.query('SELECT COUNT(*) total FROM users'),
      db.query("SELECT COUNT(*) total FROM matches WHERE status='Suggested'"),
      db.query('SELECT created_at,action,entity_type,entity_id,details FROM admin_activity ORDER BY created_at DESC LIMIT 10').catch((error) => error.code === 'ER_NO_SUCH_TABLE' ? [[]] : Promise.reject(error)),
    ]);
    return res.json({ lost: lost.total, found: found.total, pendingClaims: pending.total, users: users.total, suggestedMatches: matches.total, activity });
  } catch (error) { return next(error); }
}

export async function adminClaims(req, res, next) {
  try {
    const [rows] = await db.query(`${claimSql} ORDER BY c.created_at DESC`);
    return res.json(rows);
  } catch (error) { return next(error); }
}

export async function reviewClaim(req, res, next) {
  try {
    const status = req.body.status;
    const note = String(req.body.admin_note || '').trim().slice(0, 10000) || null;
    if (!['Approved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Status must be Approved or Rejected' });
    const [rows] = await db.query(`${claimSql} WHERE c.id=?`, [req.params.id]);
    const claim = rows[0];
    if (!claim) return res.status(404).json({ message: 'Claim not found' });
    if (claim.status !== 'Pending') return res.status(409).json({ message: 'This claim has already been reviewed' });

    await db.query('UPDATE claims SET status=?,admin_note=?,reviewed_by=? WHERE id=?', [status, note, req.user.id, claim.id]);
    if (status === 'Approved') await db.query("UPDATE found_items SET status='Claimed' WHERE id=?", [claim.found_item_id]);
    await db.query('INSERT INTO notifications(user_id,title,message,type) VALUES(?,?,?,?)', [claim.claimant_id, 'Claim status update', `Your claim for ${claim.item} was ${status.toLowerCase()}.${note ? ` ${note}` : ''}`, 'claim']);
    await audit(req.user.id, `claim_${status.toLowerCase()}`, 'claim', claim.id, { reason: note });
    const [updated] = await db.query(`${claimSql} WHERE c.id=?`, [claim.id]);
    return res.json(updated[0]);
  } catch (error) { return next(error); }
}

export async function adminMatchingJobs(req, res, next) {
  try { return res.json(await getMatchingJobs(100)); } catch (error) { return next(error); }
}

export async function retryMatching(req, res, next) {
  try {
    const type = req.params.type;
    const id = Number(req.params.id);
    if (!['lost', 'found'].includes(type) || !Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid report reference' });
    const outcome = await runMatchingJob(type, id);
    await audit(req.user.id, 'matching_retry', type, id, outcome);
    return res.json({ message: 'Matching retry completed', ...outcome });
  } catch (error) { return next(error); }
}

export async function reviewMatch(req, res, next) {
  try {
    const status = req.body.status;
    const reason = String(req.body.reason || '').trim().slice(0, 10000) || null;
    const matchId = Number(req.params.id);
    if (!['Confirmed', 'Dismissed'].includes(status) || !Number.isInteger(matchId) || matchId < 1) return res.status(400).json({ message: 'Invalid match review request' });
    const [result] = await db.query(`UPDATE matches SET status=?,reviewed_by=?,reviewed_at=NOW(),review_reason=? WHERE id=? AND status='Suggested'`, [status, req.user.id, reason, matchId]);
    if (!result.affectedRows) {
      const [rows] = await db.query('SELECT id,status FROM matches WHERE id=?', [matchId]);
      if (!rows[0]) return res.status(404).json({ message: 'Match not found' });
      return res.status(409).json({ message: `This match has already been reviewed as ${rows[0].status}` });
    }
    await audit(req.user.id, `match_${status.toLowerCase()}`, 'match', matchId, { reason });
    const [rows] = await db.query('SELECT id,lost_item_id,found_item_id,score,status,reviewed_by,reviewed_at,review_reason FROM matches WHERE id=?', [matchId]);
    return res.json(rows[0]);
  } catch (error) { return next(error); }
}

export async function claimEvidence(req, res, next) {
  try {
    const claimId = Number(req.params.id);
    if (!Number.isInteger(claimId) || claimId < 1) return res.status(400).json({ message: 'Invalid claim' });
    const [rows] = await db.query('SELECT proof_image_url FROM claims WHERE id=?', [claimId]);
    const claim = rows[0];
    if (!claim) return res.status(404).json({ message: 'Claim not found' });
    if (!claim.proof_image_url) return res.status(404).json({ message: 'No supporting image was submitted' });
    const filename = path.basename(new URL(claim.proof_image_url).pathname);
    const filePath = path.resolve('uploads', filename);
    if (!fs.existsSync(filePath)) return res.status(404).json({ message: 'Supporting image is unavailable' });
    return res.sendFile(filePath);
  } catch (error) { return next(error); }
}

export async function adminOcrResults(req, res, next) {
  try {
    const [rows] = await db.query(`SELECT o.*, COALESCE(l.title,f.title) item_title
      FROM ocr_results o
      LEFT JOIN lost_items l ON o.report_type='lost' AND o.item_id=l.id
      LEFT JOIN found_items f ON o.report_type='found' AND o.item_id=f.id
      ORDER BY o.updated_at DESC LIMIT 100`);
    return res.json(rows.map((row) => ({ ...row, results: typeof row.results === 'string' ? JSON.parse(row.results || '[]') : row.results })));
  } catch (error) { return next(error); }
}

export async function adminUsers(req, res, next) {
  try {
    const [rows] = await db.query('SELECT id,name,email,role,department,student_id,status,created_at FROM users ORDER BY created_at DESC');
    return res.json(rows);
  } catch (error) { return next(error); }
}

export async function userStatus(req, res, next) {
  try {
    const status = req.body.status;
    const userId = Number(req.params.id);
    if (!['Active', 'Inactive'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    if (!Number.isInteger(userId) || userId < 1) return res.status(400).json({ message: 'Invalid user' });
    if (userId === req.user.id && status === 'Inactive') return res.status(400).json({ message: 'You cannot deactivate your own account' });
    const [result] = await db.query('UPDATE users SET status=? WHERE id=?', [status, userId]);
    if (!result.affectedRows) return res.status(404).json({ message: 'User not found' });
    await audit(req.user.id, `user_${status.toLowerCase()}`, 'user', userId);
    return res.json({ message: 'User updated' });
  } catch (error) { return next(error); }
}

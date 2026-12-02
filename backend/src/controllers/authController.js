import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import db from '../config/db.js';

const PUBLIC_ROLES = new Set(['Student', 'Faculty']);
const inviteAttempts = new Map();
const clean = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, department: u.department, student_id: u.student_id, status: u.status, initial: u.name?.[0]?.toUpperCase() || '?' });
const token = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });
const normalizedEmail = (email) => String(email || '').trim().toLowerCase();
const hashInvite = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const validPassword = (value) => typeof value === 'string' && value.length >= 8 && value.length <= 128;

export async function register(req, res, next) {
  try {
    const name = String(req.body.name || '').trim(); const email = normalizedEmail(req.body.email); const password = String(req.body.password || ''); const role = String(req.body.role || 'Student'); const department = String(req.body.department || '').trim() || null; const studentId = String(req.body.student_id || '').trim() || null;
    if (!name || !email || !password) return res.status(400).json({ message: 'Name, email and password are required' });
    if (name.length > 100 || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ message: 'Please provide a valid name and email address' });
    if (!validPassword(password)) return res.status(400).json({ message: 'Password must be between 8 and 128 characters' });
    if (!PUBLIC_ROLES.has(role)) return res.status(403).json({ message: 'Only Student or Faculty accounts can be registered here' });
    const [exists] = await db.query('SELECT id FROM users WHERE email=?', [email]); if (exists.length) return res.status(409).json({ message: 'An account with this email already exists' });
    const hash = await bcrypt.hash(password, 12); const [result] = await db.query('INSERT INTO users(name,email,password_hash,role,department,student_id) VALUES(?,?,?,?,?,?)', [name, email, hash, role, department, studentId]); const [rows] = await db.query('SELECT * FROM users WHERE id=?', [result.insertId]);
    return res.status(201).json({ token: token(rows[0]), user: clean(rows[0]) });
  } catch (error) { if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'An account with this email already exists' }); return next(error); }
}

export async function login(req, res, next) {
  try {
    const email = normalizedEmail(req.body.email); const password = String(req.body.password || ''); if (!email || !password) return res.status(400).json({ message: 'Email and password are required' });
    const [rows] = await db.query('SELECT * FROM users WHERE email=?', [email]); const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ message: 'Invalid email or password' });
    if (user.status !== 'Active') return res.status(403).json({ message: 'This account is not active' });
    return res.json({ token: token(user), user: clean(user) });
  } catch (error) { return next(error); }
}

export async function createAdminInvitation(req, res, next) {
  try {
    const email = normalizedEmail(req.body.email) || null; const requestedMinutes = Number(req.body.expires_in_minutes || process.env.ADMIN_INVITE_EXPIRY_MINUTES || 60); const minutes = Number.isInteger(requestedMinutes) ? Math.min(Math.max(requestedMinutes, 10), 24 * 60) : 60;
    if (email && !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ message: 'Please provide a valid invitation email' });
    const rawToken = crypto.randomBytes(32).toString('base64url'); const expiresAt = new Date(Date.now() + minutes * 60 * 1000);
    const [result] = await db.query('INSERT INTO admin_invitations(email,token_hash,expires_at,created_by) VALUES(?,?,?,?)', [email, hashInvite(rawToken), expiresAt, req.user.id]);
    await db.query('INSERT INTO admin_activity(admin_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)', [req.user.id, 'admin_invitation_created', 'admin_invitation', result.insertId, JSON.stringify({ email, expiresAt })]);
    return res.status(201).json({ id: result.insertId, token: rawToken, expires_at: expiresAt, email });
  } catch (error) { return next(error); }
}

function allowedInviteAttempt(req) {
  const key = req.ip || 'unknown'; const now = Date.now(); const current = inviteAttempts.get(key) || { count: 0, reset: now + 15 * 60 * 1000 };
  if (now > current.reset) { current.count = 0; current.reset = now + 15 * 60 * 1000; }
  current.count += 1; inviteAttempts.set(key, current); return current.count <= 10;
}

export async function registerAdminWithInvitation(req, res, next) {
  if (!allowedInviteAttempt(req)) return res.status(429).json({ message: 'Too many invitation attempts. Please try again later.' });
  const connection = await db.getConnection();
  try {
    const name = String(req.body.name || '').trim(); const email = normalizedEmail(req.body.email); const password = String(req.body.password || ''); const department = String(req.body.department || '').trim() || null; const adminId = String(req.body.student_id || '').trim() || null; const invitationToken = String(req.body.invitation_token || '');
    if (!name || !email || !password || !invitationToken) return res.status(400).json({ message: 'Name, email, password and invitation are required' });
    if (name.length > 100 || !/^\S+@\S+\.\S+$/.test(email) || !validPassword(password)) return res.status(400).json({ message: 'Please provide valid account details and a password between 8 and 128 characters' });
    await connection.beginTransaction();
    const [invites] = await connection.query('SELECT * FROM admin_invitations WHERE token_hash=? FOR UPDATE', [hashInvite(invitationToken)]); const invite = invites[0];
    if (!invite || invite.consumed_at || new Date(invite.expires_at) <= new Date() || (invite.email && invite.email !== email)) { await connection.rollback(); return res.status(400).json({ message: 'This administrator invitation is invalid, expired, already used, or assigned to another email' }); }
    const [exists] = await connection.query('SELECT id FROM users WHERE email=?', [email]); if (exists.length) { await connection.rollback(); return res.status(409).json({ message: 'An account with this email already exists' }); }
    const passwordHash = await bcrypt.hash(password, 12); const [created] = await connection.query('INSERT INTO users(name,email,password_hash,role,department,student_id) VALUES(?,?,?,?,?,?)', [name, email, passwordHash, 'Admin', department, adminId]);
    await connection.query('UPDATE admin_invitations SET consumed_at=NOW(),consumed_by=? WHERE id=? AND consumed_at IS NULL', [created.insertId, invite.id]);
    await connection.query('INSERT INTO admin_activity(admin_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?)', [invite.created_by, 'admin_invitation_consumed', 'user', created.insertId, JSON.stringify({ invitationId: invite.id, email })]);
    await connection.commit(); const [rows] = await connection.query('SELECT * FROM users WHERE id=?', [created.insertId]); return res.status(201).json({ token: token(rows[0]), user: clean(rows[0]) });
  } catch (error) { await connection.rollback(); return next(error); } finally { connection.release(); }
}

export async function me(req, res) { return res.json(clean(req.user)); }

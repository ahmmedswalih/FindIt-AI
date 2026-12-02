import jwt from 'jsonwebtoken';
import db from '../config/db.js';

// Tokens identify an account only. Current role and account status are always read
// from MySQL so a changed role or disabled account takes effect immediately.
export async function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return res.status(401).json({ message: 'Authentication required' });

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const [rows] = await db.query(
      'SELECT id, name, email, role, department, student_id, status FROM users WHERE id=?',
      [payload.id],
    );
    const user = rows[0];
    if (!user || user.status !== 'Active') return res.status(401).json({ message: 'Authentication required' });
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
}

export const allowRoles = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ message: 'You do not have permission to perform this action' });
  }
  next();
};

export const reporter = allowRoles('Student', 'Faculty');
export const admin = allowRoles('Admin');

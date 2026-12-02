import bcrypt from 'bcrypt';
import db from '../config/db.js';

const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || '');
const name = String(process.env.BOOTSTRAP_ADMIN_NAME || 'Initial Administrator').trim();

if (!email || !password || !/^\S+@\S+\.\S+$/.test(email) || password.length < 8) {
  console.error('Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (8+ characters) in this PowerShell session.');
  process.exitCode = 1;
} else {
  try {
    const [[existingAdmin]] = await db.query("SELECT id FROM users WHERE role='Admin' LIMIT 1");
    if (existingAdmin) throw new Error('An Admin account already exists. Use an Admin invitation instead.');
    const [[existingEmail]] = await db.query('SELECT id FROM users WHERE email=?', [email]);
    if (existingEmail) throw new Error('This email already belongs to an account.');
    const passwordHash = await bcrypt.hash(password, 12);
    await db.query("INSERT INTO users(name,email,password_hash,role,status) VALUES(?,?,?,'Admin','Active')", [name.slice(0, 100), email, passwordHash]);
    console.log('Initial Admin account created. Remove the bootstrap environment variables from this shell.');
  } catch (error) {
    console.error(`Bootstrap failed: ${error.message}`);
    process.exitCode = 1;
  } finally { await db.end(); }
}

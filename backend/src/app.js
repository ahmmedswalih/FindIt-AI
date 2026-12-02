import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import api from './routes/api.js';
import db from './config/db.js';

dotenv.config();
const app = express();
app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173' }));
app.use(express.json({ limit: '1mb' }));
// Report photographs remain available at their existing URLs. Claim proof images are
// excluded from this public path and served only through the Admin-authorized endpoint.
app.get('/uploads/:filename', async (req, res, next) => {
  try {
    const filename = path.basename(req.params.filename);
    if (filename !== req.params.filename) return res.status(404).end();
    const [claims] = await db.query('SELECT id FROM claims WHERE proof_image_url LIKE ? LIMIT 1', [`%/uploads/${filename}`]);
    if (claims.length) return res.status(404).end();
    return res.sendFile(path.resolve('uploads', filename), (error) => { if (error && !res.headersSent) next(error); });
  } catch (error) { return next(error); }
});
app.use('/api', api);
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.use((err, req, res, next) => {
  console.error(err);
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ message: 'Image must be smaller than 5MB' });
  if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ message: 'Invalid JSON request body' });
  if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'This record already exists' });
  return res.status(500).json({ message: 'Server error' });
});
export default app;

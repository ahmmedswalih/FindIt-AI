import db from '../config/db.js';
import { queueMatchingJob, getMatchesForUser, deleteItemVector } from '../services/matchingService.js';

const table = (type) => (type === 'lost' ? 'lost_items' : 'found_items');
const imageUrl = (req, file) => (file ? `${req.protocol}://${req.get('host')}/uploads/${file.filename}` : null);
const select = (type) => `SELECT i.*, '${type}' AS report_type, u.name reporter_name FROM ${table(type)} i JOIN users u ON i.user_id=u.id`;
const text = (value, max) => String(value || '').trim().slice(0, max);

async function mayView(req, type, item) {
  if (req.user.role === 'Admin' || item.user_id === req.user.id) return true;
  const field = type === 'lost' ? 'lost_item_id' : 'found_item_id';
  const [rows] = await db.query(
    `SELECT m.id FROM matches m
     JOIN lost_items l ON l.id=m.lost_item_id
     JOIN found_items f ON f.id=m.found_item_id
     WHERE m.${field}=? AND (l.user_id=? OR f.user_id=?) LIMIT 1`,
    [item.id, req.user.id, req.user.id],
  );
  return rows.length > 0;
}

export async function create(req, res, next) {
  try {
    const type = req.params.type;
    const title = text(req.body.title, 150);
    const category = text(req.body.category, 60);
    const description = text(req.body.description, 10000);
    const location = text(req.body.location, 150);
    const itemDate = req.body.item_date;
    if (!title || !category || !description || !location || !itemDate || Number.isNaN(Date.parse(itemDate))) {
      return res.status(400).json({ message: 'Valid title, category, description, location and date are required' });
    }
    const [result] = await db.query(
      `INSERT INTO ${table(type)}(user_id,title,category,description,location,item_date,image_url) VALUES(?,?,?,?,?,?,?)`,
      [req.user.id, title, category, description, location, itemDate, imageUrl(req, req.file)],
    );
    const [rows] = await db.query(`${select(type)} WHERE i.id=?`, [result.insertId]);
    res.status(201).json(rows[0]);
    void queueMatchingJob(type, result.insertId).catch((error) => console.error(`Could not queue matching for ${type}:${result.insertId}:`, error));

  } catch (error) { next(error); }
}

export async function list(req, res, next) {
  try {
    const type = req.params.type;
    const isAdmin = req.user.role === 'Admin';
    const sql = `${select(type)}${isAdmin ? '' : ' WHERE i.user_id=?'} ORDER BY i.created_at DESC`;
    const [rows] = await db.query(sql, isAdmin ? [] : [req.user.id]);
    res.json(rows);
  } catch (error) { next(error); }
}

export async function one(req, res, next) {
  try {
    const type = req.params.type;
    const [rows] = await db.query(`${select(type)} WHERE i.id=?`, [req.params.id]);
    const item = rows[0];
    if (!item) return res.status(404).json({ message: 'Item not found' });
    if (!(await mayView(req, type, item))) return res.status(403).json({ message: 'You do not have permission to view this report' });
    return res.json(item);
  } catch (error) { return next(error); }
}

export async function update(req, res, next) {
  try {
    const type = req.params.type;
    const [oldRows] = await db.query(`SELECT * FROM ${table(type)} WHERE id=?`, [req.params.id]);
    const old = oldRows[0];
    if (!old) return res.status(404).json({ message: 'Item not found' });
    if (old.user_id !== req.user.id && req.user.role !== 'Admin') return res.status(403).json({ message: 'You do not have permission to update this report' });

    const values = {
      title: req.body.title === undefined ? old.title : text(req.body.title, 150),
      category: req.body.category === undefined ? old.category : text(req.body.category, 60),
      description: req.body.description === undefined ? old.description : text(req.body.description, 10000),
      location: req.body.location === undefined ? old.location : text(req.body.location, 150),
      itemDate: req.body.item_date === undefined ? old.item_date : req.body.item_date,
      status: old.status,
      image: req.file ? imageUrl(req, req.file) : old.image_url,
    };
    if (!values.title || !values.category || !values.description || !values.location || Number.isNaN(Date.parse(values.itemDate))) {
      return res.status(400).json({ message: 'Report fields are invalid' });
    }
    if (req.user.role === 'Admin' && req.body.status) values.status = req.body.status;
    const allowedStatuses = type === 'lost' ? ['Open', 'Matched', 'Claimed', 'Closed'] : ['Pending', 'Claimed', 'Returned', 'Closed'];
    if (!allowedStatuses.includes(values.status)) return res.status(400).json({ message: 'Invalid report status' });

    await db.query(
      `UPDATE ${table(type)} SET title=?,category=?,description=?,location=?,item_date=?,status=?,image_url=? WHERE id=?`,
      [values.title, values.category, values.description, values.location, values.itemDate, values.status, values.image, req.params.id],
    );
    const [rows] = await db.query(`${select(type)} WHERE i.id=?`, [req.params.id]);
    res.json(rows[0]);
    void queueMatchingJob(type, Number(req.params.id)).catch((error) => console.error(`Could not queue matching for ${type}:${req.params.id}:`, error));

  } catch (error) { next(error); }
}

export async function remove(req, res, next) {
  try {
    const type = req.params.type;
    const [result] = await db.query(
      `DELETE FROM ${table(type)} WHERE id=? AND (user_id=? OR ?='Admin')`,
      [req.params.id, req.user.id, req.user.role],
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Item not found or not allowed' });
    res.status(204).end();
    deleteItemVector(type, req.params.id);
  } catch (error) { next(error); }
}

export async function matches(req, res, next) {
  try {
    res.json({ status: 'AI Matching active', matches: await getMatchesForUser(req.user.id, req.user.role === 'Admin') });
  } catch (error) { next(error); }
}

// Search intentionally returns only the caller's reports. Potential-match access is
// handled by /items/matches and the guarded item detail route, avoiding broad private report disclosure.
export async function search(req, res, next) {
  try {
    const query = text(req.query.q, 100);
    const category = text(req.query.category, 60);
    const location = text(req.query.location, 100);
    const fetch = async (type) => {
      let where = ' WHERE i.user_id=? AND (i.title LIKE ? OR i.description LIKE ?)';
      const args = [req.user.id, `%${query}%`, `%${query}%`];
      if (category) { where += ' AND i.category=?'; args.push(category); }
      if (location) { where += ' AND i.location LIKE ?'; args.push(`%${location}%`); }
      const [rows] = await db.query(`${select(type)}${where} ORDER BY i.created_at DESC`, args);
      return rows;
    };
    const [lost, found] = await Promise.all([fetch('lost'), fetch('found')]);
    res.json({ lost, found, items: [...lost, ...found] });
  } catch (error) { next(error); }
}

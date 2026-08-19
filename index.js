// EventBase — Mission 9, Chapter 7
// Advanced Backend Project 1: everything below is implementation of what
// Ch1-3 already taught, wired into one project. Sections match the lesson
// checklist. Only two things in here are genuinely new: the RSVP feature,
// and the event_date from/to filter.
let express = require('express');
let app = express();

const { Pool, types } = require('pg');
require('dotenv').config();
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { supabase } = require('./supabaseClient');
const { validateSignup, validateEvent } = require('./validation');

// pg's default DATE parser returns a JS Date object (midnight UTC), which
// JSON.stringify then turns into a full timestamp string and can shift a
// day depending on the reader's timezone. event_date is meant to be read as
// plain YYYY-MM-DD, so keep it a string end to end.
types.setTypeParser(1082, (val) => val);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// security baseline (Ch6), minus account locking and helmet — neither taught
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || 'http://localhost:5173' }));
app.use(express.json({ limit: process.env.BODY_SIZE_LIMIT || '10kb' }));

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use(generalLimiter);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
});

// ================= Auth =================
async function signup(req, res) {
  const { email, password } = req.body;
  const errors = validateSignup({ email, password });
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });

  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) {
    if (error.message.includes('already registered')) {
      return res.status(409).json({ error: 'Email already in use' });
    }
    return res.status(400).json({ error: error.message });
  }
  res.status(201).json({ user: data.user });
}

async function login(req, res) {
  const { email, password } = req.body;
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return res.status(401).json({ error: error.message });
  res.json({ session: data.session });
}
// Google login needs zero backend code — the frontend calls
// supabase.auth.signInWithOAuth({ provider: 'google' }) directly, and
// Supabase handles the rest (see Ch1's GOOGLE_OAUTH.md).

// ================= Check auth =================
async function verifySupabaseSession(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ error: 'Missing Authorization header' });
  const token = auth.split(' ')[1];
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return res.status(401).json({ error: 'Invalid or expired session' });
  req.user = {
    userId: data.user.id,
    email: data.user.email,
    role: data.user.app_metadata?.role || 'user',
  };
  next();
}

function requireRole(role) {
  return (req, res, next) => {
    if (req.user.role !== role) return res.status(403).json({ error: `Requires the '${role}' role` });
    next();
  };
}

async function whoami(req, res) {
  res.json({ userId: req.user.userId, email: req.user.email, role: req.user.role });
}

// ================= GET route =================
const SORTABLE_FIELDS = { event_date: 'events.event_date', created_at: 'events.created_at' };

// FILTER -> SORT -> PAGINATE, same fixed order as Ch3. organizer is the
// author-filter equivalent; from/to (event_date range) is this chapter's
// new addition, everything else reuses the taught pattern.
function buildEventsQuery(req) {
  const { organizer, from, to, sort, order } = req.query;

  const conditions = [];
  const values = [];
  if (organizer) { values.push(organizer); conditions.push(`users.username = $${values.length}`); }
  if (from) { values.push(from); conditions.push(`events.event_date >= $${values.length}`); }
  if (to) { values.push(to); conditions.push(`events.event_date <= $${values.length}`); }
  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const sortColumn = SORTABLE_FIELDS[sort] || 'events.event_date';
  const sortOrder = String(order).toLowerCase() === 'desc' ? 'DESC' : 'ASC'; // default: soonest first

  let page = parseInt(req.query.page, 10);
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isInteger(page) || page < 1) page = 1;
  if (!Number.isInteger(limit) || limit < 1) limit = 10;
  if (limit > 50) limit = 50;
  const offset = (page - 1) * limit;

  return {
    whereClause, values, sortColumn, sortOrder, page, limit, offset,
    sort: sort in SORTABLE_FIELDS ? sort : 'event_date',
  };
}

async function getEventsV1(req, res) {
  try {
    const { whereClause, values, sortColumn, sortOrder, page, limit, offset, sort } = buildEventsQuery(req);

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM events JOIN users ON events.organizer_id = users.id ${whereClause}`,
      values
    );
    const totalCount = parseInt(countResult.rows[0].count, 10);

    const listValues = [...values, limit, offset];
    const result = await pool.query(
      `SELECT events.id, events.title, events.description, events.category,
              events.event_date, events.location, events.created_at,
              users.username AS organizer
       FROM events JOIN users ON events.organizer_id = users.id
       ${whereClause}
       ORDER BY ${sortColumn} ${sortOrder}
       LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
      listValues
    );

    res.json({
      events: result.rows,
      page, limit, totalCount,
      totalPages: totalCount === 0 ? 1 : Math.ceil(totalCount / limit),
      sort, order: sortOrder.toLowerCase(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

// [API versioning] the ONLY thing that changes in v2: organizer comes back as
// {id, username} instead of a flat username string. Filter/sort/paginate are
// identical to v1 — this is the "your frontend dev just told you" breaking change.
async function getEventsV2(req, res) {
  try {
    const { whereClause, values, sortColumn, sortOrder, page, limit, offset, sort } = buildEventsQuery(req);

    const countResult = await pool.query(
      `SELECT COUNT(*) FROM events JOIN users ON events.organizer_id = users.id ${whereClause}`,
      values
    );
    const totalCount = parseInt(countResult.rows[0].count, 10);

    const listValues = [...values, limit, offset];
    const result = await pool.query(
      `SELECT events.id, events.title, events.description, events.category,
              events.event_date, events.location, events.created_at,
              users.id AS organizer_id, users.username AS organizer_username
       FROM events JOIN users ON events.organizer_id = users.id
       ${whereClause}
       ORDER BY ${sortColumn} ${sortOrder}
       LIMIT $${listValues.length - 1} OFFSET $${listValues.length}`,
      listValues
    );

    const events = result.rows.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category,
      event_date: row.event_date,
      location: row.location,
      created_at: row.created_at,
      organizer: { id: row.organizer_id, username: row.organizer_username },
    }));

    res.json({
      events, page, limit, totalCount,
      totalPages: totalCount === 0 ? 1 : Math.ceil(totalCount / limit),
      sort, order: sortOrder.toLowerCase(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

// ---- events: create / update / delete — shared, unaffected by versioning ----
async function createEvent(req, res) {
  const { errors, clean } = validateEvent(req.body, { requireAll: true });
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  try {
    const result = await pool.query(
      `INSERT INTO events (title, description, category, event_date, location, organizer_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [clean.title, clean.description || null, clean.category || null, clean.event_date, clean.location || null, req.user.userId]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

async function updateEvent(req, res) {
  const { errors, clean } = validateEvent(req.body, { requireAll: false });
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  try {
    const result = await pool.query(
      `UPDATE events SET
         title = COALESCE($1, title),
         description = COALESCE($2, description),
         category = COALESCE($3, category),
         event_date = COALESCE($4, event_date),
         location = COALESCE($5, location)
       WHERE id = $6 AND organizer_id = $7 RETURNING *`,
      [clean.title, clean.description, clean.category, clean.event_date, clean.location, req.params.id, req.user.userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found, or not yours to edit' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

async function deleteEvent(req, res) {
  try {
    const result = await pool.query(
      'DELETE FROM events WHERE id = $1 AND organizer_id = $2 RETURNING *',
      [req.params.id, req.user.userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found, or not yours to delete' });
    }
    res.json({ deleted: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

async function forceDeleteEvent(req, res) {
  try {
    const result = await pool.query(
      'DELETE FROM events WHERE id = $1 RETURNING *',
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }
    res.json({ deleted: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

// ================= New: RSVP =================
async function joinEvent(req, res) {
  try {
    const result = await pool.query(
      `INSERT INTO joined_events (event_id, user_id) VALUES ($1, $2)
       ON CONFLICT (event_id, user_id) DO NOTHING RETURNING *`,
      [req.params.id, req.user.userId]
    );
    if (result.rows.length === 0) {
      return res.status(409).json({ error: 'Already joined this event' });
    }
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23503') { // FK violation — event_id doesn't exist
      return res.status(404).json({ error: 'Event not found' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

async function leaveEvent(req, res) {
  try {
    const result = await pool.query(
      'DELETE FROM joined_events WHERE event_id = $1 AND user_id = $2 RETURNING *',
      [req.params.id, req.user.userId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "You haven't joined this event" });
    }
    res.json({ left: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

async function getJoinedEvents(req, res) {
  try {
    const result = await pool.query(
      `SELECT events.id, events.title, events.description, events.category,
              events.event_date, events.location, joined_events.joined_at
       FROM joined_events JOIN events ON joined_events.event_id = events.id
       WHERE joined_events.user_id = $1
       ORDER BY events.event_date ASC`,
      [req.user.userId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  }
}

// ================= V1 and V2, simulate breaking change =================
// Only getEvents differs (organizer shape). Every other route is the exact
// same handler function, mounted on both routers untouched.
const v1 = express.Router();
v1.post('/auth/signup', signup);
v1.post('/auth/login', loginLimiter, login);
v1.get('/whoami', verifySupabaseSession, whoami);
v1.get('/events', getEventsV1);
v1.post('/events', verifySupabaseSession, createEvent);
v1.patch('/events/:id', verifySupabaseSession, updateEvent);
v1.delete('/events/:id', verifySupabaseSession, deleteEvent);
v1.delete('/events/:id/force', verifySupabaseSession, requireRole('admin'), forceDeleteEvent);
v1.post('/events/:id/join', verifySupabaseSession, joinEvent);
v1.delete('/events/:id/join', verifySupabaseSession, leaveEvent);
v1.get('/me/joined-events', verifySupabaseSession, getJoinedEvents);

const v2 = express.Router();
v2.post('/auth/signup', signup);
v2.post('/auth/login', loginLimiter, login);
v2.get('/whoami', verifySupabaseSession, whoami);
v2.get('/events', getEventsV2);
v2.post('/events', verifySupabaseSession, createEvent);
v2.patch('/events/:id', verifySupabaseSession, updateEvent);
v2.delete('/events/:id', verifySupabaseSession, deleteEvent);
v2.delete('/events/:id/force', verifySupabaseSession, requireRole('admin'), forceDeleteEvent);
v2.post('/events/:id/join', verifySupabaseSession, joinEvent);
v2.delete('/events/:id/join', verifySupabaseSession, leaveEvent);
v2.get('/me/joined-events', verifySupabaseSession, getJoinedEvents);

app.use('/api/v1', v1);
app.use('/api/v2', v2);

app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({ error: 'Request body exceeds the size limit.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`EventBase API listening on port ${PORT}`);
});

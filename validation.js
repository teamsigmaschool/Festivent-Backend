// EventBase — Mission 9, Chapter 7
// Same split as Ch6: validation REJECTS bad input, sanitization CLEANS input
// that's allowed through. validateEvent is reused for both create (every
// field required) and update (fields optional, but still checked if present)
// — same shape as Ch6's validatePost.

function sanitizeText(value) {
  if (typeof value !== 'string') return value;
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/<[^>]*>/g, '');
}

function validateSignup({ email, password }) {
  const errors = [];
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    errors.push('a valid email is required');
  }
  if (typeof password !== 'string' || password.length < 8) {
    errors.push('password must be at least 8 characters');
  } else if (!/[0-9]/.test(password)) {
    errors.push('password must contain at least one number');
  }
  return errors;
}

// event_date validation is the one new rule this chapter adds: real DATE
// type, must be today or later. No other automation (no auto-delete, no
// cron) — just the input check at write time.
function validateEvent(body, { requireAll = true } = {}) {
  const errors = [];
  const clean = {};

  if (body.title !== undefined) {
    clean.title = sanitizeText(body.title);
    if (!clean.title) errors.push('title cannot be empty');
    else if (clean.title.length > 200) errors.push('title must be 200 characters or fewer');
  } else if (requireAll) {
    errors.push('title is required');
  }

  if (body.description !== undefined) {
    clean.description = sanitizeText(body.description);
    if (clean.description.length > 2000) errors.push('description must be 2000 characters or fewer');
  }

  if (body.category !== undefined) {
    clean.category = sanitizeText(body.category);
    if (clean.category.length > 50) errors.push('category must be 50 characters or fewer');
  }

  if (body.location !== undefined) {
    clean.location = sanitizeText(body.location);
    if (clean.location.length > 200) errors.push('location must be 200 characters or fewer');
  }

  if (body.event_date !== undefined) {
    const today = new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.event_date)) {
      errors.push('event_date must be in YYYY-MM-DD format');
    } else if (body.event_date < today) {
      errors.push('event_date cannot be before today');
    } else {
      clean.event_date = body.event_date;
    }
  } else if (requireAll) {
    errors.push('event_date is required');
  }

  return { errors, clean };
}

module.exports = { sanitizeText, validateSignup, validateEvent };

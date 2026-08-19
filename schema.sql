-- EventBase — Mission 9, Chapter 7
-- Run this in Supabase's SQL Editor.

-- ================= Auth =================
-- Account vs User: users.id references Supabase's own auth.users (UUID),
-- not a separate SERIAL id. Ported from Chapter 6 v4's fix from the start,
-- instead of inheriting the bug Ch1-3's own schema still has.
CREATE TABLE users (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username TEXT,
    role VARCHAR(20) NOT NULL DEFAULT 'user'
);

CREATE FUNCTION handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users (id, username)
  VALUES (NEW.id, NEW.email)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION handle_new_user();

-- One-time backfill, in case any accounts already exist before this trigger did
INSERT INTO public.users (id, username)
SELECT id, email FROM auth.users
ON CONFLICT (id) DO NOTHING;

-- ================= GET route =================
CREATE TABLE events (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    category TEXT,
    event_date DATE NOT NULL,
    location TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    organizer_id UUID REFERENCES users(id)
);

-- ================= New: RSVP =================
CREATE TABLE joined_events (
    id SERIAL PRIMARY KEY,
    event_id INT REFERENCES events(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(event_id, user_id)
);

CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  name       TEXT,
  unit       TEXT NOT NULL DEFAULT 'lb' CHECK (unit IN ('lb','kg')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE exercises (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  muscle_group TEXT,
  created_by   TEXT REFERENCES users(id),
  UNIQUE (name, created_by)
);

CREATE TABLE workouts (
  id         INTEGER PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at   TEXT,
  note       TEXT
);
CREATE INDEX idx_workouts_user ON workouts(user_id, started_at DESC);

CREATE TABLE sets (
  id          INTEGER PRIMARY KEY,
  workout_id  INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  set_number  INTEGER NOT NULL,
  reps        INTEGER NOT NULL CHECK (reps > 0),
  weight      REAL NOT NULL CHECK (weight >= 0),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sets_workout  ON sets(workout_id);
CREATE INDEX idx_sets_exercise ON sets(exercise_id);

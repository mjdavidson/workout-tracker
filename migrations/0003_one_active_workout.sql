CREATE UNIQUE INDEX idx_workouts_one_active ON workouts(user_id) WHERE ended_at IS NULL;

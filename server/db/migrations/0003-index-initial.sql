-- Індекси лише для швидкодії (ADR 014): окремий крок, не на старті процесу.

CREATE INDEX IF NOT EXISTS expenses_category_spent_at ON expenses (category_id, spent_at);
CREATE INDEX IF NOT EXISTS expenses_spent_at ON expenses (spent_at);
CREATE INDEX IF NOT EXISTS idempotency_keys_created_at ON idempotency_keys (created_at);

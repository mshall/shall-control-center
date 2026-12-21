-- 0046_compute_worker_tokens — per-node worker authentication tokens (hash only).
ALTER TABLE compute_nodes ADD COLUMN worker_token_hash TEXT;
ALTER TABLE compute_nodes ADD COLUMN worker_token_issued_at TEXT;

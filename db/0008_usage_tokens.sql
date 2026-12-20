-- Token counts per call, so the AI cost page can show what each AI used and,
-- where a price is known, what it cost. NULL on rows from before this change.
ALTER TABLE usage_ledger ADD COLUMN input_tokens INTEGER;
ALTER TABLE usage_ledger ADD COLUMN output_tokens INTEGER;

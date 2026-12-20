-- Each invite can carry the name of who it's for, shown in the invite list.
ALTER TABLE invites ADD COLUMN label TEXT;

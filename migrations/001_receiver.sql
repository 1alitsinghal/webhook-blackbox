create table if not exists receipts(id uuid primary key, body jsonb not null, receipt uuid unique default gen_random_uuid(), at timestamptz default now());
create table if not exists effects(id uuid, at timestamptz default now(), receipt uuid unique references receipts(receipt));
create index if not exists effect_id on effects(id);

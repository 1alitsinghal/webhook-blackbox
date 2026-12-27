create table if not exists events(
 id uuid primary key default gen_random_uuid(), scope text, token text, body jsonb not null,
 targets text[] not null, accepted timestamptz default now(), unique(scope,token));
create table if not exists deliveries(
 id uuid primary key default gen_random_uuid(), event uuid references events not null, target text not null,
 state text default 'pending' check(state in ('pending','leased','unknown','done','dead')),
 due timestamptz default now(), gen int default 0, tries int default 0, unique(event,target));
create index if not exists due_work on deliveries(due) where state in ('pending','leased','unknown');
create table if not exists attempts(
 id uuid references deliveries, gen int, worker text, started timestamptz default now(),
 finished timestamptz, outcome text default 'open', status int, reason text, stale boolean default false,
 primary key(id,gen));
create table if not exists replays(id uuid references deliveries, gen int, actor text, at timestamptz default now(), primary key(id,gen));

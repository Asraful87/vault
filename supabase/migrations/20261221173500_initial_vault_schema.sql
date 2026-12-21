create table if not exists public.owner_profile (
  id uuid primary key,
  encrypted_profile bytea not null,
  avatar_object_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.vault_sessions (
  id uuid primary key,
  owner_id uuid not null references public.owner_profile(id) on delete cascade,
  session_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip_hash text,
  user_agent_hash text,
  created_at timestamptz not null default now()
);

create table if not exists public.login_attempts (
  id uuid primary key default gen_random_uuid(),
  ip_hash text,
  success boolean not null,
  attempted_at timestamptz not null default now()
);

create table if not exists public.vault_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owner_profile(id) on delete cascade,
  encrypted_metadata bytea not null,
  object_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.file_encryption (
  vault_item_id uuid primary key references public.vault_items(id) on delete cascade,
  wrapped_file_key text not null,
  wrapping_key_id text not null,
  iv text not null,
  auth_tag_length integer not null default 128
);

create table if not exists public.vault_keys (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owner_profile(id) on delete cascade,
  key_type text not null,
  salt text not null,
  version integer not null,
  wrapped_vault_key text,
  kdf_parameters jsonb not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  unique(owner_id, version)
);

create table if not exists public.vault_shares (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owner_profile(id) on delete cascade,
  item_id uuid not null references public.vault_items(id) on delete cascade,
  public_id text not null unique,
  permission text not null check (permission in ('view', 'download')),
  password_hash text,
  wrapped_file_key text,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references public.owner_profile(id) on delete set null,
  action text not null,
  item_id uuid,
  ip_hash text,
  success boolean not null,
  created_at timestamptz not null default now()
);

alter table public.owner_profile enable row level security;
alter table public.vault_sessions enable row level security;
alter table public.login_attempts enable row level security;
alter table public.vault_items enable row level security;
alter table public.file_encryption enable row level security;
alter table public.vault_keys enable row level security;
alter table public.vault_shares enable row level security;
alter table public.audit_events enable row level security;

create policy "owner profile access" on public.owner_profile
  using (id = auth.uid()) with check (id = auth.uid());

create policy "owner vault item access" on public.vault_items
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "owner file encryption access" on public.file_encryption
  using (exists (
    select 1 from public.vault_items i
    where i.id = vault_item_id and i.owner_id = auth.uid()
  ));

create policy "owner key access" on public.vault_keys
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "owner share access" on public.vault_shares
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create policy "owner audit access" on public.audit_events
  using (owner_id = auth.uid());

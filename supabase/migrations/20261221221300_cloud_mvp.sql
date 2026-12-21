create table if not exists public.cloud_vault_config (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  format_version integer not null check (format_version = 1),
  kdf_salt text not null,
  wrapped_vmk text not null,
  wrap_iv text not null,
  kdf_iterations integer not null check (kdf_iterations between 100000 and 2000000),
  recovery_wrapped_vmk text not null,
  recovery_iv text not null,
  pending_kdf_salt text,
  pending_wrapped_vmk text,
  pending_wrap_iv text,
  pending_kdf_iterations integer check (
    pending_kdf_iterations is null or pending_kdf_iterations between 100000 and 2000000
  ),
  check (
    (pending_kdf_salt is null and pending_wrapped_vmk is null and pending_wrap_iv is null
      and pending_kdf_iterations is null)
    or (pending_kdf_salt is not null and pending_wrapped_vmk is not null and pending_wrap_iv is not null
      and pending_kdf_iterations is not null)
  ),
  created_at timestamptz not null default now()
);

create table if not exists public.cloud_vault_items (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  item_kind text not null check (item_kind in ('file', 'folder')),
  encrypted_metadata text not null,
  metadata_iv text not null,
  status text not null check (status in ('uploading', 'complete', 'deleting')),
  chunk_count integer not null default 0 check (chunk_count between 0 and 1024),
  chunk_size integer not null default 0 check (chunk_size between 0 and 4194304),
  data_length bigint not null default 0 check (data_length >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_id),
  check (
    (item_kind = 'folder' and status = 'complete' and chunk_count = 0 and data_length = 0)
    or (item_kind = 'file' and chunk_count > 0 and chunk_size = 4194304)
  )
);

create table if not exists public.cloud_vault_chunks (
  item_id uuid not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  chunk_index integer not null check (chunk_index between 0 and 1023),
  object_key text not null unique,
  ciphertext_bytes integer not null check (ciphertext_bytes between 16 and 4194320),
  ciphertext_sha256 text not null check (ciphertext_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key (item_id, chunk_index),
  foreign key (item_id, owner_id)
    references public.cloud_vault_items(id, owner_id) on delete cascade
);

alter table public.cloud_vault_config enable row level security;
alter table public.cloud_vault_config force row level security;
alter table public.cloud_vault_items enable row level security;
alter table public.cloud_vault_items force row level security;
alter table public.cloud_vault_chunks enable row level security;
alter table public.cloud_vault_chunks force row level security;

create policy "owner manages vault config"
  on public.cloud_vault_config for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "owner manages vault items"
  on public.cloud_vault_items for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "owner manages vault chunks"
  on public.cloud_vault_chunks for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and exists (
      select 1 from public.cloud_vault_items i
      where i.id = item_id and i.owner_id = (select auth.uid())
    )
  );

revoke all on public.cloud_vault_config, public.cloud_vault_items, public.cloud_vault_chunks from anon;
grant select, insert, update, delete on public.cloud_vault_config, public.cloud_vault_items, public.cloud_vault_chunks to authenticated;

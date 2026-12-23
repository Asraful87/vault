-- Phase 2.3: rename, move, favorites, trash and restore.
-- The historical migrations are intentionally untouched; this file is additive.

-- 1. Allow the explicit 'trashed' lifecycle state on items.
alter table public.cloud_vault_items
  drop constraint cloud_vault_items_check,
  drop constraint cloud_vault_items_status_check;

alter table public.cloud_vault_items
  add constraint cloud_vault_items_status_check
    check (status in ('uploading', 'complete', 'deleting', 'trashed')),
  add constraint cloud_vault_items_kind_status_check
    check (
      (item_kind = 'folder' and status in ('complete', 'trashed') and chunk_count = 0 and data_length = 0)
      or (item_kind = 'file' and status in ('uploading', 'complete', 'deleting', 'trashed') and chunk_count > 0 and chunk_size = 4194304)
    );

-- 2. Replace the parent validation trigger so that indexed rows may change
--    their parent reference (move) while the destination folder is still
--    validated and full-ancestry cycle checks are enforced. Unindexed rows
--    must keep a null parent reference. A transaction-scoped advisory lock
--    serializes parent validation against concurrent moves.
create or replace function public.cloud_vault_validate_parent()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  parent_kind text;
  creates_cycle boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('cloud_vault_items parent validation', 0));
  if not new.parent_indexed then
    if new.parent_id is not null then
      raise exception 'unindexed vault items cannot set a parent reference';
    end if;
    return new;
  end if;

  if new.parent_id is null then
    return new;
  end if;

  if new.parent_id = new.id then
    raise exception 'a vault item cannot be its own parent';
  end if;

  select item_kind
    into parent_kind
    from public.cloud_vault_items
   where id = new.parent_id
     and owner_id = new.owner_id;

  if parent_kind is distinct from 'folder' then
    raise exception 'a vault parent reference must point to an existing folder';
  end if;

  with recursive ancestry(id, parent_id) as (
    select id, parent_id
      from public.cloud_vault_items
     where id = new.parent_id
       and owner_id = new.owner_id
    union all
    select parent.id, parent.parent_id
      from public.cloud_vault_items parent
      join ancestry on parent.id = ancestry.parent_id
     where parent.owner_id = new.owner_id
       and parent.parent_id is not null
  )
  select exists (select 1 from ancestry where id = new.id)
    into creates_cycle;

  if creates_cycle then
    raise exception 'vault folder relationships cannot contain cycles';
  end if;

  return new;
end;
$$;

-- 3. Trash/restore subtree synchronization: changing a row's lifecycle
--    status between 'complete' and 'trashed' also applies that status to
--    every descendant, so trashing or restoring a folder covers its
--    contents consistently.
create or replace function public.cloud_vault_sync_trash_subtree()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  root_id uuid;
  root_owner uuid;
  target_status text;
begin
  if tg_op = 'UPDATE' then
    root_id := coalesce(new.id, old.id);
    root_owner := coalesce(new.owner_id, old.owner_id);
    if (new.status = 'trashed' and old.status <> 'trashed')
      or (new.status = 'complete' and old.status = 'trashed') then
      target_status := new.status;
      update public.cloud_vault_items
         set status = target_status,
             updated_at = now()
       where owner_id = root_owner
         and id in (
           with recursive subtree(id) as (
             select id
               from public.cloud_vault_items
              where parent_id = root_id
                and owner_id = root_owner
             union
             select child.id
               from public.cloud_vault_items child
               join subtree on child.parent_id = subtree.id
           )
           select id from subtree
         )
         and status <> target_status;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists cloud_vault_sync_trash_subtree on public.cloud_vault_items;
create trigger cloud_vault_sync_trash_subtree
before update on public.cloud_vault_items
for each row execute function public.cloud_vault_sync_trash_subtree();

-- 4. Favorites table (owner-scoped, no orphaned rows).
create table if not exists public.cloud_vault_favorites (
  owner_id uuid not null references auth.users(id) on delete cascade,
  item_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, item_id),
  foreign key (item_id, owner_id)
    references public.cloud_vault_items(id, owner_id) on delete cascade
);

alter table public.cloud_vault_favorites enable row level security;
alter table public.cloud_vault_favorites force row level security;

drop policy if exists "owner manages vault favorites" on public.cloud_vault_favorites;

create policy "owner manages vault favorites"
  on public.cloud_vault_favorites for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

revoke all on public.cloud_vault_favorites from anon;
grant select, insert, update, delete on public.cloud_vault_favorites to authenticated;

-- 5. Indexes supporting trash/restore subtree queries and the trash list.
create index if not exists cloud_vault_items_trash_lookup
  on public.cloud_vault_items (owner_id)
  where status = 'trashed';

create index if not exists cloud_vault_items_parent_lookup_all
  on public.cloud_vault_items (owner_id, parent_id);

-- 6. Delete policy: files may always be deleted; folders may be deleted when
--    empty and fully indexed, and trashed folders may be deleted once all
--    of their descendants are trashed as well.
drop policy if exists "owner deletes vault items safely" on public.cloud_vault_items;

create policy "owner deletes vault items safely"
  on public.cloud_vault_items for delete to authenticated
  using (
    owner_id = (select auth.uid())
    and (
      item_kind = 'file'
      or (
        item_kind = 'folder'
        and (
          (
            status = 'trashed'
            and not exists (
              select 1
                from public.cloud_vault_items child
               where child.owner_id = (select auth.uid())
                 and child.parent_id = public.cloud_vault_items.id
                 and child.status <> 'trashed'
            )
          )
          or (
            status <> 'trashed'
            and parent_indexed
            and not exists (
              select 1
                from public.cloud_vault_items child
               where child.owner_id = (select auth.uid())
                 and child.parent_id = public.cloud_vault_items.id
            )
            and not exists (
              select 1
                from public.cloud_vault_items unindexed
               where unindexed.owner_id = (select auth.uid())
                 and not unindexed.parent_indexed
            )
          )
        )
      )
    )
  );

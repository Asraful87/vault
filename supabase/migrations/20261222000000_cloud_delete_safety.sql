alter table public.cloud_vault_items
  add column parent_id uuid,
  add column parent_indexed boolean not null default false,
  add constraint cloud_vault_items_parent_not_self
    check (parent_id is null or parent_id <> id);

create index cloud_vault_items_parent_lookup
  on public.cloud_vault_items (owner_id, parent_id)
  where parent_indexed;

create or replace function public.cloud_vault_validate_parent()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  parent_kind text;
  creates_cycle boolean;
begin
  if tg_op = 'UPDATE' and old.parent_indexed
    and (old.parent_id is distinct from new.parent_id
      or old.parent_indexed is distinct from new.parent_indexed) then
    raise exception 'an indexed vault parent reference is immutable';
  end if;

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

create trigger cloud_vault_validate_parent
before insert or update on public.cloud_vault_items
for each row execute function public.cloud_vault_validate_parent();

drop policy if exists "owner manages vault items" on public.cloud_vault_items;

create policy "owner reads vault items"
  on public.cloud_vault_items for select to authenticated
  using (owner_id = (select auth.uid()));

create policy "owner inserts vault items"
  on public.cloud_vault_items for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy "owner updates vault items"
  on public.cloud_vault_items for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy "owner deletes vault items safely"
  on public.cloud_vault_items for delete to authenticated
  using (
    owner_id = (select auth.uid())
    and (
      item_kind = 'file'
      or (
        item_kind = 'folder'
        and parent_indexed
        and not exists (
          select 1
            from public.cloud_vault_items child
           where child.owner_id = (select auth.uid())
             and child.parent_id = cloud_vault_items.id
        )
        and not exists (
          select 1
            from public.cloud_vault_items unindexed
           where unindexed.owner_id = (select auth.uid())
             and not unindexed.parent_indexed
        )
      )
    )
  );

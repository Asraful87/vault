drop policy if exists "owner deletes vault items safely" on public.cloud_vault_items;

create policy "owner deletes vault items safely"
  on public.cloud_vault_items for delete to authenticated
  using (owner_id = (select auth.uid()));
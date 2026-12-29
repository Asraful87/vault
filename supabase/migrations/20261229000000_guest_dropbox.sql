-- Guest drop-box. Idempotent. Adds new objects only; vault tables are untouched.
create extension if not exists pgcrypto with schema extensions;
create table if not exists public.guest_settings (id boolean primary key default true check (id), enabled boolean not null default false, password_hash text, password_hashes text[] not null default '{}', current_index int not null default 0, pins_display text[] not null default '{}');
insert into public.guest_settings (id) values (true) on conflict do nothing;
alter table public.guest_settings add column if not exists password_hashes text[] not null default '{}';
alter table public.guest_settings add column if not exists pins_display text[] not null default '{}';
create table if not exists public.guest_sessions (token_hash text primary key, guest_name text not null, expires_at timestamptz not null);
create table if not exists public.guest_uploads (
  id uuid primary key default gen_random_uuid(), session_hash text not null, guest_name text not null,
  file_name text not null check (char_length(file_name) between 1 and 180),
  bytes bigint not null check (bytes between 1 and 52428800),
  status text not null default 'uploading' check (status in ('uploading','ready','removed')),
  created_at timestamptz not null default now());
create table if not exists public.guest_attempts (key text primary key, fails int not null default 0, window_start timestamptz not null default now(), locked_until timestamptz);

-- RLS on with no policies: browsers (anon and authenticated) get nothing. Only the Worker's service role gets in.
do $$ declare t text; begin
  foreach t in array array['guest_settings','guest_sessions','guest_uploads','guest_attempts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

create or replace function public.guest_login(p_password text, p_name text, p_ip text, p_token_hash text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare s guest_settings; k text; current_hash text;
begin
  select * into s from guest_settings;
  if not s.enabled or coalesce(array_length(s.password_hashes, 1), 0) < 5 then return 'disabled'; end if;
  current_hash := s.password_hashes[s.current_index + 1];
  foreach k in array array[p_ip, '*'] loop
    insert into guest_attempts(key) values (k) on conflict do nothing;
    perform 1 from guest_attempts where key = k for update;
    update guest_attempts set fails = 0, window_start = now(), locked_until = null
      where key = k and window_start < now() - interval '15 minutes' and coalesce(locked_until, now()) <= now();
  end loop;
  if exists (select 1 from guest_attempts where key in (p_ip, '*') and locked_until > now()) then return 'locked'; end if;
  if crypt(p_password, current_hash) <> current_hash then
    update guest_attempts set fails = fails + 1,
      locked_until = case when fails + 1 >= (case when key = '*' then 50 else 5 end) then now() + interval '15 minutes' end
      where key in (p_ip, '*');
    return 'wrong';
  end if;
  delete from guest_attempts where key = p_ip;
  delete from guest_sessions where expires_at < now();
  insert into guest_sessions values (p_token_hash, p_name, now() + interval '1 hour');
  update guest_settings set current_index = (current_index + 1) % 5 where id;
  return 'ok';
end $$;

create or replace function public.guest_reserve(p_token_hash text, p_file text, p_bytes bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s guest_sessions; new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('guest_reserve'));
  select g.* into s from guest_sessions g, guest_settings c where g.token_hash = p_token_hash and g.expires_at > now() and c.enabled;
  if not found then return jsonb_build_object('status', 'expired'); end if;
  if (select count(*) >= 100 or coalesce(sum(bytes), 0) + p_bytes > 524288000 from guest_uploads where session_hash = p_token_hash and status <> 'removed')
     or (select coalesce(sum(bytes), 0) + p_bytes > 2147483648 from guest_uploads where status <> 'removed')
  then return jsonb_build_object('status', 'full'); end if;
  insert into guest_uploads(session_hash, guest_name, file_name, bytes) values (p_token_hash, s.guest_name, p_file, p_bytes) returning id into new_id;
  return jsonb_build_object('status', 'ok', 'id', new_id);
end $$;

create or replace function public.guest_configure(p_enabled boolean, p_passwords text[])
returns text language plpgsql security definer set search_path = public, extensions as $$
declare c int;
begin
  if p_passwords is not null then
    if coalesce(array_length(p_passwords, 1), 0) <> 5 then return 'weak'; end if;
    for c in 1..5 loop
      if char_length(p_passwords[c]) < 4 or octet_length(p_passwords[c]) > 72 then return 'weak'; end if;
    end loop;
    update guest_settings set password_hashes = array(select crypt(x, gen_salt('bf', 12)) from unnest(p_passwords) as x), pins_display = p_passwords, current_index = 0 where id;
    delete from guest_attempts where true;
    delete from guest_sessions where true;
  end if;
  if p_enabled and (select coalesce(array_length(password_hashes,1),0) < 5 from guest_settings) then return 'nopassword'; end if;
  update guest_settings set enabled = (p_enabled or (select coalesce(array_length(password_hashes,1),0) >= 5 from guest_settings)) where id;
  if p_passwords is not null or not p_enabled then delete from guest_sessions where true; end if;
  return 'ok';
end $$;

revoke all on function public.guest_login(text,text,text,text), public.guest_reserve(text,text,bigint), public.guest_configure(boolean,text[]) from public, anon, authenticated;
grant execute on function public.guest_login(text,text,text,text), public.guest_reserve(text,text,bigint), public.guest_configure(boolean,text[]) to service_role;

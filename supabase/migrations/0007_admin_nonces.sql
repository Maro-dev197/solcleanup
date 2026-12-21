-- Apply before releasing the new admin login. Concurrent requests across all
-- workers compete for the same primary key. No client role has access.
begin;
create table public.admin_used_nonces (
  nonce text primary key check (nonce ~ '^[0-9a-f]{32}$'),
  expires_at timestamptz not null
);
create index admin_nonce_expiry on public.admin_used_nonces (expires_at);
alter table public.admin_used_nonces enable row level security;
alter table public.admin_used_nonces force row level security;
revoke all on public.admin_used_nonces from public, anon, authenticated;
grant select, insert, delete on public.admin_used_nonces to service_role;

create function public.consume_admin_nonce(p_nonce text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.admin_used_nonces where expires_at < now();
  -- Five minute challenge, one minute of allowed clock skew, plus a margin.
  insert into public.admin_used_nonces (nonce, expires_at)
    values (p_nonce, now() + interval '10 minutes')
    on conflict (nonce) do nothing;
  return found;
end;
$$;
revoke all on function public.consume_admin_nonce(text) from public, anon, authenticated;
grant execute on function public.consume_admin_nonce(text) to service_role;
commit;

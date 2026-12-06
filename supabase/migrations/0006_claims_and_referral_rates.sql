-- Real claim stats and admin-editable referral rates (approved 2026-12-06).
--
-- fee_wallet_txs: every transaction in the fee wallet's public history, read
-- from the chain by the admin dashboard. Claims keep the claimer's wallet and
-- the amounts (all public on Solana already); other transactions (top-ups,
-- withdrawals) are kept only as "seen" so they aren't read again.
--
-- referrers.share_bps: the referrer's share of the service fee, in basis points
-- of the fee. Default 25%; the admin panel may set 0–50%. The user always pays
-- the same 3.5% fee; this only changes how it is split.

create table public.fee_wallet_txs (
  signature         text primary key check (char_length(signature) between 64 and 100),
  block_time        timestamptz not null,
  is_claim          boolean not null,
  wallet            text check (char_length(wallet) between 32 and 44),
  net_lamports      bigint,
  fee_lamports      bigint check (fee_lamports >= 0),
  referral_lamports bigint check (referral_lamports >= 0),
  referrer          text check (char_length(referrer) between 32 and 44),
  accounts          smallint check (accounts >= 0),
  synced_at         timestamptz not null default now(),
  check (not is_claim or (wallet is not null and net_lamports is not null and fee_lamports is not null and referral_lamports is not null))
);
create index fee_wallet_txs_claims_idx on public.fee_wallet_txs (block_time desc) where is_claim;
create index fee_wallet_txs_wallet_idx on public.fee_wallet_txs (wallet) where is_claim;

alter table public.fee_wallet_txs enable row level security;
alter table public.fee_wallet_txs force row level security;
revoke all on table public.fee_wallet_txs from anon, authenticated;

alter table public.referrers add column share_bps smallint not null default 2500 check (share_bps between 0 and 5000);
alter table public.referrers add column note text check (char_length(note) <= 80);
-- The two partner rates that used to be hard-coded (approved 2026-11-18).
update public.referrers set share_bps = 4000
  where wallet in ('38u6NGpSwadrD8VVtFo9LiDdqj4Mt9xmz4Kbt2kSWEuE', 'BAr68J6AojVHar4hJXgaLM25HRKHN96DAJCDwPYpgCGP');

-- Everything the dashboard's claim cards need, in one call.
--   p_since / p_bucket ('hour' | 'day'): the period for the chart and the period totals.
create or replace function public.admin_claims(p_since timestamptz, p_bucket text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with c as (select * from public.fee_wallet_txs where is_claim)
  select jsonb_build_object(
    'all', (select jsonb_build_object(
        'claims', count(*), 'wallets', count(distinct wallet), 'accounts', coalesce(sum(accounts), 0),
        'net', coalesce(sum(net_lamports), 0), 'fee', coalesce(sum(fee_lamports), 0),
        'referral', coalesce(sum(referral_lamports), 0), 'first', min(block_time)) from c),
    'period', (select jsonb_build_object(
        'claims', count(*), 'wallets', count(distinct wallet), 'accounts', coalesce(sum(accounts), 0),
        'net', coalesce(sum(net_lamports), 0), 'fee', coalesce(sum(fee_lamports), 0),
        'referral', coalesce(sum(referral_lamports), 0)) from c where block_time >= p_since),
    'today', (select jsonb_build_object('claims', count(*), 'net', coalesce(sum(net_lamports), 0), 'fee', coalesce(sum(fee_lamports), 0))
        from c where block_time >= date_trunc('day', now())),
    'series', coalesce((select jsonb_agg(s order by s.t) from (
        select date_trunc(case when p_bucket = 'hour' then 'hour' else 'day' end, block_time) as t,
               count(*) as claims, coalesce(sum(net_lamports), 0) as net, coalesce(sum(fee_lamports), 0) as fee,
               count(distinct wallet) as wallets
        from c where block_time >= p_since group by 1) s), '[]'::jsonb),
    'top', coalesce((select jsonb_agg(t order by t.net desc) from (
        select wallet, count(*) as claims, sum(net_lamports) as net, sum(fee_lamports) as fee,
               coalesce(sum(accounts), 0) as accounts, max(block_time) as last
        from c group by wallet order by sum(net_lamports) desc limit 50) t), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(r order by r.block_time desc) from (
        select c.signature, c.wallet, c.block_time, c.net_lamports as net, c.fee_lamports as fee,
               c.referral_lamports as referral, c.accounts, r.code as ref_code
        from c left join public.referrers r on r.wallet = c.referrer
        order by c.block_time desc limit 60) r), '[]'::jsonb)
  );
$$;

-- Referrer list for the dashboard, now with each one's rate and note.
drop function if exists public.admin_top_referrers(integer);
create or replace function public.admin_top_referrers(p_limit integer)
returns table (code text, wallet text, share_bps smallint, note text, created_at timestamptz,
               claims bigint, earned_lamports bigint, fee_lamports bigint, last_claim timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.code, r.wallet, r.share_bps, r.note, r.created_at, count(c.signature),
         coalesce(sum(c.referral_lamports), 0)::bigint, coalesce(sum(c.fee_lamports), 0)::bigint, max(c.created_at)
  from public.referrers r
  left join public.referral_claims c on c.code = r.code
  group by r.code, r.wallet, r.share_bps, r.note, r.created_at
  order by coalesce(sum(c.referral_lamports), 0) desc, count(c.signature) desc, r.created_at
  limit greatest(1, least(p_limit, 1000));
$$;

revoke all on function public.admin_claims(timestamptz, text) from public, anon, authenticated;
revoke all on function public.admin_top_referrers(integer) from public, anon, authenticated;
grant execute on function public.admin_claims(timestamptz, text) to service_role;
grant execute on function public.admin_top_referrers(integer) to service_role;

-- Where the reader stopped: everything up to the newest stored slot is read.
alter table public.fee_wallet_txs add column slot bigint not null check (slot > 0);
create index fee_wallet_txs_slot_idx on public.fee_wallet_txs (slot desc);

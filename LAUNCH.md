# SolCleanup — launch checklist

Check the final build and the hosting environment separately. Do not publish credentials.

## 1. Make fresh keys (the current ones were shared in a chat)

- **Supabase:** Dashboard → project **solcleanup** → Project Settings → **API Keys** → *Create new secret key*.
  Put it in your hosting env (below), then **delete the old key** there.
- **Helius:** create **two** keys and delete the old one.
  - **Browser key:** Access Control → *Allowed domains* → your domain. Goes in `NEXT_PUBLIC_RPC_URL`.
  - **Server key:** no domain lock. Goes in `RPC_URL`.

## 2. Put the code on GitHub (private repo)

```bash
cd solcleanup
git init && git add . && git commit -m "SolCleanup v1"
```
Then create a **private** repository on GitHub and push. `.env.local` is ignored and will not be uploaded.

## 3. Deploy on Vercel

1. vercel.com → *Add New Project* → import the GitHub repo.
2. *Root Directory*: `solcleanup` (if the repo contains the parent folder).
3. *Environment Variables*, for Production:

| Name | Value |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | `https://solcleanup.xyz` |
| `NEXT_PUBLIC_RPC_URL` | Helius **browser** key URL (domain-locked) |
| `RPC_URL` | Helius **server** key URL (no lock) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SECRET_KEY` | the **new** Supabase secret key |
| `RATE_LIMIT_SALT` | any long random text |
| `NEXT_PUBLIC_X_URL` / `NEXT_PUBLIC_GITHUB_URL` | optional footer links |

4. Confirm the Supabase migrations are applied. If you use the admin dashboard, set `ADMIN_WALLETS` and `ADMIN_SESSION_SECRET` as described in `.env.example`.
5. Add the domain under *Settings → Domains* and allow that domain on the Helius browser key.
6. Run `npm ci`, `npm run typecheck`, `npm run test:discover`, `npm run build` and `npm run check:release` with the production configuration.
7. For missing token receiving accounts, connect the fee wallet in **App → Set up reward fee accounts**. Review the account deposits and approve only the intended setup. Rerun the release check.

## 4. Verify the release

1. Verify that a read-only wallet check and a mint link work from the public domain.
2. Check the review screen and simulation before signing. The service fee is 3.5% on rent, protocol rewards and standalone stranded SOL. Swap proceeds have a separate 3% fee.
3. Exercise permanent burn warnings in the development demo. No live burn is needed for this check.
4. Check existing claims in **Portfolio** and the configured referral share in **Rewards**.

## 5. Keep an eye on

- Keep enough SOL in the fee wallet for any new receiving accounts and network fees.
- **Supabase** free plan pauses after a week of no activity. Upgrade, or visit the dashboard, before that happens.
- **Helius** usage in its dashboard, when traffic grows.

## Known limits (by design)

- The fee is part of a transaction built in the user's browser. Someone editing the site's code locally could leave it out. This is true of every non-custodial cleaner.
- A user can refer themselves from a second wallet and get 25% of the fee back.

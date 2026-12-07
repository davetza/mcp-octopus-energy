# Credentials & secrets runbook

This file records **where** each secret lives and **how** to retrieve/rotate it.
It contains **no secret values** and must never contain any. Do not paste keys here.

## `OCTOPUS_API_KEY` (the one that matters)

A single static Octopus API key authenticates everything: REST (HTTP Basic) and
the Kraken JWT mint. It is **not** tied to a meter, so it keeps working across
meter exchanges.

| Where | What |
|---|---|
| **Production** | A Cloudflare **Wrangler secret** on the deployed Worker. Set with `wrangler secret put OCTOPUS_API_KEY`. Wrangler **cannot read a secret value back** — only overwrite it. `wrangler deploy` does **not** need it locally; existing secrets are retained. |
| **Local dev** | `./.dev.vars` (gitignored, `chmod 600`). Consumed by `wrangler dev` only. This is the on-disk reference copy. |
| **Retrieve a fresh one** | Octopus dashboard → **Developer settings** (`octopus.energy/dashboard/developer-settings`) → Personal API access. Format `sk_live_…`. |

> The key was recovered from a prior setup session and **validated live** against
> `api.octopus.energy` before being written to `.dev.vars`. If `/accounts/{n}/`
> ever starts returning 401, the key was rotated upstream — get a new one from the
> dashboard and follow rotation below.

### Rotate `OCTOPUS_API_KEY`

```bash
printf '%s' "<new-key>" | npx wrangler secret put OCTOPUS_API_KEY   # prod
npx wrangler deploy
# update the local copy too:
#   edit ./.dev.vars  (keep it chmod 600, never commit)
```

After rotation the cached Kraken JWT (`OAUTH_KV` key `"kraken-jwt"`) stays valid
until its 55-minute TTL expires, then the Worker re-mints automatically.

## Other secrets

| Secret | Where / how | Rotation |
|---|---|---|
| `OCTOPUS_ACCOUNT_NUMBER` | Wrangler secret (prod) + `.dev.vars` (local). Form `A-XXXXXXXX`. Derivable from the API key via Kraken `viewer { accounts { number } }`. | Rarely changes. |
| `ELECTRICITY_MPAN` / `ELECTRICITY_SERIAL` | Wrangler secret (prod) + `.dev.vars` (local). On your bill or the account endpoint. | Update on an electricity meter exchange. |
| `ADMIN_SECRET` | Wrangler secret; backup at `~/.cloudflare/octopus-mcp-admin.txt` (`chmod 600`). Gates `/authorize`. | `openssl rand -hex 32`; see README → Rotating ADMIN_SECRET. |
| `STATE_SIGNING_SECRET` | Wrangler secret. Reserved/unused at runtime. | `openssl rand -hex 32`. |

## Gas needs no secret

Gas MPRN + meter serial are **auto-discovered at runtime** from
`OCTOPUS_ACCOUNT_NUMBER` via `GET /accounts/{n}/`. There is deliberately no
`GAS_MPRN`/`GAS_SERIAL` secret, so a gas meter exchange is picked up
automatically with zero reconfiguration.

## Golden rules

- `.dev.vars`, `.env`, and `.env.*` are gitignored. **Never commit them.**
- Only `.dev.vars.example` (placeholders) is tracked.
- Never echo a key into chat, logs, commit messages, or this file.

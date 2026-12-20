# Oracle entry point (fast road for the front door)

**Why:** the Vercel front door used to reach each MailFlow server through its Tailscale Funnel address. The Funnel's public ingress is in Paris (176.58.90.x), so every new connection from Vercel (Mumbai, `bom1`) went Mumbai - Paris - Mumbai: about **1.5 s per fresh connection** (measured 2026-12-20: connect 0.2 s + TLS 0.9 s + first byte 0.4 s). A click makes one or two waves of such requests.

**What:** a small reverse proxy (Caddy) on the Oracle server, which is in Mumbai (`130.210.122.32`). The door sends its requests there; Caddy forwards them over the tailnet (WireGuard, relayed by Tailscale's Mumbai server, about 20-45 ms, connections kept open) to the laptop, or to the app on the Oracle server itself.

| Name | Goes to |
|---|---|
| `https://laptop.130-210-122-32.sslip.io` | the laptop's tailnet name `abhishesh.tail66d6e3.ts.net` |
| `https://server.130-210-122-32.sslip.io` | `127.0.0.1:3100` on the Oracle server |

Measured 2026-12-20 from the laptop (laptop - Oracle - laptop): a fresh connection to the laptop address 0.11-0.43 s in total, to the server address 0.14-0.35 s. From Vercel (also Mumbai) the first leg is a few milliseconds.

**It is never the only road.** `MAILFLOW_UPSTREAMS` takes several addresses per server (`laptop=<fast>|<funnel>`, `lib/system/frontDoor.ts`). The door looks at the first address; if it does not answer it uses the Funnel address, remembers for a minute that the fast one failed (`middleware.ts`, `badUntil`), and tries it again after that. A read whose fast address dies right after a look goes round by the Funnel within the same request; a write is forwarded once to the address that answered the last look (as before, writes are never retried). If the Oracle server is switched off, the laptop is still reachable through the Funnel and nothing is lost except the speed.

## What is installed on the Oracle server

- `caddy` 2.6.2 from Ubuntu's own package (`systemctl enable --now caddy`, config `/etc/caddy/Caddyfile`, a copy is `laptop-server/oracle/Caddyfile`; the package default is kept as `Caddyfile.package-default`). It listens on the private address `10.0.0.172` only (Oracle NATs the public address to it); the tailnet address keeps its own port 443 for `tailscale serve`.
- Certificates: Let's Encrypt, requested and renewed by Caddy itself (ALPN challenge on 443, HTTP challenge on 80). Names come from sslip.io (`<name>.130-210-122-32.sslip.io` resolves to `130.210.122.32`). **If the Oracle instance is ever recreated its public address changes: the names, the certificates and the door's `MAILFLOW_UPSTREAMS` change with it** (a reserved public IP would avoid that).
- Network: TCP 80 and 443 from anywhere in the VCN's Default Security List (a rule added 2026-12-20, description "MailFlow entry point (Caddy)") and in the Ubuntu firewall (`laptop-server/oracle/open-ports.sh`, saved with `netfilter-persistent`). SSH (22) is untouched.
- `X-Forwarded-For`, `-Host` and `-Proto` are passed through exactly as the door sent them (Caddy 2.6 would replace them with its own view of the connection, and the app reads the first `X-Forwarded-For` hop as the person's address for the audit trail, open and click tracking and signing records). `Host` is set to the Funnel hostname, so the app sees what it saw through the Funnel. Checked with a throwaway server before the real config went live.
- It does not touch the app, the database or the failover: the servers still prove their lease with `/api/ping?watchdog=` through the door, and the door still decides who is active from each server's `/api/ping`.

## Checks

```
curl -s https://laptop.130-210-122-32.sslip.io/api/ping
curl -s https://server.130-210-122-32.sslip.io/api/ping
```

Both must answer `{"ok":true,...}` (the one whose server is on standby says `"standby":true`). On the Oracle server: `systemctl is-active caddy`, `sudo journalctl -u caddy -n 50`.

## Turning it off

1. In Vercel put `MAILFLOW_UPSTREAMS` back to the Funnel addresses only (`laptop=https://abhishesh.tail66d6e3.ts.net,server=https://mailflow-server.tail66d6e3.ts.net`) and redeploy. This alone is enough: the door no longer uses Caddy.
2. Optional: `sudo systemctl disable --now caddy` on the Oracle server, remove the two security rules (OCI console > VCN > Security Lists > Default, and `iptables -D INPUT ...` + `netfilter-persistent save`).

## Rollout order for the door (Manas)

The new door code reads `a|b`; **the old code reads it as one broken address and the site would show "paused"**. So: first update the code (`docs/front-door-update-for-manas.md`, stage 1), only then change the environment variable (stage 2).

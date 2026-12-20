---
name: homelab-pihole-dns
description: Pi-hole installation, blocklist management, DNS-over-HTTPS setup, DHCP integration, local DNS records, and troubleshooting broken DNS on a home network. Use when the task explicitly involves Pi-hole — installing it, blocklists, DoH or DHCP setup, or diagnosing DNS with Pi-hole in the path.
metadata:
  hosts: [claude, codex]
  origin: community
---

# Homelab Pi-hole DNS

Pi-hole is a network-wide DNS ad blocker that runs on a Raspberry Pi or any Linux host.
Every device on your network gets ad and malware domain blocking automatically — no browser
extension needed.

## When to Use

- Installing Pi-hole on a Raspberry Pi or Linux host
- Configuring Pi-hole as the DNS server for a home network
- Adding or managing blocklists
- Setting up DNS-over-HTTPS (DoH) upstream resolvers
- Creating local DNS records (e.g. `nas.home.lan`, `pi.home.lan`)
- Troubleshooting devices that lose internet access after Pi-hole is installed
- Running Pi-hole alongside or instead of DHCP

## How Pi-hole Works

```
Normal flow (without Pi-hole):
  Device → requests ads.tracker.com → ISP DNS → real IP → ads load

With Pi-hole:
  Device → requests ads.tracker.com → Pi-hole DNS → blocked (returns 0.0.0.0) → no ad

All DNS queries go through Pi-hole first.
Pi-hole checks against blocklists.
Blocked domains return a null response — the ad/tracker never loads.
Allowed domains get forwarded to your upstream resolver (Cloudflare, Google, etc.).
```

## Installation

### Docker (Recommended)

Docker is the easiest way to install Pi-hole and makes updates and backups
straightforward.

```yaml
# docker-compose.yml
services:
  pihole:
    image: pihole/pihole:<pinned-release-tag>
    container_name: pihole
    ports:
      - "53:53/tcp"
      - "53:53/udp"
      - "80:80/tcp"          # Web admin
    environment:
      TZ: "America/New_York"
      # Pi-hole v6 is configured with FTLCONF_* variables (v5 names such as
      # WEBPASSWORD / PIHOLE_DNS_ / DNSMASQ_LISTENING are not used)
      FTLCONF_webserver_api_password: "${PIHOLE_WEBPASSWORD}"   # set via .env file or secret
      FTLCONF_dns_upstreams: "1.1.1.1;1.0.0.1"
      FTLCONF_dns_listeningMode: "ALL"
    volumes:
      - "./etc-pihole:/etc/pihole"
      # ./etc-dnsmasq.d:/etc/dnsmasq.d is only needed for custom dnsmasq files
      # or the first start after a v5 -> v6 migration, and v6 reads it only with
      # FTLCONF_misc_etc_dnsmasq_d: "true" in environment
    restart: unless-stopped
    cap_add:
      - NET_ADMIN              # only needed if Pi-hole will serve DHCP
```

Replace `<pinned-release-tag>` with a current Pi-hole release tag before deploying.
Avoid `latest` for long-lived DNS infrastructure so upgrades are deliberate and
reviewable.

Set `PIHOLE_WEBPASSWORD` in a `.env` file next to `docker-compose.yml`, chmod it to
`600`, and keep it out of git — do not put the password directly in the compose file.

Access web admin at: `http://<pi-ip>/admin`

### Bare-Metal Install (Raspberry Pi OS / Debian / Ubuntu)

Pi-hole requires a static IP before installing.

```bash
# Step 1: Assign a static IP (or use a DHCP reservation on the router).
# Raspberry Pi OS Bookworm and later use NetworkManager, not /etc/dhcpcd.conf.
nmcli con show --active          # find the connection name, e.g. "Wired connection 1"
sudo nmcli con mod "Wired connection 1" ipv4.method manual   ipv4.addresses 192.168.3.2/24 ipv4.gateway 192.168.3.1 ipv4.dns 192.168.3.1
sudo nmcli con up "Wired connection 1"   # run from a console: SSH drops if the IP changes

# Step 2: Download and inspect the installer before running it.
# Prefer the package or installer path documented by Pi-hole for your OS/version.
curl -sSL https://install.pi-hole.net -o pi-hole-install.sh
less pi-hole-install.sh   # review before proceeding

# Step 3: Run
bash pi-hole-install.sh

# Follow the interactive installer:
# 1. Select network interface (eth0 for wired — recommended)
# 2. Select upstream DNS (Cloudflare or leave default — can change later)
# 3. Confirm static IP
# 4. Install the web admin interface (recommended)
# 5. Note the admin password shown at the end
```

## Pointing Your Network at Pi-hole

```
# Method 1: Change DNS in your router DHCP settings (recommended)
  Router admin UI → DHCP Settings → DNS Server
  Primary DNS: 192.168.3.2  (Pi-hole IP)
  Secondary DNS: leave blank for strict blocking, or use a second Pi-hole.
                 A public fallback such as 1.1.1.1 improves availability during
                 rollout but can bypass blocking because clients may query it.

  All devices get Pi-hole as DNS automatically on next DHCP renewal.
  Force renewal: reconnect Wi-Fi or run 'sudo dhclient -r && sudo dhclient' on Linux

# Method 2: Per-device DNS (useful for testing before network-wide rollout)
  Windows: Control Panel → Network Adapter → IPv4 Properties → set DNS manually
  macOS: System Settings → Network → Details → DNS → set manually
  Linux: /etc/resolv.conf or NetworkManager

# Method 3: Pi-hole as DHCP server (replaces router DHCP)
  Pi-hole admin → Settings → DHCP → Enable
  Disable DHCP on your router first — two DHCP servers on the same network cause conflicts
  Advantage: hostname resolution works automatically (devices register their names)
```

## Blocklist Management

```
# Pi-hole admin → Lists → Add a new subscribed list

# Recommended blocklists:
  https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts
  # default — 200k+ domains

  https://blocklistproject.github.io/Lists/malware.txt
  # malware domains

  https://blocklistproject.github.io/Lists/tracking.txt
  # tracking/telemetry

# After adding a list:
  Tools → Update Gravity  (downloads and compiles all blocklists)

# If a site is blocked that should not be (false positive):
  Pi-hole admin → Domains → add as Allow (or: pihole allow <domain>)
  Example: api.my-legitimate-service.com

# Check what is being blocked in real time:
  Dashboard → Query Log  (live DNS query stream with block/allow status)
```

## DNS-over-HTTPS Upstream

DNS-over-HTTPS encrypts your DNS queries so your ISP cannot see what sites you resolve.

> **cloudflared note:** older guides use `cloudflared proxy-dns`. Cloudflare removed
> `proxy-dns` from cloudflared releases from February 2, 2026, so use dnscrypt-proxy
> (below) for new installs.

```bash
# Install dnscrypt-proxy (packaged on Debian 11/13+ and Ubuntu 22.04+; not in Debian 12 / Raspberry Pi OS Bookworm — use the upstream release there)
sudo apt update
sudo apt install dnscrypt-proxy

# Listen on 127.0.0.1:5053 (systemd socket override)
sudo systemctl edit dnscrypt-proxy.socket
# In the override file:
#   [Socket]
#   ListenStream=
#   ListenDatagram=
#   ListenStream=127.0.0.1:5053
#   ListenDatagram=127.0.0.1:5053

# In /etc/dnscrypt-proxy/dnscrypt-proxy.toml set:
#   listen_addresses = []
#   server_names = ['cloudflare']   # pick resolvers from dnscrypt.info's public list

# Point Pi-hole at the local DoH proxy
sudo pihole-FTL --config dns.upstreams '["127.0.0.1#5053"]'
# (or Pi-hole admin → Settings → DNS → Custom upstream: 127.0.0.1#5053,
#  and uncheck all other upstream resolvers)

sudo systemctl restart dnscrypt-proxy.socket dnscrypt-proxy.service pihole-FTL.service
```

## Local DNS Records

Make your services reachable by name (e.g. `nas.home.lan`, `grafana.home.lan`).

> **Domain name note:** `.home.lan` is widely used in homelabs and works in practice.
> The IETF-reserved suffix for local use is `.home.arpa` (RFC 8375) — use that to
> follow the standard. Avoid `.local` for Pi-hole DNS records as it conflicts with
> mDNS/Bonjour.

```
# Pi-hole admin → Local DNS → DNS Records

  Domain              IP
  nas.home.lan        192.168.3.10
  pi.home.lan         192.168.3.2
  grafana.home.lan    192.168.3.3
  proxmox.home.lan    192.168.3.4

# From any device on your network:
  ping nas.home.lan        → 192.168.3.10
  http://grafana.home.lan  → your Grafana dashboard

# For subdomains, add a CNAME:
  Pi-hole admin → Local DNS → CNAME Records
  Domain: portainer.home.lan → Target: pi.home.lan
```

## Troubleshooting

```bash
# Pi-hole blocking something it should not
pihole -q example.com          # Check if domain is blocked and which list
pihole allow example.com       # Allowlist immediately (v6; v5 used -w)

# DNS not resolving at all
pihole status                  # Check if pihole-FTL is running
dig @192.168.3.2 google.com   # Test DNS directly against Pi-hole

# Restart Pi-hole DNS
pihole reloaddns               # flush and reload the FTL DNS cache

# Check query logs for a specific device
pihole tail                    # Live tail of all queries (-t also works)
# Or filter by client in the web admin Query Log

# Pi-hole gravity update (refresh blocklists)
pihole -g
```

## Anti-Patterns

```
# BAD: Depending on one Pi-hole without a recovery path
# If Pi-hole crashes or the Pi loses power, DNS can stop working
# GOOD: Keep a documented router fallback for rollback during setup
# BETTER: Run two Pi-hole instances for redundancy; avoid public fallback DNS for strict blocking

# BAD: Installing Pi-hole without a static IP
# If the Pi gets a new DHCP IP, all devices lose DNS
# GOOD: Set static IP first, then install Pi-hole

# BAD: Enabling Pi-hole DHCP without disabling the router's DHCP first
# Two DHCP servers on the same network hand out conflicting IPs
# GOOD: Disable router DHCP, then enable Pi-hole DHCP

# BAD: Deleting or disabling Pi-hole's weekly gravity cron (/etc/cron.d/pihole; built into the Docker image)
# New ad and malware domains accumulate — stale lists miss them
# GOOD: Keep the default weekly 'pihole updateGravity' job and run 'pihole -g' after changing lists
```

## Best Practices

- Give the Pi a static IP or DHCP reservation before installing Pi-hole
- Use Pi-hole as primary DNS; for redundancy, add a second Pi-hole instead of a
  public resolver if you need strict blocking
- Enable DoH (DNS-over-HTTPS) with dnscrypt-proxy for encrypted upstream queries
- Set `home.arpa` (RFC 8375) as your local domain — `home.lan` is a common non-standard
  alternative — and create DNS records for all your services
- Review the Query Log occasionally — blocked queries show you what devices are doing

## Related Skills

- homelab-network-setup
- homelab-vlan-segmentation
- homelab-wireguard-vpn

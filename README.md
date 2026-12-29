<p align="center"><img src="docs/banner.svg" alt="CrateDrop" width="720"></p>

# CrateDrop

Self-hosted file sharing with user accounts, private folders, a shared bucket and single-file public links. No cloud services.

## You need
Docker (Docker Desktop on Windows) and, for access from the internet, a reverse proxy with HTTPS.

## Install
1. Copy `.env.example` to `.env`. Set `ADMIN_PASSWORD` (10+ characters), `SESSION_SECRET` (32+ random characters), `SHARES_DIR` (where files are stored) and `PUBLIC_URL` (your public address).
2. Run `docker compose up -d --build`.
3. Open admin at `http://<server-ip>:2119/admin`, create an invite, and approve the account after sign-up.
4. Users sign in on port 2118, through your reverse proxy.

## Reverse proxy
- Plain Nginx: see `deploy/nginx.conf`.
- Nginx Proxy Manager: forward `http` to `host.docker.internal:2118`, force SSL, and add under Advanced:

        client_max_body_size 32m;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
        send_timeout 1h;

## Security
- Port 2119 is for your local network or VPN (such as Tailscale). **Never forward it on your router.** Only your proxy's ports 80 and 443 should be public.
- Optional admin two-factor: set `ADMIN_TOTP_SECRET`.
- Uploaded files are not virus scanned. Scan them before opening.

## Limits and behaviour
- New accounts start at 20 GB, with public links to programs blocked.
- A public link shares one file. A "download" is one visitor's 12-hour session.
- Interrupted uploads resume when the same file is added again. Files are never overwritten.

## Backup (Windows, from this folder)
    docker compose stop
    mkdir backup\db
    docker compose cp cratedrop:/data/db/. ./backup/db
    robocopy <your SHARES_DIR> backup\shares /E
    docker compose start

To restore: stop, copy the shares back, `docker compose cp ./backup/db/. cratedrop:/data/db`, run `docker compose run --rm -u root cratedrop chown -R node:node /data/db`, then start. Never run `docker compose down -v`.

## Email (optional)
Set `PUBLIC_URL` and the `SMTP_*` values in `.env` to enable sign-up confirmation, password resets, password changes and account deletion by email. With Resend: host `smtp.resend.com`, port 587, user `resend`, password = API key.

## Account features
- File notes, upload speed, time remaining, cancel and a completion sound with mute.
- Settings (cog): email, password (20+ characters), data download, data and account deletion.
- Six colour themes and an animated triangle grid, synced to the account.
- Admin upload audit log.

The header's Ko-fi button supports the original author. Change or remove it in `public/app.js`.
- Upload queue with notes, tags, search, and drag-and-drop folders. A shared folder is a zip snapshot.
- Welcome page for signed-out visitors; admin page with search, file download, notes and storage totals.

After updating: `docker compose up -d --build`, then hard-refresh the browser.

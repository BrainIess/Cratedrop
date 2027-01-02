<p align="center"><img src="docs/banner.svg" alt="CRATE" width="720"></p>

# CRATE (v2.0.1)

Self-hosted file storage. Formerly CrateDrop: database, folder and Docker names are unchanged so upgrades keep your data.

Self-hosted file sharing and chat for friends, family and small teams. Beta software: back up your data and test before relying on it.

## Features
- Invite-only accounts with admin approval. Private storage, folders, tags, search and a 30-day recycle bin.
- Resumable uploads. Image, GIF and 3D (OBJ, GLB) previews.
- Share with a person, a group or everyone without copying. Public links with password, expiry and download limits.
- Real-time chat with groups, direct messages and a line to the admin. Optional GIPHY search.
- Optional two-factor, Google, Microsoft and business sign-in. Windows launcher app and installable web app.

- Folder links with a folder view and ZIP download. A folder link is live: files added to the folder later are included.
- Notification bell for chats, shared files and link requests.

- A "Shared by me" tab to review and remove your shares and public links.

- File request links (upload only), file versions (last 5) and comments.
- Daily backups to `BACKUP_DIR`.

- IT can give a user the Admin role, which lets them invite people by email. Admins approve the people they invite, and IT can approve anyone.

## Install
1. Install Docker (Docker Desktop on Windows).
2. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`, `SESSION_SECRET` (32+ random characters), `SHARES_DIR` and `PUBLIC_URL`.
3. Run `docker compose up -d --build`.
4. Open `http://<server-ip>:2119/admin`, create an invite, and approve the account after sign-up.
5. Point your HTTPS reverse proxy at port 2118. See `deploy/nginx.conf`.

In Nginx Proxy Manager, forward to `host.docker.internal:2118` and add under Advanced:

    client_max_body_size 32m;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;

## Security
- Never forward port 2119 on your router. It is for your local network or VPN.
- Virus scanning is optional: set `CLAMAV_HOST=clamav` and run `docker compose --profile scan up -d`. Files over 100 MB are not scanned, a new file can be downloaded before its scan finishes, and scanners miss things.
- Chat is not end-to-end encrypted. The admin panel hides private files, but whoever runs the server can still read the disk and reset passwords.
- Whoever runs the server can read the database, including sign-in provider secrets. Protect your backups.

## Optional settings
- Email: set the `SMTP_*` values for confirmations and password resets.
- Sign-in providers, GIPHY, chat retention and the Windows app address are set on the admin page.
- Change or remove the Ko-fi button in `public/app.js`.

## Backup (Windows)
    docker compose stop
    mkdir backup\db
    docker compose cp cratedrop:/data/db/. ./backup/db
    robocopy <your SHARES_DIR> backup\shares /E
    docker compose start

Never run `docker compose down -v`: it deletes the database.

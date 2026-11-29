# Aporia 📝

> A minimalist, debloated Notion alternative for personal knowledge management. Self-hosted, fast, and private.

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-black?style=for-the-badge&logo=vercel)](https://aporia-notes.vercel.app/)
[![Svelte 5](https://img.shields.io/badge/Svelte-5-orange?style=for-the-badge&logo=svelte)](https://svelte.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue?style=for-the-badge&logo=typescript)](https://www.typescriptlang.org)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?style=for-the-badge&logo=docker)](https://www.docker.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](LICENSE)

---

<!-- APP SHOWCASE -->
<div align="center">
  <br />
  
  <img src="static/screenshots/Aporia_Screenshot.png" alt="Aporia on desktop and mobile" width="100%" style="display: block; max-width: 1680px; border-radius: 12px;">
  <br />
</div>

---

## 🚀 Live Demo

Try Aporia directly in your browser: **[aporia-notes.vercel.app](https://aporia-notes.vercel.app/)**

> **Note for Demo Visitors:**  
> The public Vercel demo opens without a login. It is a shared, disposable workspace: changes may be visible to other visitors and can reset at any time. Do not add private or sensitive information.

---

## ✨ Features

- ✍️ **Block-Based Editor:** Headings, code blocks, task lists, tables, callouts, and inline styling.
- 🔎 **Search:** Full-text search across page titles and content.
- 🔒 **Self-Hosted:** Your workspace stays on your server, accessible from a browser or Android app.
- 📥 **Import & Backup:** Import from Notion and back up or export your workspace.

For AI assistant access, see the [MCP connection guide](docs/mcp.md).

### Android app

Install the [Aporia Android APK](https://github.com/Kinanqazan/Aporia/releases/latest/download/Aporia.apk) and enter your server's HTTPS address on first launch. The APK is a client and requires a running Aporia server. See the [Android guide](android/README.md) for details.

---

## 🛠️ Tech Stack

| Component | Technology |
| :--- | :--- |
| **Framework** | [SvelteKit](https://kit.svelte.dev/) + [Svelte 5](https://svelte.dev/) |
| **Editor** | [TipTap 3](https://tiptap.dev/) |
| **Database & ORM** | [SQLite](https://sqlite.org/) + [Drizzle ORM](https://orm.drizzle.team/) |
| **Bundler** | [Vite 8](https://vitejs.dev/) |
| **Deployment** | Docker / GHCR (`adapter-node`) / Vercel (`adapter-vercel`) |

---

## 🚀 Self-Hosting

You need a Linux server with:

- [Docker Engine and Docker Compose](https://docs.docker.com/engine/install/) installed and running. Your account must be able to run `docker compose` (otherwise run the Docker commands below with `sudo`).
- Port 3001 available on the server. The Compose file publishes it on all interfaces, so restrict external access to port 3001 using your provider's firewall or Docker-compatible firewall rules. Docker-published ports can bypass ordinary host firewall rules; see [Docker's firewall guidance](https://docs.docker.com/engine/network/packet-filtering-firewalls/).

For remote access, use an HTTPS reverse proxy of your choice and an address that your devices can reach. The Android app requires HTTPS. The optional Caddy example below uses a public domain pointing to your server and requires ports 80 and 443 to be reachable from the internet.

### 1. Create the Compose file

Create a directory for Aporia and its data:

```sh
mkdir -p ~/aporia/config/aporia
cd ~/aporia
sudo chown -R 1000:1000 config/aporia
```

Create a file named `docker-compose.yml` in this directory and paste in the following. Save the file before continuing:

```yaml
services:
  aporia:
    image: ${APORIA_IMAGE:-ghcr.io/kinanqazan/aporia}:latest
    container_name: aporia
    restart: unless-stopped
    ports:
      - "3001:3000"
    environment:
      NODE_ENV: production
      HOST: 0.0.0.0
      PORT: 3000
      BODY_SIZE_LIMIT: 60M
      DATABASE_URL: /app/data/app.db
      UPLOAD_DIR: /app/data/uploads
      # Optional: only needed if you want to enable MCP.
      APORIA_MCP_ENABLED: ${APORIA_MCP_ENABLED:-false}
      APORIA_MCP_TOKEN: ${APORIA_MCP_TOKEN:-}
      APORIA_MCP_ALLOWED_ORIGINS: ${APORIA_MCP_ALLOWED_ORIGINS:-}
    volumes:
      - ./config/aporia:/app/data
```

### 2. Start Aporia

```sh
docker compose up -d
```

The database and uploaded files are stored in `config/aporia`; keep backups of your workspace. MCP is disabled by default; see [the MCP guide](docs/mcp.md) if you want to enable it.

### 3. Configure HTTPS

Configure your preferred reverse proxy to serve HTTPS and forward requests to Aporia on port `3001`, preserving the original host header. The exact upstream address depends on where the proxy runs. For a proxy running directly on the same server, use `127.0.0.1:3001`. For a proxy in a container, use the host's reachable address or connect both containers to a shared Docker network and use `aporia:3000`.

For example, if you use [Caddy](https://caddyserver.com/docs/install) as a system service on the same server, point your domain's DNS record to the server and allow ports 80 and 443 through your router and firewall. Edit `/etc/caddy/Caddyfile` and add this site block, replacing `aporia.example.com` with your domain. Keep any existing sites in the file:

```caddy
aporia.example.com {
    reverse_proxy 127.0.0.1:3001
}
```

Save the file, then validate it and reload Caddy (adjust the path and service commands if your installation differs):

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Open your HTTPS address and immediately create your username and password. Account setup closes after the first account is created. Enter the same HTTPS address in the Android app.

### Updating Aporia

If you installed Aporia with the Docker Compose file above, run `docker compose pull` and `docker compose up -d` from the same directory. For other installation methods, use the update process provided by your platform or container manager.

Aporia checks for a new image at startup and about once a day. You can also check manually in Settings. Updates are installed manually; the check contacts GitHub's container registry without sending workspace content. Images built outside the publishing workflow may not support update detection.

---

## 📄 License

Released under the [MIT License](LICENSE).

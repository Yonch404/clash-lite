# Clash Lite

Clash Lite is a streamlined desktop GUI for the official [Mihomo](https://github.com/MetaCubeX/mihomo) core. It stays focused on subscription import, proxy selection, system proxy, TUN mode, connections, logs, tray, and floating-window essentials.

Clash Lite is published as an independent application with its own data directory, update channel, package identifiers, and release repository.

## Scope

- Built on the official stable Mihomo core.
- Supports remote and local profiles, profile update, proxy group switching, connection view, logs, and lightweight network status.
- Keeps TUN mode available from the sidebar, enabled by default for new configurations, and limited to a simple on/off switch plus firewall reset page.
- Keeps only the stable non-Smart core update flow.
- Uses the default theme and removes user theme editing and shortcut settings.
- Removes rules management, external resources, overrides, DNS overrides, sniffer overrides, Sub-Store, WebDAV backup, Gist runtime sync, SSID-based direct mode, and tray click swapping.

## Mihomo updates

While the desktop process is running, Clash Lite automatically checks the official
Mihomo stable channel every 12 hours. Checks start 5–10 minutes after the core is ready.
A pending release older than seven days is rechecked after 30 seconds on a cold start.
The client update preference has no effect on core updates. Lightweight mode resumes
checks when the desktop app next starts.

Clash Lite prefers locked or idle sessions with low proxy traffic. After 72 hours the
idle threshold drops to three minutes. After seven days, the next eligible session
receives a 60-second warning before installation. Mihomo restarts itself during an
upgrade, which can interrupt existing connections. Use the Mihomo page to update
immediately or grant system permission if the installation directory requires it.

The built-in `POST /upgrade?channel=release` endpoint handles downloads and replacement.
Lite checks the new version, configuration and runtime status and uses Mihomo's verified
backup for recovery. The bundled version in `scripts/resources.json` is the initial
version for a new installation.

## Configuration Policy

Clash Lite avoids rewriting subscription-provided runtime settings for removed features. The controlled runtime configuration is limited to the remaining application-owned settings. Removed features have no visible entries and no background runtime hooks.

TUN mode defaults to enabled for new controlled configs, but the sidebar switch remains authoritative. If a user turns TUN off, Clash Lite keeps that state instead of forcing it back on.

## Repository

Official repository:

https://github.com/Yonch404/clash-lite

## Development

Install dependencies:

```bash
pnpm install --frozen-lockfile
pnpm run resources
```

Use Node.js 24 and pnpm 11. Installation only sets up dependencies and Git hooks.
Before developing or packaging, run `pnpm run resources` for the host architecture or
`pnpm run resources --arm64` / `--x64` for a different target. This replaces the generated
`extra/files` and `extra/sidecar` directories. SHA-256 verified downloads are cached in
`node_modules/.cache/clash-lite`. The Geo databases use the latest release digests.
The bundled Chrome CA file is a data file only. No secondary proxy core is installed.

Run static checks:

```bash
pnpm run review
pnpm exec electron-vite build
pnpm run test:renderer
```

The review includes offline Node tests. The HTTPS integration test uses OpenSSL to
generate an ephemeral test certificate. The renderer test uses a temporary Electron
profile and mocked IPC. Run it under Xvfb on a headless Linux host.

Build packages:

```bash
pnpm run build:win
pnpm run build:linux
```

Development server:

```bash
pnpm run dev
```

## Project Notes

- Application name: Clash Lite
- Package name: `clash-lite`
- Core: official Mihomo stable v1.19.36. Update the four release archive hashes in `scripts/resources.json` and `meta-json-schema` together.
- License: follow the upstream project license and third-party dependency licenses.

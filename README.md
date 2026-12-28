# AEGIS // Sector 9 — Independent 3D Sci-Fi FPS

Standalone Three.js first-person shooter separated from `fajr-games` with zero external dependencies (`Node.js 18+` only).

## Features
- **Fullscreen & Landscape-first UI** from launch (`manifest.webmanifest` + orientation lock + rotate-to-landscape guard on portrait mobile screens)
- **Tactical Widescreen Lobby** with dedicated navigation for **Solo**, **LAN PvP**, **LAN Co-op**, and **Settings**
- **Interactive Visual Map Selector** (`Creek Falls`, `Guardian`, `Haven`, `Arena HD`) with full artwork previews
- **Same 3D Engine & Mechanics**: Three.js dual-pass renderer, viewmodel + 3rd-person camera toggle, weapons, pickups, enemies, audio, spatial grid physics, custom HUD editor, and LAN WebSocket sync

## Run Locally / LAN
```bash
npm start
# or
PORT=3005 node server.js
```
Open `http://localhost:3005` (or the printed LAN URL on phones/other PCs on the same Wi-Fi).

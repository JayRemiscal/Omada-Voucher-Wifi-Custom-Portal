# Kendra Voucher WiFi — TP-Link Omada Custom Portal & Pause/Resume Backend

Custom captive portal themes and a zero-dependency **Node.js + SQLite External Portal Server** built for **TP-Link Omada Controller** (Vouchers with Pause/Resume, Top-Up stacking, live theme switching, strict 1-MAC holiday gifts, sales tracking, and printable tickets & QR posters).

## Project Structure

- `index.html`, `style.css`, `Kendra-Christmas-Omada.zip` — Original static Christmas Omada portal.
- `christmas-newyear/` & `Kendra-Christmas-NewYear-Omada.zip` — Optimized 3-file (~115 KB) static **Christmas × New Year (2027)** Omada portal with full-screen floating holiday gift & zero jQuery/Bootstrap.
- `normal/` & `Kendra-Normal-Omada.zip` — Optimized 3-file (~76 KB) static **Normal (Everyday)** Omada portal.
- `portal-backend/` — Full **Node.js (>= 22.5, built-in `node:sqlite`) External Portal Server**:
  - **Pause & Resume:** Cuts internet on Pause and restores every paused second back onto `expiresAt` on Resume.
  - **Top-Up / Stack Voucher:** Customers can add a new voucher directly onto an active or paused session.
  - **Dual Themes:** Switch live between *Christmas × New Year (2027)* and *Normal (Everyday)* from `/admin`.
  - **Strict 1-MAC = 1-Gift:** Hardware-verified MAC (LAN ARP / Omada Controller) prevents MAC spoofing.
  - **Admin Dashboard (`/admin`):** Sales & earnings tracker (`₱`), printable cut-out voucher tickets, offline Counter QR Poster generator, configurable Pause Hold Days, automatic daily SQLite backups (`VACUUM INTO`), and live session controls.
  - **Windows Auto-Start:** `install-autostart.ps1`, `uninstall-autostart.ps1`, and `start-backend.bat`.

## Quick Start (`portal-backend`)

```bash
cd portal-backend
copy .env.example .env
# Edit .env with your ADMIN_PASSWORD and Omada Hotspot Operator credentials
node server.js
```

Run the 14 automated functional & security tests:
```bash
cd portal-backend
node test.js
```

See [portal-backend/README.md](portal-backend/README.md) for full TP-Link Omada External Portal Server & Windows Firewall setup instructions.

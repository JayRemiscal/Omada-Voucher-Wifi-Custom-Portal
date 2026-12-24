# Kendra Voucher WiFi — External Portal Backend (Pause/Resume + Themes + 1-MAC Gift)

Zero-dependency Node.js (>= 22.5, built-in SQLite) backend for **TP-Link Omada External Portal Server**.

## Features
- **Pause & Add-Time-On-Resume:**
  - **Pause:** Records `pausedAt` and exact remaining seconds, then unauthorizes the client on Omada so internet stops while paused.
  - **Resume:** Calculates exact `pausedDuration = now - pausedAt`, adds `pausedDuration` directly onto `expiresAt`, and re-authorizes the client on Omada for their restored remaining time.
- **Both Themes Included:** Switch live between **Christmas × New Year (2027)** and **Normal (Everyday)** from `/admin`.
- **Strict 1-MAC = 1-Gift Enforcement:** Pre-loaded with your 25 holiday gift vouchers (`validUntil: 2027-01-03`) backed by SQLite `gift_claims(client_mac PRIMARY KEY)`.
- **Local Demo Mode + Live Omada Mode:** Test everything locally right away, then flip `OMADA_MODE=live` when connecting to your Omada Controller.

## Quick Start (Local Demo Mode)
```bash
cd portal-backend
node server.js
```
- **Customer Portal:** http://127.0.0.1:3000/
- **Admin Dashboard:** http://127.0.0.1:3000/admin (default password in `.env`: `kendra2026`)
- **Demo vouchers pre-loaded:** `DEMO5H` (5h), `DEMO10H` (10h), `DEMO15H` (15h), `DEMO20H` (20h), `TEST2M` (2 min), plus all 25 free holiday gifts!

## Connecting to Live TP-Link Omada Controller
1. **Create a Hotspot Operator in Omada:**
   - Open Omada Controller → select your **Site** → **Settings → Hotspot → Operators → Create Operator** (assign Admin/Hotspot permissions).
2. **Edit `portal-backend/.env`:**
   ```env
   OMADA_MODE=live
   OMADA_URL=https://127.0.0.1:8043
   OMADA_CONTROLLER_ID=your_controller_id_or_leave_blank
   OMADA_SITE=Default
   OMADA_OPERATOR_USER=your_operator_username
   OMADA_OPERATOR_PASS=your_operator_password
   ADMIN_PASSWORD=choose_a_strong_password
   ```
3. **Configure Omada External Portal Server:**
   - Go to **Settings → Authentication → Portal → Create/Edit Portal**:
     - **Authentication Type:** `External Portal Server`
     - **External Web Portal URL:** `http://<YOUR_SERVER_LAN_IP>:3000/` (replace with the LAN IP of the PC, Raspberry Pi, or VPS running `node server.js`)
   - Go to **Settings → Authentication → Portal → Pre-Authentication Access**:
     - Whitelist `<YOUR_SERVER_LAN_IP>` (port `3000`) so both unauthenticated and **paused** users can always open `http://<YOUR_SERVER_LAN_IP>:3000/` to tap **Resume Time**!
4. Restart `node server.js` and click **Test Omada** inside `/admin` to verify the controller handshake.

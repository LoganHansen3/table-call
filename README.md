# Table Call

Guests scan a QR code at their table and get four buttons: Call server, Check please, Refill, Other.
Staff see requests instantly on `/staff`. When a server taps "On my way" or "Done", the guest's phone updates live.

No database and no npm install. It needs only Node 18+.

## Run it locally
    STAFF_PIN=4321 SECRET=some-long-random-string TABLES=20 node server.js
- Staff station: http://localhost:3000/staff
- Printable QR codes: http://localhost:3000/qr (sign in with the staff PIN)

## Deploy it (so guests' phones can reach it)
Use any host that runs Node and gives you an https URL (Render, Railway, Fly.io, a small VPS).
1. Upload this folder (or push it to GitHub and connect the host).
2. Start command: `node server.js`
3. Set environment variables:
   - `STAFF_PIN`: the PIN staff use to sign in (required)
   - `SECRET`: a long random string; it signs the per-table QR keys (required)
   - `TABLES`: number of tables (default 20)
4. Open `https://YOUR-URL/qr`, sign in, and print the codes.

Print the QR codes AFTER the final URL and SECRET are set. Changing either one invalidates old codes.
Run a single instance. Requests are held in the server's memory (they expire after 2 hours and clear on restart).

## How it's protected
- Each table's QR code carries its own key, so people can't send requests for other tables by guessing URLs.
- Guests can only send the four request types, with a fixed list for "Other".
- Requests are rate limited per IP, and PIN attempts are limited.
- Staff actions need a signed-in session (HttpOnly cookie).

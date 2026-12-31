# Drawing on a tablet

Use a tablet as the pen for the Drawing Pad while LearnHarness runs on your computer. The tablet opens a small web page, so there is nothing to install on it. What you draw appears on the computer's pad as you draw, and it attaches to your next answer like any other drawing.

## Which tablets work

Any tablet with a current browser: iPad (Safari), Android (Chrome or Firefox) and Windows tablets (Edge or Chrome). A pen that the tablet recognises, such as an Apple Pencil, S Pen or Surface Pen, draws with pressure. A simple rubber-tip pen or a finger works too, without pressure.

## Set up once

1. On the computer, open **Settings → Drawing Pad** and choose **Set up** next to **Tablet**.
2. Turn on **Draw from a tablet**. A QR code appears.
3. On the tablet, scan the code with the camera and open the link.
4. Optional: add the page to the tablet's home screen so it is one tap away next time.

Pairing is remembered. From then on, open **Draw** in a session and the tablet shows the same drawing within a moment. When no pad is open the tablet says so and waits. With several pads open, it follows the one you opened or touched last.

The computer and the tablet must reach each other: the same Wi-Fi, or both on [Tailscale](https://tailscale.com/). School and guest Wi-Fi often block devices from seeing each other; use Tailscale there.

## Drawing

- Draw with a pen, a rubber-tip pen or a finger. **Pen** and **Eraser** switch tools; the eraser removes whole strokes, like on the computer.
- **Undo** and **Clear** work on the shared drawing, from either device. Clear can be undone.
- Two fingers move and zoom the page. Zoom changes only what the tablet shows, not the drawing.
- Once you draw with a pen that the tablet recognises, only that pen draws: one finger then moves the page. A resting palm never leaves marks, but it can move the page if it lands while the pen is away. The tablet remembers this. To draw with a rubber-tip pen or a finger again, remove the tablet and pair it again.
- A tablet can't tell a palm from a rubber-tip pen, so keep your hand off the screen when you use one.
- The question appears on the tablet when **Settings → Drawing Pad → Show question** is on. It is a picture taken on the computer, so it can look softer than on a high-density screen, especially when zoomed in.

## Managing tablets

**Settings → Drawing Pad → Set up** lists paired tablets. A removed tablet stops working immediately and needs a new code to pair again. Turning **Draw from a tablet** off disconnects tablets and stops listening on the network; paired tablets stay remembered.

The QR code uses the computer's IP address. If your router later gives the computer a different one, the saved page stops connecting and the tablet needs to pair again. To avoid that, choose the computer's network name (`<name>.local`) under **Address** before scanning. Some networks and some Android versions cannot open such names, and the name fails if another device already uses it.

**Advanced** holds the port (default 47831). The tablet's saved page contains the address and port, so tablets need to pair again if either changes.

On Windows, the firewall asks the first time you turn this on. Allow it on **private** networks. On macOS and Linux, a firewall may need a rule for the port.

## Safety

Drawing from a tablet is off until you turn it on. While on, the computer listens on your network, but only for this page and the pen data. No sessions, keys or settings are reachable through it.

- A tablet needs a pairing code shown on the computer's screen. Codes are random, work once and expire after ten minutes.
- Traffic is plain HTTP, not encrypted. Someone who can watch traffic on the same network could see the drawing and take over the tablet's access. Use a network you trust, or Tailscale, which encrypts the link.
- The page's address contains the tablet's access key. Don't share it or screenshots of it, and remove the tablet in Settings if it is lost.

## When it doesn't connect

| What you see | Try |
| --- | --- |
| "Port … is already in use" | Choose another port under **Advanced**. |
| The link doesn't open | Check both devices share a network, choose another **Address** and scan again, and check the computer's firewall. |
| "This pairing link has expired or was already used" | Scan the code now shown in **Set up**. |
| "Connecting to your computer…" | The app is closed, the computer is asleep, or its address changed. |
| "Open Draw in a LearnHarness session on your computer." | Choose **Draw** in a session. |
| "This tablet was removed" | Pair again. |

# Use Shipline from your phone

Answer a waiting question or permission prompt from your phone while you are away from your computer.

[Back to the README](../README.md)

A chat that stops at a question or a permission prompt waits for you. With phone access you open the same screens on your own
phone, over your own [Tailscale](https://tailscale.com) network, and answer it from there. A paired phone can do
everything the app window can. It works only while your computer is awake and the Shipline app is running.

There is one UI server per machine, so there is one phone URL: **a paired phone reaches every repo registered on the
computer**, opening them from the flat chat list, the **All** tab or the project dropdown on New chat and Settings. Pairing once is enough, and there is
no per-repo setting.

1. Install Tailscale on the computer and the phone, and sign in to the same account on both.
2. In the Tailscale admin console, turn on **HTTPS certificates** (DNS page).
3. Open **Settings > Phone access** in the app and switch it on. Shipline runs
   `tailscale serve` for you and removes it when you quit the app or switch it off.
4. In **Settings > Phone access** press **Pair a phone** and scan the QR code with the phone. The link works once and
   expires after 5 minutes. Name the device on the phone's screen.
5. Optional: **Add to home screen** (Safari: Share > Add to Home Screen) to open Shipline full screen like an app. A
   home-screen app may not share Safari's pairing, so if it opens as "not paired", press **Enter pairing code** there and
   type the 8-character code (`XXXX-XXXX`, any case, dash optional) that **Pair a phone** shows under the QR code. The
   code and the QR link are one pairing: using either uses up both, and after 5 wrong codes in a row the pairing is
   cancelled and you make a new one.

On a phone the UI switches to a phone layout (narrower than 768 px): a tab bar with All, Chats, New and Settings, and a chat
that waits for you shows its question or tool approval in a bar above the message box, answered with one large tap.

Paired devices are kept in `devices.json` in the app's data folder (`~/Library/Application Support/Shipline`), for every repo, and stay paired until you
**Revoke** them in the same panel (which cuts them off at once). Turning phone access off keeps the pairings.

Security notes:

- Traffic goes only through your tailnet, over HTTPS. Nothing is public and there is no relay.
- A request must come from the same Tailscale user that is signed in on the computer, and from a paired device
  (a secret cookie; only its hash is stored). Another person on your tailnet cannot use it, even on a shared machine.
- The phone can do what you can do in the UI, so treat a paired phone like a logged-in terminal. Revoke a lost phone.
- Device actions are written to the log of the repo they touched (`ui.log` in its task store), or to the server's own
  `ui.log` in the app's data folder for server-wide calls (who, method, path, status; never message text).
- A paired device can reach every repo in the app's project list (`projects.json` in its data folder), not only the one you paired from. Revoke a phone
  you no longer trust.
- Shipline makes one `tailscale serve` mapping for the whole server. If port 443 is taken on your tailnet name, it uses
  8443 or 10000 and never changes a mapping it didn't make.

## If the phone can't open the page

- **"This site can't be reached" / "Safari can't find the server".** In the Tailscale app on the phone, turn on
  **Use Tailscale DNS** (it resolves the `*.ts.net` name), and check the VPN switch is on. On an iPhone, turn off
  **iCloud Private Relay** for the network or in Settings, since it can bypass Tailscale's DNS.
- **It opens "not paired".** Pair again from **Settings > Phone access** on the computer, or press **Enter pairing
  code** on the phone.
- **It worked and then stopped.** The app was quit or the computer went to sleep. Open the app again; the phone stays
  paired.

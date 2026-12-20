# Open Scene Chat on your phone

Everything runs on this PC, and a phone, a tablet or another computer on your home network opens it in a browser, so the PC has to let them in.

_Checked on 2026-12-17._

1. The first time Scene Chat starts, Windows may ask whether Node.js may use the network. Allow it on **private** networks.
2. Check that Windows counts your home network as private: Windows Settings → **Network & internet** → **Wi-Fi** (or **Ethernet**) → your network → **Network profile type** → **Private network**.
3. Put the phone on the same Wi-Fi as this PC.
4. On the PC, open **Settings → Phone & other devices** and scan its QR code with the phone's camera. It opens Scene Chat and signs the phone in.
5. Optional: in the phone's browser menu, **Add to Home screen**, for an icon like an app's.

**Another computer or tablet**: type the **Address** shown in **Settings → Phone & other devices** into its browser, then the **Access key** once.

Keep this PC awake and Scene Chat running while you use it. For notifications on the phone, see [notifications on your phone](phone-notifications.md); away from home, see [Tailscale](tailscale.md).

<details>
<summary>More detail: the phone cannot connect</summary>

- **Windows blocked Node.js** (you pressed Cancel, or allowed public networks only): open **Windows Security** → **Firewall & network protection** → **Allow an app through firewall** → **Change settings**. Find Node.js in the list (it may be called "Node.js JavaScript Runtime"), tick its **Private** box, and press **OK**. If it is not listed, use **Allow another app** and pick `node.exe` from the Node.js folder.
- **The network is marked Public**: Windows hides the PC from other devices on a public network. Change it as in step 2. Do this only for a network you trust, such as your own home Wi-Fi.
- **The phone is on another network**: a guest Wi-Fi, mobile data, or a VPN app on the phone keeps it apart from the PC. Turn those off, or see [Tailscale](tailscale.md).
- **The address changed**: your router can give the PC a new address. Scan the QR code again. The address the phone should use is always the one in **Settings → Phone & other devices**.

Official help: [Windows' network settings](https://support.microsoft.com/en-us/windows/experience/connectivity-networking/essential-network-settings-and-tasks-in-windows), [allowing an app through Windows Firewall](https://support.microsoft.com/en-us/windows/risks-of-allowing-apps-through-windows-firewall-654559af-3f54-3dcf-349f-71ccd90bcc5c).

</details>

<details>
<summary>More detail: the access key</summary>

- Every device other than this PC needs the access key once. The QR code carries it; on another computer you type it. The device then keeps it, so it is not asked again.
- Without the key a device gets the sign-in screen and nothing else: no chats, no pictures, nothing of the app.
- This PC never needs the key, when it opens Scene Chat as `localhost`.
- A device opened at a different address (another address of the PC, or its [Tailscale](tailscale.md) address) is asked for the key again, once.
- **A new key**: close Scene Chat, delete `access.json` in the `library` folder of Scene Chat's data folder (**Data folder** at the foot of Settings opens it), and start Scene Chat again. That signs out every device.

</details>

<details>
<summary>More detail: sound, and more than one address</summary>

- Phones play sound only after a tap: the first tap anywhere lets replies be read aloud for that visit.
- When the PC has several network addresses (wired and Wi-Fi, for instance), **Address** lists each one; the QR code uses the one the PC reaches the network with.
- The port (the number after the colon) is normally 5180. When Scene Chat runs in live mode, as the [boot task](start-with-windows.md) starts it, it is 5173: scan the QR code again then.

</details>

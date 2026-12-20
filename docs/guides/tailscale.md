# Reach Scene Chat away from home

Scene Chat is open only to your home network, and Tailscale, an app that is free for personal use, links your phone to your PC from anywhere without opening the PC to the internet.

_Checked on 2026-12-17._

1. Make a Tailscale account and install Tailscale on this PC: [tailscale.com/download](https://tailscale.com/download). Sign in.
2. Install the Tailscale app on your phone and sign in with **the same account**. Turn it on.
3. Find the PC's Tailscale address: it starts with `100.`. It is in the Tailscale menu on the PC (its icon by the clock), and in **Settings → Phone & other devices** under **Address**.
4. On the phone, with Tailscale on, open `http://<the PC's Tailscale address>:5180` (the port in **Settings → Phone & other devices**), and type the **Access key** once.
5. Optional: browser menu → **Add to Home screen**. This icon works at home and away, as long as Tailscale is on.

Official help: [Install Tailscale](https://tailscale.com/kb/1017/install).

<details>
<summary>More detail: notifications away from home</summary>

- A phone that already gets notifications at home (see [notifications on your phone](phone-notifications.md)) keeps getting them anywhere: they come through the browser maker's push service, not through Tailscale.
- To open Scene Chat over https through Tailscale, open `https://<the PC's Tailscale address>:5443`. Scene Chat's certificate covers Tailscale's addresses (the range `100.64.0.0/10`), so the certificate the phone already trusts works there too, and notifications can be turned on from that page as well.
- Use the numeric address. Tailscale can also give the PC a name (MagicDNS), but Scene Chat's certificate covers addresses only, not names, so https by name fails.
- Scene Chat makes its certificate for the addresses the PC has when Scene Chat starts. If Tailscale connected later, the Tailscale address is missing until Scene Chat is restarted.

</details>

<details>
<summary>More detail: who can reach it</summary>

- Only devices signed in to your Tailscale network can reach the Tailscale address.
- Scene Chat still asks them for the access key: a Tailscale address is not this PC itself. A phone that signed in at home is asked once more at the Tailscale address, because it is a different address.
- Tip: the Tailscale address works at home too, while Tailscale is on. Using it everywhere means one icon and one sign-in.

</details>

<details>
<summary>More detail: it does not connect</summary>

- **Tailscale is off** on the phone or the PC, or signed in to another account: both must show as connected, in the same account.
- **Windows' firewall**: Tailscale marks its own network on Windows as private, so Node.js allowed on private networks (see [open Scene Chat on your phone](phone-at-home.md)) is allowed there too. If Tailscale reports that it could not set its network to private, see [its help page](https://tailscale.com/docs/reference/messages/client/set-network-category-failed).
- **The PC is asleep or Scene Chat is not running**: Tailscale reaches the PC only while it is on. To have Scene Chat (and ComfyUI) start with the PC, before anyone signs in, see [Start Scene Chat with Windows](start-with-windows.md); its task waits 30 seconds after start-up so the network and Tailscale come first.

Official help: [Tailscale's IP addresses](https://tailscale.com/kb/1033/ip-and-dns-addresses).

</details>

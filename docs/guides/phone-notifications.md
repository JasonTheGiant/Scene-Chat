# Notifications on your phone

A phone's browser gives notifications only to a page it opened over https with a certificate it trusts, so the phone has to trust Scene Chat's own certificate once and open Scene Chat's https address.

_Checked on 2026-12-17._

First get the phone to open Scene Chat at home: [open Scene Chat on your phone](phone-at-home.md). Then, with the phone on the home Wi-Fi:

1. On the PC, open **Settings → Notifications** and scroll to **On a phone or another computer**.
2. Scan the first QR code (**1. Install the certificate**). The phone downloads a small file, `scene-chat-ca.crt`. Do not open it from the download: install it from the phone's settings, as below.
3. **Android**: if Chrome asks to connect to nearby devices, allow it. Then Settings → **Security & privacy** → **More security & privacy** → **Encryption & credentials** → **Install a certificate** → **CA certificate** → **Install anyway** → pick the file from Downloads.
4. **iPhone or iPad**: Settings → **Profile Downloaded** → **Install**. Then Settings → **General** → **About** → **Certificate Trust Settings** → switch the Scene Chat certificate on.
5. Scan the second QR code (**2. Open Scene Chat over https**). On an iPhone, then **Share** → **Add to Home Screen**, and open Scene Chat from that icon.
6. There, open **Settings → Notifications**, press **Turn on notifications in this browser**, then **Send a test**.

**On this PC** (opened as `localhost`) only step 6 is needed.

<details>
<summary>More detail: Android, step by step</summary>

- **"Nearby devices"**: Chrome may ask to connect to devices nearby. That is its permission to reach this PC on your network. If you said no, allow it in Chrome's app settings → **Permissions** → **Nearby devices**.
- **The menu names vary by phone maker.** On Samsung phones: **Security and privacy** → **More security settings** → **Install from device storage**. If you cannot find it, search the phone's settings for "certificate".
- **The warning**: Android warns that whoever owns the certificate could read your traffic. This one is yours, made on your PC, and it is good only for addresses of a home network (see "Is this safe?").
- The phone may ask you to set a screen lock first.
- It is listed under the name shown in step 1 of **Settings → Notifications** ("Scene Chat local CA" and a number).

Official help: [Add & remove certificates (Pixel)](https://support.google.com/pixelphone/answer/2844832).

</details>

<details>
<summary>More detail: iPhone and iPad, step by step</summary>

- If Safari asks whether to allow the download, allow it. **Profile Downloaded** then appears near the top of Settings. Install it right away; if it is gone, scan the code again.
- Installing is not enough: the certificate has to be switched on under **Certificate Trust Settings** too.
- Notifications work only in Scene Chat opened from its Home Screen icon, not in a Safari tab. This needs iOS 16.4 or newer.

Official help: [Trust manually installed certificate profiles](https://support.apple.com/en-us/102390).

</details>

<details>
<summary>More detail: is this safe?</summary>

Scene Chat makes its own certificate authority (the thing a phone is told to trust) the first time it starts: no account, nothing sent anywhere, nothing in it that says whose it is. It is kept on this PC, its key encrypted for your Windows account.

It carries a limit: it can vouch only for addresses of a private network (home networks, and [Tailscale](tailscale.md)'s addresses) and for `localhost`. So even if someone stole it, they could not use it to pose as any site on the internet.

**Settings → Notifications** shows its fingerprint (a long code) to compare with what the phone shows before you trust it. To stop trusting it, remove it on the phone where you installed it.

</details>

<details>
<summary>More detail: it does not work</summary>

- **"Https is not running"** in **Settings → Notifications**: another program uses port 5443. Set the environment variable `SCENECHAT_HTTPS_PORT` to a free port and restart Scene Chat (`0` turns https off).
- **The browser says the connection is not private**: the certificate is not installed, or (iPhone) not switched on under **Certificate Trust Settings**.
- **"Notifications are blocked for this site"**: allow them in the site's settings (the icon beside the address), then reload.
- **The PC's address changed**: Scene Chat makes itself a new certificate for the new address at its next start. The phone keeps trusting it; open the new https address from the second QR code.
- **Nothing arrives**: **Settings → Notifications** → **Recent** says for each reply whether a notification went out, and why not.

</details>

<details>
<summary>More detail: what it needs while it runs</summary>

This PC has to be online when a reply is ready: the notification travels through the browser maker's push service, encrypted so that only your device can read it. The phone only needs to be online, anywhere; it does not have to be at home.

A notification says which character's reply is ready, never the reply itself; **Settings → Notifications** can leave the name out too. No notification is sent while that chat is on screen on any device.

</details>

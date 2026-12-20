# Get an ElevenLabs key

ElevenLabs is an online service that reads replies aloud, in a voice you pick for each character; it is optional, and Scene Chat needs a key from it only if you want ElevenLabs to do the reading.

_Checked on 2026-12-17._

1. Make an account at [elevenlabs.io](https://elevenlabs.io). Its plans and their monthly credits are on its [pricing page](https://elevenlabs.io/pricing).
2. Open the [API keys page](https://elevenlabs.io/app/developers/api-keys) (in the sidebar: **MCP and API** → **API Keys**) and create a key.
3. If you limit what the key may do, leave it allowed to make speech (text to speech), to read the voices and models, and to read your account's usage (for the balance in Scene Chat's sidebar).
4. Copy the key.
5. In Scene Chat: **Settings → Accounts & connections → ElevenLabs**, paste it under **API key** and press **Save** next to it.
6. In **Settings → Voice & sound**, set **Who reads** to **ElevenLabs (online)**. Pick each character's voice in the character editor.

Official help: [ElevenLabs API keys](https://elevenlabs.io/docs/overview/administration/workspaces/api-keys).

<details>
<summary>More detail: reading aloud without ElevenLabs</summary>

A speech model on this PC can read instead, through ComfyUI, and then nothing leaves the PC. Scene Chat has no built-in voice workflow: the Lab finds one, tests it and adopts it, and **Settings → Voice & sound** then offers it under **Who reads**.

With ElevenLabs, the text of each reply that is read aloud is sent to ElevenLabs.

</details>

<details>
<summary>More detail: credits, limits and the key's other options</summary>

- **The sidebar** shows the credits left for the current period, under the ComfyUI status. The number turns amber under 5,000 credits. A click opens ElevenLabs' subscription page.
- **A credit limit on the key** (a credit quota) is optional; ElevenLabs offers it when you create the key.
- **IP allowlisting** (letting only some internet addresses use the key) is better left off unless you know your home's public address and that it does not change: a request from any other address is refused.
- **An expiry**: a key can be set to stop working after a while. Scene Chat then fails to read until you paste a new key.

Scene Chat keeps the key on this PC, encrypted for your Windows account. Phones and other browsers never receive it.

</details>

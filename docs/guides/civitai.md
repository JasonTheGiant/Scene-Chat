# Get a Civitai token

Civitai is a site where people share models and add-ons; the Lab can search it and download from it, and some downloads there need you to be signed in, which is what a Civitai API token does for Scene Chat (optional).

_Checked on 2026-12-17._

1. Make an account at [civitai.com](https://civitai.com), or sign in.
2. Open your [account settings](https://civitai.com/user/account) and find **API Keys**.
3. Press **Add API key**, give it a name such as "Scene Chat", and copy the token it shows.
4. In Scene Chat: **Settings → Accounts & connections → Civitai**, paste it under **API token**.
5. Press **Save** at the foot of Settings. (Unlike the other keys, this one is saved with the rest of Settings.)

Official help: [Civitai's guide to downloading through the API](https://education.civitai.com/civitais-guide-to-downloading-via-api/).

<details>
<summary>More detail: what the Lab does with it</summary>

- The Lab sends the token with its Civitai searches and downloads. Without one, the Lab can still search, and download what needs no sign-in; a model whose creator requires sign-in cannot be downloaded.
- Downloads are model files in the safetensors format only, each checked against the checksum (hash) Civitai lists, and they go into the models folders ComfyUI reports.
- **Settings → Lab** has **Civitai: include adult models and pictures**. Off: the Lab's searches leave out what Civitai rates adult.

If the Lab says "Civitai refused (401)" or "(403)", the token is wrong or has expired: make a new one and paste it in its place. **Clear** next to the field removes it (on Save).

</details>

<details>
<summary>More detail: the token outside Settings</summary>

Scene Chat keeps the token on this PC, encrypted for your Windows account. If the environment variable `CIVITAI_TOKEN` is set when Scene Chat starts, the Lab uses that one instead of the saved one.

</details>

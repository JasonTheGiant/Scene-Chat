# Get an OpenRouter key

OpenRouter is an online service that runs the language models that write the replies, direct the scenes and run the Lab; one key from it gives Scene Chat hundreds of models, and you pay for what you use.

_Checked on 2026-12-17._

You can skip this if every model you pick runs on this PC: see [use a model server on this PC](local-models.md).

1. Make an account at [openrouter.ai](https://openrouter.ai) (**Sign up**).
2. Buy credits on the [Credits page](https://openrouter.ai/settings/credits). Scene Chat shows what is left in its sidebar.
3. Open the [Keys page](https://openrouter.ai/settings/keys) and create a key. Give it a name such as "Scene Chat".
4. **Give the key a credit limit** (a spending cap): the most it may spend, and if you like how often that starts over (each day, week or month). Recommended: then a mistake can never spend more than that.
5. Copy the key (it starts with `sk-or-v1-`) and keep it somewhere safe.
6. In Scene Chat: **Settings → Accounts & connections → OpenRouter**, paste it under **API key** and press **Save** next to it.

The first time, Scene Chat picks a writer and a director for you and asks once whether to keep them, with their price. To choose others: **Settings → Story models**.

Official help: [OpenRouter FAQ](https://openrouter.ai/docs/faq).

<details>
<summary>More detail: a model fails, or seems hidden (privacy settings)</summary>

OpenRouter passes each request to one of several companies that run the model (providers). Your account's privacy settings decide which providers may be used. If they rule out every provider a model has, every request to that model fails with an error, although the model is still in Scene Chat's lists (Scene Chat lists all of OpenRouter's models).

Where to check:

- **Privacy settings**: [openrouter.ai/settings/privacy](https://openrouter.ai/settings/privacy). There are switches for providers that may train on your prompts (separate ones for paid and free models), and for using only providers that keep nothing (zero data retention, "ZDR"). The stricter these are, the fewer providers a model has left, and some models have none.
- **Guardrails**: [your workspace's Guardrails page](https://openrouter.ai/workspaces/default/guardrails). A guardrail can allow only some models or providers, require zero data retention, or set a budget. A request it blocks is refused (error 403).

If one model fails while others work, open that model's page on OpenRouter to see its providers, and loosen the setting that rules them out, or pick another model in **Settings → Story models**.

Official pages: [provider logging and training](https://openrouter.ai/docs/guides/privacy/provider-logging), [guardrails](https://openrouter.ai/docs/guides/features/guardrails).

</details>

<details>
<summary>More detail: credits, limits and what happens when they run out</summary>

- **Buying**: a card purchase adds a fee on top of the credits you buy; the [FAQ](https://openrouter.ai/docs/faq) has the current fee. You can also turn on automatic top-up there.
- **The sidebar**: under the ComfyUI status, Scene Chat shows the dollars you have left. When the key's own limit is smaller than the account's credits, it shows what the key has left. A click opens OpenRouter's credits page.
- **A key at its limit**: requests fail until the limit starts over or you raise it on the Keys page.
- **An account below zero**: requests fail, free models included, until you add credits.
- **Web search** (the Lab uses it) can take a key slightly past its limit, by the cost of one request's searches.

Official page: [limits](https://openrouter.ai/docs/api/reference/limits).

</details>

<details>
<summary>More detail: where the key is kept</summary>

Scene Chat keeps the key on this PC, encrypted for your Windows account, and calls OpenRouter from here. Phones and other browsers never receive it. To replace it, paste a new one in the same place. To stop using it, delete the key on OpenRouter's Keys page.

</details>

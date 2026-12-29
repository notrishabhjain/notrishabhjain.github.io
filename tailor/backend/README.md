# Tailor's AI backend

The website is only files, so it cannot keep a secret. This small backend can. It holds the NVIDIA API key,
passes rewrites from Tailor to NVIDIA, and has a dashboard to manage both. It runs on
[Cloudflare Workers](https://developers.cloudflare.com/workers/), where a free account is enough for one person.

## Put it online (once)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/notrishabhjain/notrishabhjain.github.io/tree/master/tailor/backend)

1. Press the button and sign in to Cloudflare. It copies this folder to a new repository of yours and runs it
   from there. Make that repository private if it offers the choice.
2. When it asks for `DASHBOARD_PASSWORD`, make up a new password of at least 12 characters.
3. Open the address it gives you, such as `tailor-ai.yourname.workers.dev`, and sign in.
4. Paste your NVIDIA key (from [build.nvidia.com](https://build.nvidia.com/settings/api-keys)) and press **Check and save**.
5. Press **Connect Tailor on this device**.

Or from a computer with Node: `npx wrangler secret put DASHBOARD_PASSWORD`, then `npx wrangler deploy`, in this folder.

The copy on Cloudflare does not follow later changes here. After changing this folder, deploy it again.
The wording rules for the AI are in Tailor (`../js/ai.js`), so those update with the site.

## What the dashboard does

- **NVIDIA key**: add, replace or remove it. A key is tried before it is saved, and only its last four characters are ever shown.
- **Model**: choose from the ones NVIDIA offers. A model is tried before it is used.
- **Daily limit**: how many rewrites are allowed each day (30 at first). Failed ones are not counted.
- **Connected devices**: each has its own token, and can be removed.

## How it is kept safe

- The key is encrypted with one made from the dashboard password, and no address ever returns it. After changing
  the password, add the key again.
- Five wrong passwords lock that visitor out for 15 minutes. A sign-in lasts 12 hours.
- Only `SITE` (in `wrangler.jsonc`) can call it from a browser, and only with a connected device's token.
- Job descriptions and resume lines pass through. They are not stored or logged here.

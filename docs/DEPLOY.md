# Installing the app on your devices

The app is a PWA. There is no app store and no APK — you install it from a URL,
and it then behaves like a native app: its own window, its own icon, works
offline.

**Installing requires a secure context**: `https://…` or `localhost`. A LAN
address like `http://192.168.1.20:4173` is neither, so Chrome will not offer to
install and the service worker will not register. That is the whole reason
deploying is the path to getting it on your phone.

---

## Desktop, right now, no deployment

`localhost` counts as secure, so you can install locally:

```sh
npm run build
npm run preview          # http://localhost:4173
```

Open that URL in Chrome or Edge → click the **install icon** in the address bar
(a monitor with a ⬇, right-hand side) → **Install**.

Caveat: this install is bound to `localhost:4173`, so the app only works while
`npm run preview` is running. Fine for trying it; deploy for daily use.

---

## Deploy once, install everywhere

Build locally and upload the finished `dist/` folder. Building locally means
your `.env.local` values are baked in, so there is nothing to configure on the
host.

> Your Supabase **publishable** key ends up in the deployed JavaScript. That is
> what it is for — it is public by design, and row-level security is what
> protects the data. A *secret* key must never be built in. See
> `supabase/README.md`.

### Netlify

```sh
npm run build
npx netlify-cli deploy --dir=dist --prod
```

First run asks you to log in and create a site. It prints a URL like
`https://your-site.netlify.app`.

### Cloudflare Pages

```sh
npm run build
npx wrangler pages deploy dist
```

### Vercel

Three commands, and `npm run build` is not one of them:

```sh
npx vercel pull --yes --environment=production
npx vercel build --prod
npx vercel deploy --prebuilt --prod
```

`--prebuilt` uploads `.vercel/output/`, which only `vercel build` produces.
`npm run build` writes `dist/`, so pairing the two fails with *"no prebuilt
output found in `.vercel/output`"*. `vercel build` runs the normal build for
you and then rewrites the result into Vercel's own output layout.

`vercel pull` fetches the project settings that build needs. It also writes
`.vercel/.env.production.local` — which is why `.vercel` is gitignored.

Building locally is what bakes your `.env.local` values in. A **cloud** build —
a git push, or a plain `vercel deploy --prod` — has no `VITE_SUPABASE_*` unless
you add them to the project's environment variables, and sync then silently
falls back to local-only. Prebuilt is the flow that keeps sync working without
putting the key in Vercel's settings.

All three are free for this, serve HTTPS automatically, and honour the SPA
rewrite (`public/_redirects` for Netlify and Cloudflare, `vercel.json` for
Vercel).

---

## Android

1. Open the deployed URL in **Chrome**.
2. Either accept the install banner the app shows, or use **⋮ → Add to Home
   screen** / **Install app**.
3. It appears in the launcher with its own icon and no browser chrome.

Then **Settings → Sync → sign in** with the same account as your laptop. The
first sync pulls the whole ledger down.

Worth doing once installed: **Settings → Storage** and check that persistent
storage was granted. Without it Android may evict the database under storage
pressure. Sync and a downloaded backup both protect against that.

## iPhone

Safari only — **Share → Add to Home Screen**. Chrome on iOS cannot install
PWAs. iOS also has no background sync, so the app syncs when you open it.

---

## Updating a deployed app

`registerType: 'autoUpdate'` means a new service worker activates on the next
launch. Re-run the same deploy command; installed apps pick it up without
reinstalling.

## Keeping it private

Anyone with the URL can load the app, but not your data — every table is
behind row-level security tied to your Supabase login, so an unauthenticated
visitor sees an empty local ledger and nothing of yours. If you would rather it
not be publicly reachable at all, put the host's access protection in front of
it (Netlify password protection, Cloudflare Access, Vercel deployment
protection).

### An unguessable URL on Vercel

With deployment protection on, Vercel's generated URLs
(`<project>-<hash>-<team>.vercel.app`) already answer `302` to Vercel's own SSO
login. The only publicly reachable address is whatever domain you attach
yourself — so attach a random one rather than the project's name:

```sh
npx vercel domains add bt-<random>.vercel.app <project-name>
npx vercel alias rm <old-name>.vercel.app
```

**Use `domains add`, not `alias set`.** They look interchangeable and are not:
`alias set` creates a *deployment alias*, which inherits deployment protection
and answers `302` like the generated URLs. `domains add` registers a *project
production domain*, which the `all_except_custom_domains` protection setting
exempts, and which auto-follows every later `--prod` deploy without re-aliasing.

Changing the URL changes the origin, and IndexedDB is scoped to the origin. An
installed PWA on the old address stops working, and the local ledger there is
stranded — sync before you switch, then sign in on the new URL to pull it back.

This is obscurity, not access control. Row-level security is still the thing
protecting the data; an unguessable URL only keeps the app out of casual reach.

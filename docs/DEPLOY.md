# Deploy to a stable HTTPS URL

**Live:** https://orielalufi.github.io/nativ-vr/ — GitHub Pages from https://github.com/orielalufi/nativ-vr (Option B below). To update: commit and `git push`; the workflow tests, builds and redeploys to the same URL.

The game is a static site (`npm run build` → `dist/`, ~39 MB). WebXR needs HTTPS; every option below provides it. Updates go to the same URL.

## Option A — Cloudflare Pages (recommended: free, fast, large files OK)
One-time, on your computer, inside `nativ-web`:
```
npx wrangler login
```
(opens the browser; sign in or create a free Cloudflare account yourself). Then:
```
npm run deploy:cf
```
The command prints the URL (`https://nativ-vr.pages.dev` if that project name is free). Later updates: run `npm run deploy:cf` again — same URL.

## Option B — GitHub Pages
Create a repository, push this folder, and enable Pages → "GitHub Actions". The workflow in `.github/workflows/pages.yml` builds and publishes on every push.

## After deploying
Open the URL in Quest Browser → "כניסה למציאות מדומה". If the Nativ website has an "הורדת APK" button, replace it with a link titled "שחק עכשיו ב־VR" pointing to the URL.

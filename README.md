# נתיב — ישראל על ההגה · NATIV 3.0 — REALISM EDITION / MADE BY ALUFI

**שחק עכשיו ב־VR:** https://orielalufi.github.io/nativ-vr/

WebXR driving simulator for Meta Quest (and desktop browsers), set in the fictional Israeli city נאות החוף. Credit: נוצר על ידי alufi.

- Run locally: `npm install`, `npm run dev` (desktop mode; add `?emulate=quest3` to test the VR path with Meta IWER).
- Test: `npm test` (unit), `docs/QUEST_CHECKLIST.md` (device).
- Build: `npm run build` → `dist/` (static, HTTPS host required for WebXR).
- Deploy: `docs/DEPLOY.md`. Status: `docs/STATUS.md`. Decisions: `docs/DECISIONS.md`. Next: `docs/NEXT_ACTIONS.md`. Licences: `CREDITS.md`.
- Assets: `node tools/fetch-assets.mjs && node tools/fetch-assets2.mjs && npm run assets`.

Desktop keys: W/S gas & brake · A/D steer · E start · G gear · P parking brake · B belt · , . indicators · L lights · K wipers · H horn · O door · M music · C camera · R recenter · Esc pause.

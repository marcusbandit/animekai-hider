# AnimeKai Hider

A small Firefox extension that lets you hide chosen titles from the **Latest Updates** section on [animekai.to](https://animekai.to/home).

## Features

- Hover any item in *Latest Updates* to reveal a small `×` button — click it to hide that title.
- Hides by the title's `data-jp` attribute, so it survives UI language changes.
- Floating toggle pill in the bottom-right corner to turn hiding on/off without losing your list.
- Manager panel listing every hidden title, each with an *unhide* button.
- Hidden list is stored via `browser.storage.local` and syncs across open tabs.
- **Auto-fill**: when items are hidden, the section automatically pulls replacements from the next page so you always see a full row of titles.

## How auto-fill works

The extension injects a tiny page-context wrapper around `fetch` and `XMLHttpRequest` so it can see the exact AJAX URL the site uses for pagination (the URL format isn't documented and the bundled JS is obfuscated, so we capture it at runtime). After every render — initial load, tab switch, or next/prev navigation — it counts visible items and, if any are hidden, fetches the next page using the captured URL with an incremented page number, parses the returned HTML, and appends non-hidden items until the row is full.

## Install (temporary, for development)

1. Open `about:debugging` in Firefox.
2. Click **This Firefox** → **Load Temporary Add-on…**
3. Select `manifest.json` from this folder.
4. Visit https://animekai.to/home.

Temporary add-ons unload when Firefox restarts. For a permanent install, sign and publish via [addons.mozilla.org](https://addons.mozilla.org).

## Files

- `manifest.json` — extension manifest (Manifest V3)
- `content.js` — injects the hide buttons, toggle bar, and manager panel
- `styles.css` — styling

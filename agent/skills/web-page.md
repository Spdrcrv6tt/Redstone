---
name: web-page
description: Build or change web pages, landing pages, small web apps and HTML tools (plain HTML/CSS/JS or an existing framework project), checked in headless Chrome at desktop and phone sizes
---
# Web pages

## Steps
1. If it's an existing project, read its README/CLAUDE.md and package.json, and follow its stack and style.
   A new small site or tool: plain `index.html` + `styles.css` + `app.js`, no build step, unless John asked for a
   framework.
2. Build the structure first, then style. Real content from John; anything missing is a visible [placeholder].
3. Check it: `python -m look index.html` (or `python -m look http://localhost:PORT/` for a running dev server).
   You get a desktop and a phone screenshot; read both. Fix overflow, overlap, tiny text, broken images, and look
   again.
4. For behaviour (buttons, forms, storage), test it: a small Node script with the logic, or drive the page with
   `node ~/Nord/tools/shot.mjs <url> <outPrefix> "<button text>"` (it clicks the button, then screenshots).
5. Serving locally: `python -m http.server 8765` in the background with output to a log; stop it by PID when done.

## Look and feel (John's taste)
- Real-product quality: a clear hierarchy, generous spacing (8 px grid), one accent colour plus neutrals, system
  font stack or one good web font, 16 px base text, max line length about 70 characters.
- Avoid the "AI look": no purple-indigo gradients, no glassmorphism everywhere, no emoji icons, no pill buttons by
  default, no centered-everything hero with vague slogans, no em dashes in copy, no "Unleash/Elevate/Seamless".
- Mobile first: test at the phone size; nothing wider than the screen; tap targets at least 44 px.
- Accessibility: labels on inputs, alt text, contrast at least 4.5:1, visible focus.

## Skeleton
```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Page title</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <header class="wrap"><a class="brand" href="/">Brand</a><nav><a href="#services">Services</a></nav></header>
  <main class="wrap">...</main>
  <script src="app.js" defer></script>
</body>
</html>
```
```css
:root { --ink: #16181d; --muted: #5b616e; --bg: #fff; --accent: #0b6e4f; --radius: 8px; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.6 system-ui, "Segoe UI", Roboto, sans-serif; color: var(--ink); background: var(--bg); }
.wrap { max-width: 1120px; margin: 0 auto; padding: 0 24px; }
img { max-width: 100%; height: auto; display: block; }
```
- Data that should persist in a browser-only app: `localStorage` with JSON, loaded on start.
- Deploying anything public needs John's yes first.

/**
 * Tiny self-contained page shown while the existing Plexus dashboard server
 * starts (or compiles in development mode). No scripts and no remote assets.
 */
const LOADING_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
<title>Plexus</title>
<style>
  :root { color-scheme: dark; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid;
    place-items: center;
    background: #1a1a17;
    color: #f5f4ed;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  .frame { display: flex; flex-direction: column; align-items: center; gap: 18px; }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 26px; font-weight: 600; }
  .dot { width: 12px; height: 12px; border-radius: 50%; background: #38bdf8; }
  .spinner {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid rgba(245, 244, 237, 0.18);
    border-top-color: #cc785c;
    animation: spin 0.9s linear infinite;
  }
  .hint { font-size: 13px; color: #c2bfb3; letter-spacing: 0.02em; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>
</head>
<body>
  <main class="frame">
    <div class="brand"><span class="dot"></span><span>Plexus</span></div>
    <div class="spinner" aria-hidden="true"></div>
    <div class="hint">Starting the local dashboard&hellip;</div>
  </main>
</body>
</html>`;

export const LOADING_PAGE_DATA_URL = `data:text/html;charset=utf-8,${encodeURIComponent(LOADING_PAGE_HTML)}`;

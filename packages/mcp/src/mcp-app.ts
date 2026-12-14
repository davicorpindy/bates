import fsSync from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export const BUREAUHAUS_UI_URI = 'ui://bureauhaus/studio' as const;

const DEFAULT_SERVER_URL = 'http://127.0.0.1:8767';

export interface BureauhausMcpAppOptions {
  serverUrl?: string | undefined;
  bearerToken?: string | undefined;
  staticHtmlPath?: string | undefined;
}

function normalizeServerUrl(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length === 0) {
    return DEFAULT_SERVER_URL;
  }
  return trimmed.replace(/\/+$/, '');
}

function extractHttpOrigin(urlString: string): string | null {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function serializeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function upsertMetaTag(html: string, name: string, content: string): string {
  const tag = `<meta name="${escapeHtmlAttr(name)}" content="${escapeHtmlAttr(content)}">`;
  const existingPattern = new RegExp(
    `<meta\\s+[^>]*name=["']${name}["'][^>]*>`,
    'i',
  );
  if (existingPattern.test(html)) {
    return html.replace(existingPattern, tag);
  }
  const headOpen = /<head(\s[^>]*)?>/i;
  if (headOpen.test(html)) {
    return html.replace(headOpen, (match) => `${match}\n  ${tag}`);
  }
  const headClose = /<\/head>/i;
  if (headClose.test(html)) {
    return html.replace(headClose, `  ${tag}\n</head>`);
  }
  const doctype = /<!doctype\s+html>/i;
  if (doctype.test(html)) {
    return html.replace(doctype, (match) => `${match}\n${tag}`);
  }
  return `${tag}\n${html}`;
}

function tryReadStaticHtml(staticHtmlPath: string | undefined): string | null {
  const trimmed = staticHtmlPath?.trim();
  if (!trimmed || trimmed.length === 0) {
    return null;
  }
  try {
    const stat = fsSync.statSync(trimmed);
    if (!stat.isFile()) {
      return null;
    }
    return fsSync.readFileSync(trimmed, 'utf8');
  } catch {
    return null;
  }
}

function buildFallbackMcpAppHtml(
  serverUrl: string,
  bearerToken?: string,
): string {
  const normalizedToken = bearerToken?.trim();
  const configPayload = {
    serverUrl,
    boardEndpoint: `${serverUrl}/api/board`,
    eventsEndpoint: `${serverUrl}/api/events`,
    hasBearerToken: Boolean(normalizedToken && normalizedToken.length > 0),
  };

  const tokenMetaLine =
    normalizedToken && normalizedToken.length > 0
      ? `\n  <meta name="bureauhaus-bearer-token" content="${escapeHtmlAttr(normalizedToken)}">`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="bureauhaus-server-url" content="${escapeHtmlAttr(serverUrl)}">${tokenMetaLine}
  <title>Bureauhaus Studio</title>
  <style>
    :root {
      color-scheme: dark;
      --bg-shell: #0b0c0e;
      --bg-panel: #16171b;
      --bg-elevated: #1e2026;
      --border: #2a2d36;
      --text-primary: #eceef2;
      --text-muted: #9299a8;
      --teal: #2bb3a3;
      --amber: #e0a63e;
      --coral: #e07a63;
      --violet: #a394e8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 14px;
      background: var(--bg-shell);
      color: var(--text-primary);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12px;
      line-height: 1.45;
    }
    .shell {
      max-width: 960px;
      margin: 0 auto;
      display: grid;
      gap: 12px;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      letter-spacing: 0.04em;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--amber);
    }
    .dot.live { background: var(--teal); }
    .dot.offline { background: var(--coral); }
    .meta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      color: var(--text-muted);
    }
    .pill {
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-size: 11px;
    }
    button.refresh {
      cursor: pointer;
      background: var(--bg-elevated);
      color: var(--text-primary);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 10px;
      font: inherit;
    }
    button.refresh:hover { border-color: var(--teal); }
    .studio-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
    }
    canvas#studio-canvas {
      width: 100%;
      height: auto;
      display: block;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: #0d0f13;
      image-rendering: pixelated;
      image-rendering: crisp-edges;
    }
    .counts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
      gap: 8px;
    }
    .stat {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
    }
    .stat-label { color: var(--text-muted); font-size: 11px; text-transform: uppercase; }
    .stat-value { font-size: 18px; font-weight: 700; margin-top: 2px; }
    .cards-panel {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
    }
    .cards-title {
      margin: 0 0 8px 0;
      font-size: 12px;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .card-list {
      display: grid;
      gap: 6px;
    }
    .card-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 7px 9px;
      border-radius: 6px;
      background: var(--bg-elevated);
      border: 1px solid var(--border);
    }
    .card-main { min-width: 0; }
    .card-id { color: var(--teal); font-weight: 700; margin-right: 6px; }
    .card-col {
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--border);
      color: var(--text-muted);
      white-space: nowrap;
    }
    .empty { color: var(--text-muted); padding: 6px 0; }
  </style>
</head>
<body>
  <main class="shell">
    <header class="header">
      <div class="brand">
        <span id="status-dot" class="dot"></span>
        <span>BUREAUHAUS STUDIO</span>
      </div>
      <div class="meta-row">
        <span id="status-label" class="pill">Connecting…</span>
        <span id="seq-label" class="pill">seq 0</span>
        <span class="pill">${escapeHtmlAttr(serverUrl)}</span>
        <button id="refresh-btn" class="refresh" type="button">Refresh</button>
      </div>
    </header>

    <section class="studio-card" aria-label="Hi-Bit Pixel Studio">
      <canvas id="studio-canvas" width="640" height="220"></canvas>
    </section>

    <section class="counts" aria-label="Board column counts">
      <div class="stat"><div class="stat-label">Ready</div><div id="cnt-ready" class="stat-value">0</div></div>
      <div class="stat"><div class="stat-label">Active</div><div id="cnt-in_progress" class="stat-value">0</div></div>
      <div class="stat"><div class="stat-label">Review</div><div id="cnt-review" class="stat-value">0</div></div>
      <div class="stat"><div class="stat-label">Blocked</div><div id="cnt-blocked" class="stat-value">0</div></div>
      <div class="stat"><div class="stat-label">Done</div><div id="cnt-done" class="stat-value">0</div></div>
    </section>

    <section class="cards-panel">
      <h2 class="cards-title">Active Board Queue</h2>
      <div id="card-list" class="card-list">
        <div class="empty">Waiting for /api/board snapshot…</div>
      </div>
    </section>
  </main>

  <script id="bureauhaus-app-config" type="application/json">${serializeInlineJson(configPayload)}</script>
  <script>
    (function () {
      var cfgEl = document.getElementById('bureauhaus-app-config');
      var cfg = cfgEl ? JSON.parse(cfgEl.textContent || '{}') : {};
      var serverMeta = document.querySelector('meta[name="bureauhaus-server-url"]');
      var tokenMeta = document.querySelector('meta[name="bureauhaus-bearer-token"]');
      var serverUrl = (serverMeta && serverMeta.getAttribute('content')) || cfg.serverUrl || '${escapeHtmlAttr(serverUrl)}';
      var bearerToken = (tokenMeta && tokenMeta.getAttribute('content')) || '';
      var boardUrl = serverUrl.replace(/\\/+$/, '') + '/api/board';
      var eventsUrl = serverUrl.replace(/\\/+$/, '') + '/api/events';

      var state = {
        counts: { backlog: 0, ready: 0, in_progress: 0, review: 0, blocked: 0, done: 0, archived: 0 },
        cards: [],
        active_agents: [],
        latest_event_seq: 0,
        tick: 0
      };

      var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      var canvas = document.getElementById('studio-canvas');
      var ctx = canvas ? canvas.getContext('2d') : null;
      var statusDot = document.getElementById('status-dot');
      var statusLabel = document.getElementById('status-label');
      var seqLabel = document.getElementById('seq-label');
      var cardList = document.getElementById('card-list');

      function setStatus(mode, text) {
        if (statusDot) {
          statusDot.className = 'dot' + (mode === 'live' ? ' live' : mode === 'offline' ? ' offline' : '');
        }
        if (statusLabel) {
          statusLabel.textContent = text;
        }
      }

      function deptColor(dept) {
        if (!dept) return '#2bb3a3';
        var key = String(dept).toLowerCase();
        if (key === 'qa' || key === 'policy') return '#e0a63e';
        if (key === 'art' || key === 'design' || key === 'ui') return '#e07a63';
        if (key === 'sound' || key === 'mcp' || key === 'release') return '#a394e8';
        return '#2bb3a3';
      }

      function hashSeed(input) {
        var h = 2166136261;
        var s = String(input || 'agent');
        for (var i = 0; i < s.length; i++) {
          h ^= s.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return h >>> 0;
      }

      function drawStudio() {
        if (!ctx || !canvas) return;
        ctx.imageSmoothingEnabled = false;
        var w = canvas.width;
        var h = canvas.height;
        ctx.fillStyle = '#0d0f13';
        ctx.fillRect(0, 0, w, h);

        // Exterior night skyline window band
        ctx.fillStyle = '#121622';
        ctx.fillRect(16, 12, w - 32, 48);
        ctx.fillStyle = '#1d2436';
        for (var bx = 24; bx < w - 40; bx += 38) {
          var bh = 16 + ((bx * 7) % 24);
          ctx.fillRect(bx, 60 - bh, 26, bh);
        }

        // Studio floor tiles
        ctx.fillStyle = '#14161c';
        ctx.fillRect(16, 64, w - 32, h - 80);
        ctx.fillStyle = '#1a1d24';
        for (var fx = 16; fx < w - 16; fx += 32) {
          ctx.fillRect(fx, 64, 1, h - 80);
        }

        // Department suite partitions
        var zones = [
          { name: 'CORE', color: '#2bb3a3', x: 24 },
          { name: 'QA / POLICY', color: '#e0a63e', x: 184 },
          { name: 'STUDIO / UI', color: '#e07a63', x: 344 },
          { name: 'LOUNGE / OPS', color: '#a394e8', x: 504 }
        ];
        for (var z = 0; z < zones.length; z++) {
          var zone = zones[z];
          ctx.fillStyle = '#242834';
          ctx.fillRect(zone.x, 64, 1, h - 80);
          ctx.fillStyle = zone.color;
          ctx.fillRect(zone.x + 8, 70, 34, 3);
          ctx.fillStyle = '#9aa3b2';
          ctx.font = 'bold 9px monospace';
          ctx.fillText(zone.name, zone.x + 8, 84);
        }

        // Server rack with blinking telemetry LEDs
        ctx.fillStyle = '#1f232d';
        ctx.fillRect(524, 96, 36, 72);
        ctx.fillStyle = '#101218';
        ctx.fillRect(528, 102, 28, 60);
        for (var led = 0; led < 5; led++) {
          var on = ((state.tick + led) % 3) !== 0;
          ctx.fillStyle = on ? (led % 2 === 0 ? '#2bb3a3' : '#e0a63e') : '#2a2e38';
          ctx.fillRect(532, 108 + led * 10, 6, 4);
        }

        // Chilled glass beverage fridge
        ctx.fillStyle = '#222733';
        ctx.fillRect(574, 96, 34, 72);
        ctx.fillStyle = '#18343d';
        ctx.fillRect(578, 102, 26, 42);
        ctx.fillStyle = '#2bb3a3';
        ctx.fillRect(582, 114, 6, 8);
        ctx.fillStyle = '#e07a63';
        ctx.fillRect(592, 114, 6, 8);

        // Render workstations + real active agents
        var agents = state.active_agents.slice(0, 6);
        var skins = ['#f0c8a0', '#d9a47c', '#9e6b4f', '#f5d7b8'];
        var hairs = ['#23262e', '#784830', '#d8a64e', '#a394e8'];

        for (var i = 0; i < Math.max(agents.length, 3); i++) {
          var deskX = 36 + (i % 3) * 160;
          var deskY = i < 3 ? 116 : 162;

          // Desk + ultrawide monitor
          ctx.fillStyle = '#262932';
          ctx.fillRect(deskX, deskY + 20, 74, 12);
          ctx.fillStyle = '#11141c';
          ctx.fillRect(deskX + 14, deskY + 4, 46, 16);
          ctx.fillStyle = '#2bb3a3';
          ctx.fillRect(deskX + 18, deskY + 8, 22, 3);
          ctx.fillStyle = '#e0a63e';
          ctx.fillRect(deskX + 18, deskY + 13, 30, 3);

          var agent = agents[i];
          if (!agent) continue;

          var seed = hashSeed(agent.id || agent.display_name);
          var skin = skins[seed % skins.length];
          var hair = hairs[(seed >> 2) % hairs.length];
          var accent = deptColor(agent.department_id);
          var bob = (!reducedMotion && agent.status === 'working' && (state.tick % 2 === 1)) ? -1 : 0;

          // Pixel paper-doll avatar
          var ax = deskX + 29;
          var ay = deskY - 6 + bob;
          ctx.fillStyle = hair;
          ctx.fillRect(ax + 2, ay, 12, 4);
          ctx.fillStyle = skin;
          ctx.fillRect(ax + 2, ay + 4, 12, 8);
          ctx.fillStyle = '#111318';
          ctx.fillRect(ax + 5, ay + 7, 2, 2);
          ctx.fillRect(ax + 9, ay + 7, 2, 2);
          ctx.fillStyle = accent;
          ctx.fillRect(ax, ay + 12, 16, 10);

          if (agent.status === 'blocked') {
            ctx.fillStyle = '#e07a63';
            ctx.fillRect(ax + 16, ay - 8, 12, 12);
            ctx.fillStyle = '#0b0c0e';
            ctx.font = 'bold 9px monospace';
            ctx.fillText('?', ax + 19, ay + 1);
          }

          ctx.fillStyle = '#cfd5e0';
          ctx.font = '9px monospace';
          ctx.fillText(String(agent.display_name || agent.id).slice(0, 14), deskX, deskY + 42);
        }
      }

      function renderBoard(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (snapshot.counts) state.counts = snapshot.counts;
        if (Array.isArray(snapshot.cards)) state.cards = snapshot.cards;
        if (Array.isArray(snapshot.active_agents)) state.active_agents = snapshot.active_agents;
        if (typeof snapshot.latest_event_seq === 'number') state.latest_event_seq = snapshot.latest_event_seq;

        var keys = ['ready', 'in_progress', 'review', 'blocked', 'done'];
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k];
          var el = document.getElementById('cnt-' + key);
          if (el) el.textContent = String((state.counts && state.counts[key]) || 0);
        }
        if (seqLabel) {
          seqLabel.textContent = 'seq ' + String(state.latest_event_seq || 0);
        }

        if (cardList) {
          cardList.textContent = '';
          if (state.cards.length === 0) {
            var empty = document.createElement('div');
            empty.className = 'empty';
            empty.textContent = 'No active cards on board.';
            cardList.appendChild(empty);
          } else {
            var shown = state.cards.slice(0, 14);
            for (var i = 0; i < shown.length; i++) {
              var card = shown[i];
              var row = document.createElement('div');
              row.className = 'card-item';

              var main = document.createElement('div');
              main.className = 'card-main';
              var idSpan = document.createElement('span');
              idSpan.className = 'card-id';
              idSpan.textContent = card.id;
              var titleSpan = document.createElement('span');
              titleSpan.textContent = card.title;
              main.appendChild(idSpan);
              main.appendChild(titleSpan);

              var colSpan = document.createElement('span');
              colSpan.className = 'card-col';
              colSpan.textContent = card.priority + ' · ' + card.column;

              row.appendChild(main);
              row.appendChild(colSpan);
              cardList.appendChild(row);
            }
          }
        }
        drawStudio();
      }

      async function fetchBoard() {
        try {
          var headers = bearerToken ? { Authorization: 'Bearer ' + bearerToken } : {};
          var res = await fetch(boardUrl, { headers: headers });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          var data = await res.json();
          renderBoard(data);
          setStatus('live', 'Connected');
        } catch (err) {
          setStatus('offline', 'Server unreachable');
          drawStudio();
        }
      }

      function connectEvents() {
        if (typeof EventSource !== 'function') return;
        try {
          var es = new EventSource(eventsUrl);
          es.onopen = function () {
            setStatus('live', 'Live SSE');
          };
          es.onmessage = function () {
            void fetchBoard();
          };
          es.onerror = function () {
            setStatus('connecting', 'Reconnecting SSE…');
          };
        } catch {
          // Ignore EventSource errors in restricted iframes
        }
      }

      window.addEventListener('message', function (ev) {
        var msg = ev && ev.data;
        if (msg && msg.method === 'ui/notifications/tool-result' && msg.params && msg.params.structuredContent) {
          renderBoard(msg.params.structuredContent);
        }
      });

      var refreshBtn = document.getElementById('refresh-btn');
      if (refreshBtn) {
        refreshBtn.addEventListener('click', function () {
          void fetchBoard();
        });
      }

      drawStudio();
      void fetchBoard();
      connectEvents();

      if (!reducedMotion) {
        setInterval(function () {
          state.tick += 1;
          drawStudio();
        }, 650);
      }
    })();
  </script>
</body>
</html>`;
}

/**
 * Builds the HTML document for the Bureauhaus `ui://bureauhaus/studio` MCP App.
 * If `staticHtmlPath` exists and is readable, serves it with injected server URL metadata;
 * otherwise builds a self-contained dark-matte Canvas 2D Studio & Board HTML view.
 */
export function buildMcpAppHtml(options: BureauhausMcpAppOptions = {}): string {
  const serverUrl = normalizeServerUrl(options.serverUrl);
  const bearerToken = options.bearerToken?.trim();
  const staticHtml = tryReadStaticHtml(options.staticHtmlPath);

  if (staticHtml !== null) {
    let injected = upsertMetaTag(staticHtml, 'bureauhaus-server-url', serverUrl);
    if (bearerToken && bearerToken.length > 0) {
      injected = upsertMetaTag(injected, 'bureauhaus-bearer-token', bearerToken);
    }
    return injected;
  }

  return buildFallbackMcpAppHtml(serverUrl, bearerToken);
}

/**
 * Registers the `ui://bureauhaus/studio` MCP App resource on a Bureauhaus `McpServer`.
 */
export function registerBureauhausMcpAppResource(
  server: McpServer,
  options: BureauhausMcpAppOptions = {},
): void {
  const serverUrl = normalizeServerUrl(options.serverUrl);
  const connectOrigin = extractHttpOrigin(serverUrl);
  const uiMeta: Record<string, unknown> = {
    prefersBorder: false,
    ...(connectOrigin ? { csp: { connectDomains: [connectOrigin] } } : {}),
  };

  server.registerResource(
    'bureauhaus-studio',
    BUREAUHAUS_UI_URI,
    {
      title: 'Bureauhaus Studio',
      description:
        'Dark-matte Hi-Bit Pixel Studio & live Ops Board MCP App view connected to Bureauhaus HTTP/SSE.',
      mimeType: 'text/html',
      _meta: {
        ui: uiMeta,
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/html',
          text: buildMcpAppHtml(options),
        },
      ],
    }),
  );
}

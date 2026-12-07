/**
 * Alex Antares — Built-in Web Dashboard (Zero external dependencies)
 * Styled with the Antares Obsidian & Electric Cyan brand identity.
 */

function renderDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Alex Antares — Command & Connections Dashboard</title>
  <style>
    :root {
      --bg: #050911;
      --bg-card: #0B1220;
      --bg-input: #060B14;
      --border: #16263D;
      --cyan: #00C2FF;
      --cyan-soft: rgba(0, 194, 255, 0.14);
      --text: #F1F7FF;
      --muted: #7D93B2;
      --green: #10B981;
      --amber: #F59E0B;
      --red: #EF4444;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: radial-gradient(circle at top right, #0D1B2E 0%, var(--bg) 55%);
      color: var(--text);
      min-height: 100vh;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px 28px;
      border-bottom: 1px solid var(--border);
      background: rgba(6, 10, 18, 0.9);
      backdrop-filter: blur(8px);
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand-title { font-size: 18px; font-weight: 700; letter-spacing: 2px; }
    .brand-sub { font-size: 11px; color: var(--cyan); letter-spacing: 1.8px; }
    .status-pill {
      display: inline-flex; align-items: center; gap: 8px;
      padding: 6px 14px; border-radius: 999px;
      background: var(--cyan-soft); border: 1px solid rgba(0,194,255,0.35);
      font-size: 12px; font-weight: 600;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--green); }
    .dot.paused { background: var(--red); }
    .container { max-width: 1180px; margin: 0 auto; padding: 24px 20px 60px; }
    .tabs { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 24px; }
    .tab-btn {
      background: var(--bg-card); color: var(--muted); border: 1px solid var(--border);
      padding: 10px 18px; border-radius: 10px; cursor: pointer; font-weight: 600; font-size: 14px;
      transition: all 0.15s;
    }
    .tab-btn.active, .tab-btn:hover {
      color: var(--text); border-color: var(--cyan); background: var(--cyan-soft);
    }
    .panel { display: none; }
    .panel.active { display: block; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(330px, 1fr)); gap: 18px; }
    .card {
      background: var(--bg-card); border: 1px solid var(--border);
      border-radius: 14px; padding: 20px;
    }
    .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
    .card-title { font-size: 16px; font-weight: 700; }
    .badge {
      font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 999px;
      text-transform: uppercase; letter-spacing: 0.8px;
    }
    .badge.ok { background: rgba(16,185,129,0.15); color: #34D399; border: 1px solid rgba(16,185,129,0.4); }
    .badge.warn { background: rgba(245,158,11,0.15); color: #FBBF24; border: 1px solid rgba(245,158,11,0.4); }
    label { display: block; font-size: 12px; color: var(--muted); margin: 10px 0 5px; }
    input, textarea, select {
      width: 100%; background: var(--bg-input); color: var(--text);
      border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px;
      font-size: 13px; outline: none;
    }
    input:focus, textarea:focus, select:focus { border-color: var(--cyan); }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      background: var(--cyan); color: #04101D; border: none; border-radius: 8px;
      padding: 10px 16px; font-weight: 700; font-size: 13px; cursor: pointer;
      margin-top: 12px; transition: opacity 0.15s;
    }
    .btn:hover { opacity: 0.9; }
    .btn.secondary { background: transparent; color: var(--cyan); border: 1px solid var(--cyan); }
    .btn.danger { background: rgba(239,68,68,0.16); color: #FCA5A5; border: 1px solid rgba(239,68,68,0.4); }
    .btn.success { background: rgba(16,185,129,0.18); color: #6EE7B7; border: 1px solid rgba(16,185,129,0.45); }
    .hint { font-size: 12px; color: var(--muted); margin-top: 6px; line-height: 1.45; }
    .toast {
      position: fixed; bottom: 20px; right: 20px; background: #0D1B2E;
      border: 1px solid var(--cyan); color: var(--text); padding: 12px 18px;
      border-radius: 10px; font-size: 13px; display: none; z-index: 50; max-width: 380px;
    }
    .auth-overlay {
      position: fixed; inset: 0; background: rgba(4, 7, 12, 0.94);
      display: flex; align-items: center; justify-content: center; z-index: 40; padding: 20px;
    }
    .auth-box {
      width: 100%; max-width: 420px; background: var(--bg-card);
      border: 1px solid var(--border); border-radius: 16px; padding: 28px;
    }
    .item-row {
      border-top: 1px solid var(--border); padding: 12px 0;
      display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
    }
    .item-row:first-child { border-top: none; }
    pre {
      background: var(--bg-input); border: 1px solid var(--border); border-radius: 8px;
      padding: 12px; font-size: 12px; overflow-x: auto; color: #BAE6FD; white-space: pre-wrap;
    }
    .svg-preview svg { width: 100%; max-width: 340px; height: auto; border-radius: 10px; border: 1px solid var(--border); margin-top: 12px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <svg width="34" height="34" viewBox="0 0 40 48" xmlns="http://www.w3.org/2000/svg">
        <line x1="20" y1="6" x2="4" y2="42" stroke="#00C2FF" stroke-width="3.2" stroke-linecap="round"/>
        <line x1="20" y1="6" x2="36" y2="42" stroke="#00C2FF" stroke-width="3.2" stroke-linecap="round"/>
        <circle cx="20" cy="6" r="4" fill="#060A12" stroke="#38EEFF" stroke-width="2.2"/>
        <circle cx="11" cy="25" r="3" fill="#060A12" stroke="#00C2FF" stroke-width="2"/>
        <circle cx="29" cy="25" r="3" fill="#060A12" stroke="#00C2FF" stroke-width="2"/>
        <circle cx="4" cy="42" r="3" fill="#060A12" stroke="#00C2FF" stroke-width="2"/>
        <circle cx="36" cy="42" r="3" fill="#060A12" stroke="#00C2FF" stroke-width="2"/>
      </svg>
      <div>
        <div class="brand-title">ALEX ANTARES</div>
        <div class="brand-sub">AUTOMATION · INTELLIGENCE · GROWTH</div>
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:12px;">
      <div class="status-pill"><span class="dot" id="hdr-dot"></span><span id="hdr-status">Connecting...</span></div>
      <button class="btn secondary" style="margin-top:0;padding:7px 12px;" onclick="logout()">Lock</button>
    </div>
  </header>

  <div class="auth-overlay" id="auth-overlay">
    <div class="auth-box">
      <h2 style="margin-bottom:6px;">Operator Sign In</h2>
      <p class="hint">Enter your <code>OPERATOR_API_KEY</code> to unlock Alex Antares connections and controls.</p>
      <label for="api-key-input">Operator API Key</label>
      <input type="password" id="api-key-input" placeholder="Paste OPERATOR_API_KEY..." />
      <button class="btn" style="width:100%;" onclick="login()">Unlock Dashboard</button>
      <p class="hint" id="auth-err" style="color:#FCA5A5;"></p>
    </div>
  </div>

  <div class="container">
    <div class="tabs">
      <button class="tab-btn active" onclick="switchTab('connections', this)">🔌 Connections</button>
      <button class="tab-btn" onclick="switchTab('pending', this)">📥 Pending Queue</button>
      <button class="tab-btn" onclick="switchTab('studio', this)">🎨 Social & Design Studio</button>
      <button class="tab-btn" onclick="switchTab('videos', this)">🎬 Video Studio</button>
      <button class="tab-btn" onclick="switchTab('system', this)">⚙️ System & Audit</button>
    </div>

    <!-- TAB 1: CONNECTIONS -->
    <div id="tab-connections" class="panel active">
      <div class="grid" id="connections-grid"></div>
      <div style="margin-top:18px;display:flex;gap:12px;flex-wrap:wrap;">
        <button class="btn" onclick="saveConnections()">💾 Save All Connections</button>
        <button class="btn secondary" onclick="linkTelegramWebhook()">🔗 1-Click Link Telegram Webhook</button>
      </div>
      <p class="hint" style="margin-top:10px;">
        <strong>WhatsApp Webhook URL</strong> (for Meta Developer Portal): <code id="wa-webhook-url"></code>
      </p>
    </div>

    <!-- TAB 2: PENDING -->
    <div id="tab-pending" class="panel">
      <div class="card">
        <div class="card-header">
          <div class="card-title">Pending Escalations & Approvals</div>
          <button class="btn secondary" style="margin-top:0;" onclick="loadPending()">Refresh</button>
        </div>
        <div id="pending-list"><p class="hint">Loading...</p></div>
      </div>
    </div>

    <!-- TAB 3: SOCIAL & DESIGN STUDIO -->
    <div id="tab-studio" class="panel">
      <div class="grid">
        <div class="card">
          <div class="card-title" style="margin-bottom:10px;">📢 Direct Social Post</div>
          <label>Platform</label>
          <select id="post-platform">
            <option value="instagram">Instagram Business</option>
            <option value="facebook">Facebook Page</option>
          </select>
          <label>Public Image URL (required for Instagram JPEG/PNG)</label>
          <input type="text" id="post-media-url" placeholder="https://example.com/your-image.jpg" />
          <label>Post Copy (word "AI" is automatically filtered)</label>
          <textarea id="post-text" rows="4" placeholder="Write your post..."></textarea>
          <button class="btn" onclick="publishDirectPost()">Publish Now</button>
          <pre id="post-output" style="margin-top:12px;display:none;"></pre>
        </div>

        <div class="card">
          <div class="card-title" style="margin-bottom:10px;">💡 Proactive Content Ideas</div>
          <p class="hint">Have Alex brainstorm fresh hospitality content ideas and queue them for your review.</p>
          <button class="btn" onclick="brainstormIdeas()">Brainstorm 3 Fresh Ideas</button>
          <pre id="ideas-output" style="margin-top:12px;display:none;"></pre>
        </div>

        <div class="card">
          <div class="card-title" style="margin-bottom:10px;">🎨 Antares Design Studio</div>
          <p class="hint">Generate a branded 1080×1080 flyer using your Antares colors & constellation mark.</p>
          <label>Event or Topic</label>
          <input type="text" id="design-topic" placeholder="e.g. World Tourism Day or 24/7 Booking Recovery" />
          <button class="btn" onclick="generateDesign()">Create Branded Flyer</button>
          <div class="svg-preview" id="design-preview"></div>
          <div style="margin-top:16px;border-top:1px solid var(--border);padding-top:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <strong style="font-size:13px;">🖼️ Saved Flyers</strong>
              <button class="btn secondary" style="margin-top:0;padding:5px 10px;font-size:12px;" onclick="loadDesigns()">Refresh</button>
            </div>
            <div id="designs-list"><p class="hint">No flyers yet.</p></div>
          </div>
        </div>
      </div>
    </div>

    <!-- TAB 3B: VIDEO STUDIO -->
    <div id="tab-videos" class="panel">
      <div class="grid">
        <div class="card">
          <div class="card-title" style="margin-bottom:10px;">🎬 Kinetic Motion Video Generator</div>
          <p class="hint">Creates a 10-second SaaS-style kinetic typography & Antares logo reveal advert.</p>
          <label>Ad Topic / Offer</label>
          <input type="text" id="video-topic" placeholder="e.g. 24/7 Hospitality Booking Recovery" />
          <label>Format</label>
          <select id="video-aspect">
            <option value="1:1">Square Feed (1080×1080)</option>
            <option value="9:16">Vertical Reels / TikTok (1080×1920)</option>
          </select>
          <label>Target Platform</label>
          <select id="video-platform">
            <option value="instagram">Instagram</option>
            <option value="facebook">Facebook</option>
          </select>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn" onclick="generateVideo()">🎬 Generate Motion Video</button>
            <button class="btn secondary" onclick="downloadCurrentVideo()">⬇️ Download Video (.webm)</button>
          </div>
          <div style="margin-top:16px;">
            <canvas id="video-canvas" width="1080" height="1080" style="width:100%;max-width:380px;border-radius:12px;border:1px solid var(--border);background:#060A12;"></canvas>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">📼 Videos Alex Made Automatically</div>
            <button class="btn secondary" style="margin-top:0;" onclick="loadVideos()">Refresh</button>
          </div>
          <p class="hint" style="margin-bottom:10px;">Alex creates these motion ads on schedule by himself. Click Play to watch or Download (.webm).</p>
          <div id="videos-list"><p class="hint">Loading videos...</p></div>
        </div>
      </div>
    </div>

    <!-- TAB 4: SYSTEM & AUDIT -->
    <div id="tab-system" class="panel">
      <div class="grid">
        <div class="card">
          <div class="card-title" style="margin-bottom:10px;">🛡️ System Controls</div>
          <pre id="status-pre">Loading...</pre>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn danger" onclick="runCmd('/pause all')">⏸️ Pause All</button>
            <button class="btn success" onclick="runCmd('/resume')">▶️ Resume</button>
            <button class="btn secondary" onclick="runCmd('/digest')">☀️ Daily Digest</button>
          </div>
        </div>
        <div class="card">
          <div class="card-title" style="margin-bottom:10px;">📜 Recent Audit Logs</div>
          <pre id="audit-pre">Loading...</pre>
        </div>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    let API_KEY = sessionStorage.getItem('antares_api_key') || '';
    document.getElementById('wa-webhook-url').textContent = window.location.origin + '/webhooks/whatsapp';

    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(() => { el.style.display = 'none'; }, 4000);
    }

    async function api(path, options = {}) {
      const res = await fetch(path, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + API_KEY,
          ...(options.headers || {})
        }
      });
      if (res.status === 401 || res.status === 403) {
        document.getElementById('auth-overlay').style.display = 'flex';
        throw new Error('Unauthorized — check OPERATOR_API_KEY');
      }
      return res.json();
    }

    async function login() {
      API_KEY = document.getElementById('api-key-input').value.trim();
      try {
        await api('/api/connections');
        sessionStorage.setItem('antares_api_key', API_KEY);
        document.getElementById('auth-overlay').style.display = 'none';
        document.getElementById('auth-err').textContent = '';
        await refreshAll();
      } catch (e) {
        document.getElementById('auth-err').textContent = e.message;
      }
    }

    function logout() {
      sessionStorage.removeItem('antares_api_key');
      API_KEY = '';
      document.getElementById('auth-overlay').style.display = 'flex';
    }

    function switchTab(name, btn) {
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.getElementById('tab-' + name).classList.add('active');
      btn.classList.add('active');
      if (name === 'pending') loadPending();
      if (name === 'videos') loadVideos();
      if (name === 'system') loadSystem();
    }

    async function loadConnections() {
      const data = await api('/api/connections');
      const grid = document.getElementById('connections-grid');
      grid.innerHTML = '';
      for (const [groupKey, group] of Object.entries(data.connections)) {
        let fieldsHtml = '';
        for (const [envKey, meta] of Object.entries(group.fields)) {
          fieldsHtml += '<label>' + envKey + (meta.configured ? ' <span style="color:#34D399;">(set: ' + meta.preview + ')</span>' : ' <span style="color:#FBBF24;">(not set)</span>') + '</label>';
          fieldsHtml += '<input data-conn-key="' + envKey + '" type="' + (meta.secret ? 'password' : 'text') + '" placeholder="' + (meta.configured ? 'Leave blank to keep current' : 'Enter ' + envKey) + '" />';
        }
        grid.innerHTML += '<div class="card"><div class="card-header"><div class="card-title">' + group.label + '</div><span class="badge ' + (group.connected ? 'ok' : 'warn') + '">' + (group.connected ? 'Connected' : 'Setup Needed') + '</span></div>' + fieldsHtml + '</div>';
      }
    }

    async function saveConnections() {
      const payload = { APP_BASE_URL: window.location.origin };
      document.querySelectorAll('[data-conn-key]').forEach(inp => {
        if (inp.value.trim()) payload[inp.dataset.connKey] = inp.value.trim();
      });
      const res = await api('/api/connections', { method: 'POST', body: JSON.stringify(payload) });
      toast('Saved: ' + (res.updatedKeys.length ? res.updatedKeys.join(', ') : 'No changes'));
      await loadConnections();
    }

    async function linkTelegramWebhook() {
      try {
        const res = await api('/api/connections/telegram-webhook', {
          method: 'POST',
          body: JSON.stringify({ baseUrl: window.location.origin })
        });
        toast('Telegram webhook linked: ' + res.webhookUrl);
      } catch (e) {
        toast('Webhook error: ' + e.message);
      }
    }

    async function loadPending() {
      const data = await api('/api/escalations/pending');
      const list = document.getElementById('pending-list');
      if (!data.pending || data.pending.length === 0) {
        list.innerHTML = '<p class="hint">Zero pending items. Everything is clear.</p>';
        return;
      }
      list.innerHTML = data.pending.map(item =>
        '<div class="item-row"><div><strong>' + item.title + '</strong><p class="hint">' + item.summary + '</p></div>' +
        '<div style="display:flex;gap:8px;"><button class="btn success" style="margin-top:0;" onclick="resolveItem(\\'' + item._id + '\\', \\'approve\\')">Approve</button>' +
        '<button class="btn danger" style="margin-top:0;" onclick="resolveItem(\\'' + item._id + '\\', \\'reject\\')">Reject</button></div></div>'
      ).join('');
    }

    async function resolveItem(id, action) {
      const res = await api('/api/escalations/' + id + '/' + action, { method: 'POST' });
      toast(res.success ? ('Item ' + action + 'd & state updated!') : ('Failed: ' + (res.message || 'Unknown error')));
      await Promise.all([loadPending(), refreshAll()]);
    }

    async function publishDirectPost() {
      const platform = document.getElementById('post-platform').value;
      const text = document.getElementById('post-text').value.trim();
      const mediaUrl = document.getElementById('post-media-url').value.trim();
      if (!text) return toast('Enter post text first');
      const res = await api('/api/social/post', {
        method: 'POST',
        body: JSON.stringify({ platform, text, mediaUrl })
      });
      const out = document.getElementById('post-output');
      out.style.display = 'block';
      out.textContent = res.reply || res.error || JSON.stringify(res);
      toast(res.success ? 'Post published!' : 'Publish returned an error — see output');
    }

    async function brainstormIdeas() {
      const res = await api('/api/console/command', { method: 'POST', body: JSON.stringify({ command: '/ideas facebook' }) });
      const out = document.getElementById('ideas-output');
      out.style.display = 'block';
      out.textContent = res.reply;
      toast('Fresh ideas brainstormed!');
    }

    async function svgToPngBase64(svgText) {
      return new Promise((resolve, reject) => {
        const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = 1080;
          c.height = 1080;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, 1080, 1080);
          URL.revokeObjectURL(url);
          resolve(c.toDataURL('image/png'));
        };
        img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
      });
    }

    async function generateDesign() {
      const topic = document.getElementById('design-topic').value.trim() || '24/7 Hospitality Guest Care';
      const res = await api('/api/designs/create', { method: 'POST', body: JSON.stringify({ topic }) });
      document.getElementById('design-preview').innerHTML = res.svgContent || '';
      if (res.designId && res.svgContent) {
        try {
          const pngBase64 = await svgToPngBase64(res.svgContent);
          await api('/api/designs/' + res.designId + '/png', { method: 'POST', body: JSON.stringify({ pngBase64 }) });
        } catch (_) {}
      }
      await loadDesigns();
      toast('Branded flyer created & saved!');
    }

    async function loadDesigns() {
      const data = await api('/api/designs');
      const list = document.getElementById('designs-list');
      if (!data.designs || data.designs.length === 0) {
        list.innerHTML = '<p class="hint">No flyers yet. Create one above!</p>';
        return;
      }
      window.__savedDesigns = data.designs;
      list.innerHTML = data.designs.map((d, idx) =>
        '<div class="item-row" style="align-items:center;">' +
          '<div style="display:flex;align-items:center;gap:10px;">' +
            '<div style="width:54px;height:54px;overflow:hidden;border-radius:8px;border:1px solid var(--border);flex-shrink:0;">' +
              (d.svgContent || '').replace(/width="1080" height="1080"/, 'width="54" height="54"') +
            '</div>' +
            '<div><strong style="font-size:13px;">' + d.eventName + '</strong><p class="hint">' + d.designId + '</p></div>' +
          '</div>' +
          '<button class="btn secondary" style="margin-top:0;padding:6px 10px;font-size:12px;" onclick="attachFlyerToPost(' + idx + ')">📎 Attach to Post</button>' +
        '</div>'
      ).join('');
    }

    async function attachFlyerToPost(idx) {
      const d = window.__savedDesigns && window.__savedDesigns[idx];
      if (!d) return;
      toast('Preparing flyer PNG for Instagram...');
      if (!d.hasPng && d.svgContent) {
        try {
          const pngBase64 = await svgToPngBase64(d.svgContent);
          await api('/api/designs/' + d.designId + '/png', { method: 'POST', body: JSON.stringify({ pngBase64 }) });
        } catch (_) {}
      }
      const publicUrl = window.location.origin + '/public/media/' + d.designId + '.png';
      document.getElementById('post-media-url').value = publicUrl;
      if (!document.getElementById('post-text').value.trim() && d.caption) {
        document.getElementById('post-text').value = d.caption;
      }
      toast('Flyer attached! Ready to click Publish Now.');
    }

    let currentVideoSpec = null;
    let videoAnimFrame = null;

    function drawVideoFrame(ctx, W, H, tSec, spec) {
      const s = spec?.script || {
        beat1: 'MISSED CALLS COST BOOKINGS.',
        beat2: '24/7 AUTOMATED GUEST CARE.',
        pills: ['WhatsApp', 'SMS', 'Voice'],
        beat3: 'RECOVER EVERY DIRECT BOOKING.'
      };
      // Background + subtle blueprint grid
      ctx.fillStyle = '#060A12';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(16, 35, 56, 0.55)';
      ctx.lineWidth = 1;
      for (let x = 0; x < W; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      for (let y = 0; y < H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

      ctx.textAlign = 'center';
      const cx = W / 2;
      const cy = H / 2;

      if (tSec < 2.5) {
        const alpha = Math.min(1, tSec * 2.5);
        ctx.fillStyle = 'rgba(241, 247, 255, ' + alpha + ')';
        ctx.font = 'bold 58px Arial, sans-serif';
        wrapCanvasText(ctx, s.beat1, cx, cy - 10, W - 160, 72);
      } else if (tSec < 5.5) {
        const local = tSec - 2.5;
        const sweep = Math.min(1, local * 2);
        ctx.fillStyle = '#00C2FF';
        ctx.fillRect(cx - 180 * sweep, cy - 130, 360 * sweep, 5);
        ctx.fillStyle = '#F1F7FF';
        ctx.font = 'bold 52px Arial, sans-serif';
        wrapCanvasText(ctx, s.beat2, cx, cy - 50, W - 160, 64);
        const pills = s.pills || ['WhatsApp', 'SMS', 'Voice'];
        pills.forEach((p, idx) => {
          if (local > 0.35 + idx * 0.3) {
            const px = cx + (idx - 1) * 230;
            ctx.fillStyle = 'rgba(0, 194, 255, 0.14)';
            ctx.strokeStyle = '#00C2FF';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.roundRect(px - 95, cy + 50, 190, 56, 28);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#7DD3FC';
            ctx.font = 'bold 26px Arial, sans-serif';
            ctx.fillText('✓ ' + p, px, cy + 87);
          }
        });
      } else if (tSec < 7.5) {
        const alpha = Math.min(1, (tSec - 5.5) * 2.5);
        ctx.fillStyle = 'rgba(0, 194, 255, ' + alpha + ')';
        ctx.font = 'bold 54px Arial, sans-serif';
        wrapCanvasText(ctx, s.beat3, cx, cy, W - 160, 68);
      } else {
        const alpha = Math.min(1, (tSec - 7.5) * 2);
        ctx.save();
        ctx.globalAlpha = alpha;
        // Antares Constellation A Mark
        const ax = cx - 220;
        const ay = cy - 70;
        ctx.strokeStyle = '#00C2FF';
        ctx.lineWidth = 6;
        ctx.beginPath(); ctx.moveTo(ax + 40, ay); ctx.lineTo(ax, ay + 100); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ax + 40, ay); ctx.lineTo(ax + 80, ay + 100); ctx.stroke();
        [[ax + 40, ay], [ax + 20, ay + 52], [ax + 60, ay + 52], [ax, ay + 100], [ax + 80, ay + 100]].forEach(([nx, ny]) => {
          ctx.fillStyle = '#060A12';
          ctx.beginPath(); ctx.arc(nx, ny, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        });
        ctx.fillStyle = '#F1F7FF';
        ctx.font = 'bold 82px Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('NTARES', ax + 96, ay + 95);
        ctx.textAlign = 'center';
        ctx.fillStyle = '#00C2FF';
        ctx.fillRect(cx - 260, cy + 58, 520, 2);
        ctx.fillStyle = '#7DD3FC';
        ctx.font = 'bold 20px Arial, sans-serif';
        ctx.fillText('AUTOMATION  ·  INTELLIGENCE  ·  GROWTH', cx, cy + 96);
        ctx.restore();
      }
    }

    function wrapCanvasText(ctx, text, x, y, maxW, lineH) {
      const words = String(text || '').split(' ');
      let line = '';
      let lines = [];
      for (const w of words) {
        const test = (line + ' ' + w).trim();
        if (ctx.measureText(test).width > maxW && line) {
          lines.push(line);
          line = w;
        } else { line = test; }
      }
      if (line) lines.push(line);
      lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineH));
    }

    function playVideoSpec(spec) {
      currentVideoSpec = spec;
      const canvas = document.getElementById('video-canvas');
      canvas.width = 1080;
      canvas.height = spec.aspect === '9:16' ? 1920 : 1080;
      const ctx = canvas.getContext('2d');
      if (videoAnimFrame) cancelAnimationFrame(videoAnimFrame);
      const start = performance.now();
      function loop(now) {
        const elapsed = ((now - start) / 1000) % 10;
        drawVideoFrame(ctx, canvas.width, canvas.height, elapsed, spec);
        videoAnimFrame = requestAnimationFrame(loop);
      }
      videoAnimFrame = requestAnimationFrame(loop);
    }

    async function generateVideo() {
      const topic = document.getElementById('video-topic').value.trim() || '24/7 Hospitality Booking Recovery';
      const aspect = document.getElementById('video-aspect').value;
      const platform = document.getElementById('video-platform').value;
      const res = await api('/api/videos/create', { method: 'POST', body: JSON.stringify({ topic, aspect, platform }) });
      if (res.video) {
        playVideoSpec(res.video);
        await loadVideos();
        toast('Motion video created & playing!');
      }
    }

    async function loadVideos() {
      const data = await api('/api/videos');
      const list = document.getElementById('videos-list');
      if (!data.videos || data.videos.length === 0) {
        list.innerHTML = '<p class="hint">No videos yet. Generate your first motion ad!</p>';
        return;
      }
      window.__savedVideos = data.videos;
      list.innerHTML = data.videos.map((v, idx) =>
        '<div class="item-row"><div><strong>' + v.topic + '</strong><p class="hint">' + v.aspect + ' · ' + v.platform.toUpperCase() + ' · ' + v.script.beat1 + '</p></div>' +
        '<button class="btn secondary" style="margin-top:0;" onclick="playVideoSpec(window.__savedVideos[' + idx + '])">▶ Play</button></div>'
      ).join('');
      if (!currentVideoSpec) playVideoSpec(data.videos[0]);
    }

    function downloadCurrentVideo() {
      if (!currentVideoSpec) return toast('Generate or play a video first');
      const canvas = document.getElementById('video-canvas');
      if (!canvas.captureStream || typeof MediaRecorder === 'undefined') {
        return toast('Browser does not support MediaRecorder export');
      }
      toast('Recording 10-second WebM video...');
      const stream = canvas.captureStream(60);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
      const chunks = [];
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = (currentVideoSpec.videoId || 'antares-motion') + '.webm';
        a.click();
        toast('Video downloaded!');
      };
      const ctx = canvas.getContext('2d');
      if (videoAnimFrame) cancelAnimationFrame(videoAnimFrame);
      const start = performance.now();
      recorder.start();
      function recLoop(now) {
        const elapsed = (now - start) / 1000;
        if (elapsed >= 10) {
          recorder.stop();
          playVideoSpec(currentVideoSpec);
          return;
        }
        drawVideoFrame(ctx, canvas.width, canvas.height, elapsed, currentVideoSpec);
        videoAnimFrame = requestAnimationFrame(recLoop);
      }
      videoAnimFrame = requestAnimationFrame(recLoop);
    }

    async function runCmd(command) {
      const res = await api('/api/console/command', { method: 'POST', body: JSON.stringify({ command }) });
      toast(command + ' executed');
      loadSystem();
    }

    async function loadSystem() {
      const [statusRes, auditRes] = await Promise.all([
        api('/api/console/command', { method: 'POST', body: JSON.stringify({ command: '/status' }) }),
        api('/api/audit-logs?limit=12')
      ]);
      document.getElementById('status-pre').textContent = statusRes.reply;
      document.getElementById('audit-pre').textContent = JSON.stringify(auditRes.logs || [], null, 2);
    }

    async function refreshAll() {
      const health = await fetch('/health').then(r => r.json());
      const paused = health.systemPaused;
      document.getElementById('hdr-status').textContent = paused ? 'PAUSED' : 'ONLINE · Phase ' + (health.phase ?? 0);
      document.getElementById('hdr-dot').className = 'dot' + (paused ? ' paused' : '');
      await Promise.all([loadConnections(), loadPending(), loadVideos(), loadDesigns()]);
    }

    if (API_KEY) {
      document.getElementById('auth-overlay').style.display = 'none';
      refreshAll().catch(() => {});
    }
  </script>
</body>
</html>`;
}

module.exports = {
  renderDashboardHtml
};

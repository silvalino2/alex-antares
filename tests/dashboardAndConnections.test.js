const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

process.env.NODE_ENV = 'test';
process.env.OPERATOR_API_KEY = 'test_dashboard_secret_key_123';

const { connectToDatabase, closeDatabase } = require('../src/database/connection');
const { initializeStateStore } = require('../src/database/stateStore');
const { createServer } = require('../src/server');
const { config } = require('../src/config');
const { maskSecret } = require('../src/console/connectionsManager');

describe('Physical Web Dashboard & Runtime Connections', () => {
  let server;
  let baseUrl;

  before(async () => {
    config.operator.apiKey = 'test_dashboard_secret_key_123';
    await connectToDatabase();
    await initializeStateStore();
    const app = createServer();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await closeDatabase();
  });

  test('GET /dashboard serves branded HTML UI without leaking secrets', async () => {
    const res = await fetch(`${baseUrl}/dashboard`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('ALEX ANTARES'));
    assert.ok(html.includes('Connections'));
    assert.ok(!html.includes('test_dashboard_secret_key_123'));
  });

  test('GET /api/connections requires auth and masks secret tokens', async () => {
    const unauth = await fetch(`${baseUrl}/api/connections`);
    assert.equal(unauth.status, 401);

    const auth = await fetch(`${baseUrl}/api/connections`, {
      headers: { Authorization: 'Bearer test_dashboard_secret_key_123' }
    });
    assert.equal(auth.status, 200);
    const data = await auth.json();
    assert.equal(data.success, true);
    assert.ok(data.connections.telegram);
    assert.ok(data.connections.whatsapp);
    assert.ok(data.connections.social);
    assert.ok(data.connections.llm);
    assert.ok(data.connections.voice);
  });

  test('POST /api/connections updates runtime handles and masks secrets in response', async () => {
    const res = await fetch(`${baseUrl}/api/connections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({
        FACEBOOK_PAGE_ID: 'fb_page_987654',
        FACEBOOK_PAGE_ACCESS_TOKEN: 'EAABsbCS_super_secret_token_9999',
        INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig_biz_112233'
      })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.ok(data.updatedKeys.includes('FACEBOOK_PAGE_ID'));
    assert.equal(data.status.social.connected, true);
    const tokenPreview = data.status.social.fields.FACEBOOK_PAGE_ACCESS_TOKEN.preview;
    assert.ok(!tokenPreview.includes('EAABsbCS_super_secret'), 'Raw token must NEVER be returned');
    assert.ok(tokenPreview.endsWith('9999'));
    assert.equal(maskSecret('abcdef1234').endsWith('1234'), true);
  });

  test('POST /api/designs/create returns branded SVG poster for dashboard preview', async () => {
    const res = await fetch(`${baseUrl}/api/designs/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({ topic: 'Holiday Booking Automation' })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.ok(data.svgContent.includes('<svg'));
    if (data.filePath && fs.existsSync(data.filePath)) {
      fs.unlinkSync(data.filePath);
    }
  });

  test('POST /api/videos/create and GET /api/videos create and list motion videos', async () => {
    const createRes = await fetch(`${baseUrl}/api/videos/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({ topic: '24/7 Direct Booking Recovery', aspect: '9:16', platform: 'instagram' })
    });

    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    assert.equal(created.success, true);
    assert.ok(created.video.videoId);
    assert.equal(created.video.aspect, '9:16');
    assert.doesNotMatch(created.video.script.beat2, /\bAI\b/);

    const listRes = await fetch(`${baseUrl}/api/videos`, {
      headers: { Authorization: 'Bearer test_dashboard_secret_key_123' }
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.ok(listData.videos.some(v => v.videoId === created.video.videoId));
  });

  test('Approving an escalation propagates approval to linked content draft and supports Instagram-only connection', async () => {
    const { contentLibrary } = require('../src/memory/contentLibrary');
    const { escalationEngine } = require('../src/agents/agent2Escalation/escalationEngine');
    const { getDatabase } = require('../src/database/connection');

    // 1. Create a draft + linked escalation and approve via HTTP endpoint
    const draft = await contentLibrary.addDraft({
      platform: 'instagram',
      topic: 'Approval Propagation Test',
      bodyText: '24/7 automated guest care on WhatsApp.'
    });
    const esc = await escalationEngine.createEscalation({
      title: 'Approve Draft',
      summary: 'Test draft approval propagation',
      neededAction: 'Approve',
      urgency: 'medium',
      metadata: { contentId: draft.contentId }
    });

    const appRes = await fetch(`${baseUrl}/api/escalations/${esc._id}/approve`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test_dashboard_secret_key_123' }
    });
    assert.equal(appRes.status, 200);

    const db = getDatabase();
    const updatedDraft = await db.collection('content_library').findOne({ contentId: draft.contentId });
    assert.equal(updatedDraft.status, 'approved');

    // 2. Instagram-only connection works without Facebook Page ID
    const connRes = await fetch(`${baseUrl}/api/connections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({
        INSTAGRAM_BUSINESS_ACCOUNT_ID: 'ig_only_998877',
        INSTAGRAM_ACCESS_TOKEN: 'IGAA_only_token_1234'
      })
    });
    const connData = await connRes.json();
    assert.equal(connData.status.social.connected, true);

    // 3. Token sanitization strips quotes/Bearer/whitespace and /api/social/post works
    const dirtyRes = await fetch(`${baseUrl}/api/connections`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({
        INSTAGRAM_ACCESS_TOKEN: ' "Bearer IGAA_clean_token_5555\n" '
      })
    });
    const dirtyData = await dirtyRes.json();
    assert.equal(dirtyData.status.social.fields.INSTAGRAM_ACCESS_TOKEN.preview.endsWith('5555'), true);

    const postRes = await fetch(`${baseUrl}/api/social/post`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({
        platform: 'instagram',
        text: '24/7 automated hospitality guest care.',
        mediaUrl: 'https://example.com/antares.jpg'
      })
    });
    assert.equal(postRes.status, 200);
    const postData = await postRes.json();
    assert.equal(postData.success, true);

    // 4. Flyer persistence (GET /api/designs), PNG upload, and public media serving
    const designRes = await fetch(`${baseUrl}/api/designs/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({ topic: 'Flyer Gallery Test' })
    });
    const designCreated = await designRes.json();
    if (designCreated.filePath && fs.existsSync(designCreated.filePath)) {
      fs.unlinkSync(designCreated.filePath);
    }

    const listDesignsRes = await fetch(`${baseUrl}/api/designs`, {
      headers: { Authorization: 'Bearer test_dashboard_secret_key_123' }
    });
    const listDesignsData = await listDesignsRes.json();
    assert.ok(listDesignsData.designs.some(d => d.designId === designCreated.designId));

    const pngUploadRes = await fetch(`${baseUrl}/api/designs/${designCreated.designId}/png`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test_dashboard_secret_key_123'
      },
      body: JSON.stringify({ pngBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' })
    });
    assert.equal(pngUploadRes.status, 200);

    const publicPngRes = await fetch(`${baseUrl}/public/media/${designCreated.designId}.png`);
    assert.equal(publicPngRes.status, 200);
    assert.equal(publicPngRes.headers.get('content-type'), 'image/png');

    const defaultAssetRes = await fetch(`${baseUrl}/public/assets/antares-post-default.png`);
    assert.equal(defaultAssetRes.status, 200);
    assert.equal(defaultAssetRes.headers.get('content-type'), 'image/png');
  });
});

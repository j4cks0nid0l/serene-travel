// Kiểm tra robots.txt, sitemap.xml và URL thật cho dịch vụ/bài viết/trang chủ (module public/_worker.js/seo.js).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contentPage, homePage, pathFor, robotsTxt, seoRoute, sitemapXml} from '../public/_worker.js/seo.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

const rows = {
  'service-combo-vinpearl': {published: JSON.stringify({id: 'service-combo-vinpearl', title: 'Combo Vinpearl', summary: 'Nghỉ dưỡng & vui chơi <b>tại</b> Nha Trang', body: '<p>Nội dung <strong>chính</strong></p><script>alert(1)</script>', cover: '/assets/05ce3a8cc462e7bd4d60.jpg'}), updated: '2026-11-20T08:00:00.000Z'},
  'post-cam-nang-1': {published: JSON.stringify({id: 'post-cam-nang-1', title: 'Cẩm nang Nha Trang', summary: 'Mẹo đi lại', body: '<p>Bài viết</p>', author: 'Serene'}), updated: '2026-11-21T08:00:00.000Z'},
  'service-draft-only': {published: null, updated: '2026-11-22T08:00:00.000Z', draft: '{}'},
  'hotel-abc': {published: JSON.stringify({title: 'Khách sạn', summary: 'x', body: '<p>x</p>'}), updated: '2026-11-22T08:00:00.000Z'},
  'settings': {published: JSON.stringify({heroTitle: 'x'}), updated: '2026-11-22T08:00:00.000Z'},
};

const env = {
  SITE_URL: 'https://example.test/',
  ASSETS: {fetch: async (req) => new Response(new URL(req.url).pathname === '/' ? shell : 'nope', {headers: {'content-type': 'text/html'}})},
  DB: {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            first: async () => (sql.includes('WHERE id=?') ? (rows[args[0]] ? {published: rows[args[0]].published, updated: rows[args[0]].updated} : null) : null),
            all: async () => ({results: []}),
          };
        },
        all: async () => ({
          results: Object.entries(rows).filter(([, r]) => r.published).map(([id, r]) => ({id, updated: r.updated})),
        }),
      };
    },
  },
};

const req = (p) => new Request('https://example.test' + p);

test('robots.txt blocks admin and API and points to the configured sitemap', () => {
  const txt = robotsTxt(env);
  assert.match(txt, /Disallow: \/admin/);
  assert.match(txt, /Disallow: \/api\//);
  assert.match(txt, /Sitemap: https:\/\/example\.test\/sitemap\.xml/);
});

test('pathFor maps only service and post ids to public URLs', () => {
  assert.equal(pathFor('service-combo-vinpearl'), '/dich-vu/combo-vinpearl');
  assert.equal(pathFor('post-cam-nang-1'), '/bai-viet/post-cam-nang-1');
  assert.equal(pathFor('hotel-abc'), null);
  assert.equal(pathFor('settings'), null);
});

test('sitemap lists home and published services/posts only, with lastmod', async () => {
  const xml = await sitemapXml(env);
  assert.match(xml, /<loc>https:\/\/example\.test\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/example\.test\/dich-vu\/combo-vinpearl<\/loc><lastmod>2026-11-20<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/example\.test\/bai-viet\/post-cam-nang-1<\/loc>/);
  assert.doesNotMatch(xml, /draft-only/);
  assert.doesNotMatch(xml, /hotel-abc|settings/);
});

test('service page carries its own title, canonical, H1, body and JSON-LD', async () => {
  const res = await seoRoute(req('/dich-vu/combo-vinpearl'), env, '/dich-vu/combo-vinpearl');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<title>Combo Vinpearl \| Serene Travel<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.test\/dich-vu\/combo-vinpearl">/);
  assert.match(html, /<h1 id="cms-title">Combo Vinpearl<\/h1>/);
  assert.match(html, /<strong>chính<\/strong>/);
  assert.doesNotMatch(html, /alert\(1\)/, 'script tags in body must be stripped');
  const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(ld, 'JSON-LD present');
  const data = JSON.parse(ld[1]);
  assert.equal(data['@type'], 'Service');
  assert.equal(data.url, 'https://example.test/dich-vu/combo-vinpearl');
  assert.equal(data.provider['@type'], 'TravelAgency');
});

test('summary attribute is escaped and description is short', async () => {
  const html = await (await contentPage(req('/dich-vu/combo-vinpearl'), env, '/dich-vu/combo-vinpearl', ['', 'dich-vu', 'combo-vinpearl'])).text();
  assert.doesNotMatch(html, /<meta name="description" content="[^"]*<b>/);
  const desc = /<meta name="description" content="([^"]*)">/.exec(html)[1];
  assert.ok(desc.length <= 160, 'description is capped');
});

test('unpublished or unknown content returns 404 with noindex', async () => {
  const res = await seoRoute(req('/dich-vu/khong-co'), env, '/dich-vu/khong-co');
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  const draft = await seoRoute(req('/dich-vu/draft-only'), env, '/dich-vu/draft-only');
  assert.equal(draft.status, 404);
});

test('post page uses Article schema and the post route', async () => {
  const res = await seoRoute(req('/bai-viet/post-cam-nang-1'), env, '/bai-viet/post-cam-nang-1');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /"@type":"Article"/);
  assert.match(html, /<title>Cẩm nang Nha Trang \| Serene Travel<\/title>/);
});

test('home page canonical and business data follow SITE_URL', async () => {
  const res = await homePage(req('/'), env);
  const html = await res.text();
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.test\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/example\.test\/assets\/serene-og-1200x630\.png">/);
  assert.match(html, /"@type":"TravelAgency"/);
});

test('non-content paths fall through to static assets', async () => {
  assert.equal(await seoRoute(req('/admin/'), env, '/admin/'), null);
  assert.equal(await seoRoute(req('/assets/x.jpg'), env, '/assets/x.jpg'), null);
});

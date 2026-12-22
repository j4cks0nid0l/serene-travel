import test from 'node:test';
import assert from 'node:assert/strict';
import {pbkdf2Sync} from 'node:crypto';
import worker from '../public/_worker.js/index.js';
import {tick} from '../public/_worker.js/posts.js';
import {runtime} from '../scripts/local-runtime.mjs';

const pass = 'Only-for-local-tests-Change-This-123!';
const hash = 'test-salt:' + pbkdf2Sync(pass, 'test-salt', 100000, 32, 'sha256').toString('hex');
const origin = 'https://serene-test.pages.dev';
const PAGE = '1153461997848099';
const vn = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const inHours = h => vn(Date.now() + h * 3600000);
const unixOf = s => Math.floor(Date.parse(s.replace(' ', 'T') + ':00+07:00') / 1000);

// Môi trường thử: bật chế độ Facebook trực tiếp; Facebook và Telegram là giả lập.
async function setup() {
 const env = await runtime({passwordHash: hash});
 Object.assign(env, {
  FB_DIRECT: 'on', FB_PAGE_ID: PAGE, FB_PAGE_TOKEN: 'TEST-PAGE-TOKEN',
  SITE_URL: origin, TELEGRAM_BOT_TOKEN: 'TEST-TG', TELEGRAM_CHAT_ID: '42',
 });
 const calls = [];
 const state = {feedFail: null, timeoutOnFeed: false, n: 0, checkPublished: false, scheduled: []};
 globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  const u = String(url);
  let body = null;
  if (init.body) {
   try { body = JSON.parse(init.body); } catch { body = Object.fromEntries(new URLSearchParams(init.body)); }
  }
  calls.push({url: u, method, body, auth: init.headers?.authorization || ''});
  if (u.includes('api.telegram.org')) return new Response('{"ok":true}', {status: 200});
  if (u.includes('/scheduled_posts')) return Response.json({data: state.scheduled});
  if (u.includes('?fields=id%2Cname')) return Response.json({id: PAGE, name: 'Serene Travel'});
  if (method === 'GET') return Response.json({is_published: state.checkPublished, permalink_url: 'https://www.facebook.com/x/posts/1'});
  if (method === 'DELETE') return Response.json({success: true});
  if (u.endsWith('/photos')) return Response.json({id: 'ph' + (++state.n)});
  if (u.endsWith('/feed')) {
   if (state.timeoutOnFeed) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
   if (state.feedFail) return Response.json({error: {message: state.feedFail, code: 100}}, {status: 400});
   return Response.json({id: PAGE + '_' + (++state.n)});
  }
  return Response.json({success: true});
 };
 return {env, calls, state};
}

async function session(env) {
 const r = await worker.fetch(new Request(origin + '/api/login', {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({email: 'serenetravelvn@gmail.com', password: pass})}), env);
 const cookie = r.headers.get('set-cookie').split(';')[0];
 const csrf = (await r.json()).csrf;
 return (path, method = 'GET', body) => worker.fetch(new Request(origin + '/api/' + path, {
  method, headers: {origin, cookie, ...(method === 'GET' ? {} : {'content-type': 'application/json', 'x-csrf-token': csrf})},
  body: method === 'GET' ? undefined : JSON.stringify(body),
 }), env);
}

async function newPost(call, data) {
 const r = await call('posts', 'POST', {data: {platform: 'FACEBOOK', body: 'Bài thử', ...data}});
 return (await r.json()).id;
}

const row = (env, id) => env.DB.prepare('SELECT * FROM posts WHERE id=?').bind(id).first();

test('Hẹn bài chữ trực tiếp trên Facebook, không đăng trùng', async () => {
 const {env, calls} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 const when = inHours(3);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: when}})).status, 200);
 const saved = await row(env, id);
 assert.equal(saved.status, 'ĐÃ DUYỆT');
 assert.equal(saved.fb_post_id, PAGE + '_1');
 const feed = calls.find(c => c.url.endsWith('/feed'));
 assert.equal(feed.body.published, 'false');
 assert.equal(feed.body.scheduled_publish_time, String(unixOf(when)));
 assert.equal(feed.auth, 'Bearer TEST-PAGE-TOKEN');
 const before = calls.length;
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: when}})).status, 409);
 assert.equal(calls.length, before);
});

test('Bài nhiều ảnh: tải ảnh chưa đăng rồi gắn vào bài hẹn giờ', async () => {
 const {env, calls} = await setup();
 const call = await session(env);
 const id = await newPost(call, {image: '/media/a.jpg\n/media/b.jpg'});
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(4)}})).status, 200);
 const photos = calls.filter(c => c.url.endsWith('/photos'));
 assert.equal(photos.length, 2);
 assert.equal(photos[0].body.url, origin + '/media/a.jpg');
 assert.equal(photos[0].body.published, 'false');
 const feed = calls.find(c => c.url.endsWith('/feed'));
 assert.equal(JSON.parse(feed.body['attached_media[0]']).media_fbid, 'ph1');
 assert.equal(JSON.parse(feed.body['attached_media[1]']).media_fbid, 'ph2');
 assert.equal(feed.body.unpublished_content_type, 'SCHEDULED');
});

test('Đổi giờ và bỏ hẹn đều đi qua Facebook', async () => {
 const {env, calls} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}});
 const later = inHours(6);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'reschedule', data: {scheduled_at: later}})).status, 200);
 const edit = calls.find(c => c.method === 'POST' && c.url.endsWith(PAGE + '_1'));
 assert.equal(edit.body.scheduled_publish_time, String(unixOf(later)));
 assert.equal((await row(env, id)).scheduled_at, later);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'unapprove', data: {}})).status, 200);
 assert.ok(calls.some(c => c.method === 'DELETE' && c.url.endsWith(PAGE + '_1')));
 const after = await row(env, id);
 assert.equal(after.status, 'NHÁP');
 assert.equal(after.fb_post_id, '');
});

test('Không hủy hay đổi giờ bài đã đăng trên Facebook', async () => {
 const {env, calls, state} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}});
 state.checkPublished = true; // Facebook đã đăng rồi
 const before = calls.length;
 assert.equal((await call('posts/' + id, 'PUT', {action: 'unapprove', data: {}})).status, 502);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'reschedule', data: {scheduled_at: inHours(6)}})).status, 409);
 assert.equal(calls.slice(before).filter(c => c.method === 'DELETE' || (c.method === 'POST' && c.url.endsWith(PAGE + '_1'))).length, 0);
 assert.equal((await row(env, id)).status, 'ĐÃ DUYỆT');
});

test('Lỗi từ Facebook: ghi LỖI, báo Telegram, cho bấm thử lại', async () => {
 const {env, calls, state} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 state.feedFail = 'Trang chưa đủ quyền';
 const r = await (await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}})).json();
 assert.equal(r.status, 'LỖI');
 const saved = await row(env, id);
 assert.equal(saved.status, 'LỖI');
 assert.equal(saved.error, 'Trang chưa đủ quyền');
 assert.equal(saved.fb_post_id, '');
 const tg = calls.find(c => c.url.includes('api.telegram.org'));
 assert.ok(tg, 'phải báo Telegram');
 assert.equal(tg.body.chat_id, '42');
 assert.match(tg.body.text, /LỖI HẸN GIỜ FACEBOOK/);
 assert.ok(!tg.url.includes('TEST-PAGE-TOKEN'));
 state.feedFail = null;
 assert.equal((await (await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}})).json()).status, 'ĐÃ DUYỆT');
});

test('Timeout rồi thử lại: dùng lại bài đã có trên Trang, không tạo trùng', async () => {
 const {env, calls, state} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 const when = inHours(3);
 state.timeoutOnFeed = true;
 const r = await (await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: when}})).json();
 assert.equal(r.status, 'LỖI');
 assert.match(r.error, /Chưa rõ/);
 assert.equal((await row(env, id)).fb_post_id, '');
 // Facebook thực ra đã nhận bài lần trước
 state.timeoutOnFeed = false;
 state.scheduled = [{id: PAGE + '_555', message: 'Bài thử', scheduled_publish_time: unixOf(when)}];
 const before = calls.length;
 assert.equal((await (await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: when}})).json()).status, 'ĐÃ DUYỆT');
 assert.equal(calls.slice(before).filter(c => c.url.endsWith('/feed')).length, 0);
 assert.equal((await row(env, id)).fb_post_id, PAGE + '_555');
});

test('Quy tắc giờ của Facebook: tối thiểu 10 phút, tối đa 30 ngày', async () => {
 const {env} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(0.1)}})).status, 400);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(31 * 24)}})).status, 400);
 assert.equal((await row(env, id)).status, 'NHÁP');
});

test('Chế độ Facebook trực tiếp: tick không gửi sang Make, chỉ đồng bộ', async () => {
 const {env, calls} = await setup();
 env.MAKE_WEBHOOK_URL = 'https://hook.example.test/x';
 const res = await tick(env, origin);
 assert.deepEqual(await res.json(), {ok: true, skipped: 'fb_direct'});
 assert.equal(calls.filter(c => c.url.includes('hook.example')).length, 0);
});

test('Đồng bộ qua tick: Facebook đã đăng thì ĐÃ ĐĂNG; quá 60 phút chưa đăng thì LỖI và báo Telegram', async () => {
 const {env, calls, state} = await setup();
 const call = await session(env);
 const a = await newPost(call, {});
 const b = await newPost(call, {body: 'Bài thứ hai'});
 await call('posts/' + a, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}});
 await call('posts/' + b, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}});
 const past = vn(Date.now() - 2 * 3600000);
 await env.DB.prepare('UPDATE posts SET scheduled_at=? WHERE id IN (?,?)').bind(past, a, b).run();
 // Bài a đã đăng; bài b chưa đăng và đã quá 2 giờ
 state.checkPublished = false;
 const origFetch = globalThis.fetch;
 globalThis.fetch = async (url, init) => {
  if (String(url).includes(PAGE + '_1?')) return Response.json({is_published: true, permalink_url: 'https://www.facebook.com/x/posts/a'});
  return origFetch(url, init);
 };
 await tick(env, origin);
 const ra = await row(env, a), rb = await row(env, b);
 assert.equal(ra.status, 'ĐÃ ĐĂNG');
 assert.equal(ra.post_url, 'https://www.facebook.com/x/posts/a');
 assert.equal(rb.status, 'LỖI');
 assert.match(rb.error, /Đã quá giờ/);
 assert.ok(calls.some(c => c.url.includes('api.telegram.org')));
});

test('Make không gửi lại bài đã có mã Facebook (khi tắt chế độ trực tiếp)', async () => {
 const {env, calls} = await setup();
 env.FB_DIRECT = 'off';
 env.MAKE_WEBHOOK_URL = 'https://hook.example.test/x';
 const t = new Date().toISOString();
 await env.DB.prepare("INSERT INTO posts(id,platform,kind,body,image,scheduled_at,status,fb_post_id,created,updated) VALUES('Pdirect000001','FACEBOOK','CHỮ THUẦN','Bài đã hẹn trực tiếp','',?,'ĐÃ DUYỆT',?,?,?)").bind(vn(Date.now() - 60000), PAGE + '_9', t, t).run();
 await tick(env, origin);
 assert.equal(calls.filter(c => c.url.includes('hook.example')).length, 0);
});

test('Kiểm tra kết nối Facebook từ trang duyệt', async () => {
 const {env} = await setup();
 const call = await session(env);
 const r = await (await call('posts?check=fb')).json();
 assert.equal(r.ok, true);
 assert.equal(r.page.name, 'Serene Travel');
});

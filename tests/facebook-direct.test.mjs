import test from 'node:test';
import assert from 'node:assert/strict';
import {pbkdf2Sync} from 'node:crypto';
import worker from '../public/_worker.js/index.js';
import {tick} from '../public/_worker.js/posts.js';
import {runtime} from '../scripts/local-runtime.mjs';

const pass = 'Only-for-local-tests-Change-This-123!';
const hash = 'test-salt:' + pbkdf2Sync(pass, 'test-salt', 100000, 32, 'sha256').toString('hex');
const origin = 'https://serene-test.pages.dev';
const vn = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const inHours = h => vn(Date.now() + h * 3600000);
const unixOf = s => Math.floor(Date.parse(s.replace(' ', 'T') + ':00+07:00') / 1000);

// Môi trường thử: bật chế độ Facebook trực tiếp, Facebook và Telegram đều là giả lập.
async function setup() {
 const env = await runtime({passwordHash: hash});
 Object.assign(env, {
  FB_DIRECT: 'on', FB_PAGE_ID: '1153461997848099', FB_PAGE_TOKEN: 'TEST-PAGE-TOKEN',
  SITE_URL: origin, TELEGRAM_BOT_TOKEN: 'TEST-TG', TELEGRAM_CHAT_ID: '42',
 });
 const calls = [];
 const state = {feedFail: null, timeoutOnFeed: false, n: 0, checkPublished: true};
 globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  let body = null;
  if (init.body) {
   try { body = JSON.parse(init.body); } catch { body = Object.fromEntries(new URLSearchParams(init.body)); }
  }
  calls.push({url: String(url), method, body, auth: init.headers?.authorization || ''});
  const u = String(url);
  if (u.includes('api.telegram.org')) return new Response('{"ok":true}', {status: 200});
  if (method === 'GET') return Response.json({is_published: state.checkPublished, permalink_url: 'https://www.facebook.com/x/posts/1'});
  if (method === 'DELETE') return Response.json({success: true});
  if (u.endsWith('/photos')) return Response.json({id: 'ph' + (++state.n)});
  if (u.endsWith('/feed')) {
   if (state.timeoutOnFeed) { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
   if (state.feedFail) return Response.json({error: {message: state.feedFail, code: 100}}, {status: 400});
   return Response.json({id: '1153461997848099_' + (++state.n)});
  }
  return Response.json({success: true});
 };
 return {env, calls, state};
}

async function session(env) {
 const r = await worker.fetch(new Request(origin + '/api/login', {method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify({email: 'serenetravelvn@gmail.com', password: pass})}), env);
 const cookie = r.headers.get('set-cookie').split(';')[0];
 const csrf = (await r.json()).csrf;
 const call = (path, method = 'GET', body) => worker.fetch(new Request(origin + '/api/' + path, {
  method, headers: {origin, cookie, ...(method === 'GET' ? {} : {'content-type': 'application/json', 'x-csrf-token': csrf})},
  body: method === 'GET' ? undefined : JSON.stringify(body),
 }), env);
 return call;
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
 const r = await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: when}});
 assert.equal(r.status, 200);
 const saved = await row(env, id);
 assert.equal(saved.status, 'ĐÃ DUYỆT');
 assert.equal(saved.fb_post_id, '1153461997848099_1');
 const feed = calls.find(c => c.url.endsWith('/feed'));
 assert.equal(feed.body.published, 'false');
 assert.equal(feed.body.scheduled_publish_time, String(unixOf(when)));
 assert.equal(feed.auth, 'Bearer TEST-PAGE-TOKEN');
 // Bấm duyệt lần hai không gửi thêm yêu cầu nào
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
 const edit = calls.find(c => c.method === 'POST' && c.url.endsWith('1153461997848099_1'));
 assert.equal(edit.body.scheduled_publish_time, String(unixOf(later)));
 assert.equal((await row(env, id)).scheduled_at, later);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'unapprove', data: {}})).status, 200);
 assert.ok(calls.some(c => c.method === 'DELETE' && c.url.endsWith('1153461997848099_1')));
 const after = await row(env, id);
 assert.equal(after.status, 'NHÁP');
 assert.equal(after.fb_post_id, '');
});

test('Lỗi từ Facebook: ghi LỖI, báo Telegram, cho bấm thử lại', async () => {
 const {env, calls, state} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 state.feedFail = 'Trang chưa đủ quyền';
 const r = await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}});
 assert.equal((await r.json()).status, 'LỖI');
 const saved = await row(env, id);
 assert.equal(saved.status, 'LỖI');
 assert.equal(saved.error, 'Trang chưa đủ quyền');
 assert.equal(saved.fb_post_id, '');
 const tg = calls.find(c => c.url.includes('api.telegram.org'));
 assert.ok(tg, 'phải báo Telegram');
 assert.equal(tg.body.chat_id, '42');
 assert.match(tg.body.text, /LỖI HẸN GIỜ FACEBOOK/);
 assert.ok(!tg.url.includes('TEST-PAGE-TOKEN'));
 // Thử lại thành công
 state.feedFail = null;
 assert.equal((await (await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}})).json()).status, 'ĐÃ DUYỆT');
 assert.equal((await row(env, id)).status, 'ĐÃ DUYỆT');
});

test('Timeout: không đoán trước, báo chưa rõ và không lưu mã bài', async () => {
 const {env, state} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 state.timeoutOnFeed = true;
 const r = await (await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}})).json();
 assert.equal(r.status, 'LỖI');
 assert.match(r.error, /Chưa rõ/);
 const saved = await row(env, id);
 assert.equal(saved.fb_post_id, '');
});

test('Quy tắc giờ của Facebook: tối thiểu 10 phút, tối đa 30 ngày', async () => {
 const {env} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(0.1)}})).status, 400);
 assert.equal((await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(31 * 24)}})).status, 400);
 assert.equal((await row(env, id)).status, 'NHÁP');
});

test('Chế độ Facebook trực tiếp: Make (tick) không gửi bài nữa', async () => {
 const {env, calls} = await setup();
 env.MAKE_WEBHOOK_URL = 'https://hook.example.test/x';
 const res = await tick(env, origin);
 assert.deepEqual(await res.json(), {ok: true, skipped: 'fb_direct'});
 assert.equal(calls.filter(c => c.url.includes('hook.example')).length, 0);
});

test('Xem danh sách: bài đã tới giờ và Facebook báo đã đăng thì chuyển sang ĐÃ ĐĂNG', async () => {
 const {env, state} = await setup();
 const call = await session(env);
 const id = await newPost(call, {});
 await call('posts/' + id, 'PUT', {action: 'approve', data: {scheduled_at: inHours(3)}});
 // Giả lập đã tới giờ
 await env.DB.prepare("UPDATE posts SET scheduled_at=? WHERE id=?").bind(vn(Date.now() - 60000), id).run();
 state.checkPublished = true;
 const list = await (await call('posts')).json();
 const p = list.posts.find(x => x.id === id);
 assert.equal(p.status, 'ĐÃ ĐĂNG');
 assert.equal(p.post_url, 'https://www.facebook.com/x/posts/1');
});

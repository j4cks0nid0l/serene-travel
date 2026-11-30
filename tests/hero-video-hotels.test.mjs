// Kiểm tra tải video cho phần đầu trang, và trang quản lý khách sạn trong trang quản trị.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {uploadImage} from '../public/_worker.js/media.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function fakeEnv() {
  const stored = [];
  return {stored, MEDIA: {put: async (key, bytes, opts) => stored.push({key, size: bytes.byteLength, type: opts.httpMetadata.contentType})}};
}

function mp4(size) {
  const b = new Uint8Array(size);
  b.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70], 0); // size + 'ftyp'
  return b;
}

function webm(size) {
  const b = new Uint8Array(size);
  b.set([0x1a, 0x45, 0xdf, 0xa3], 0);
  return b;
}

const upload = (env, type, bytes, maxMb = 5) => uploadImage(new Request('https://x.test/api/upload', {method: 'POST', headers: {'content-type': type}, body: bytes}), env, maxMb);

test('hero video: MP4 with ftyp box is accepted and stored with its type', async () => {
  const env = fakeEnv();
  const res = await upload(env, 'video/mp4', mp4(1024));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.url, /^\/media\/[0-9a-f-]+\.mp4$/);
  assert.equal(env.stored[0].type, 'video/mp4');
});

test('hero video: WebM is accepted when it starts with the EBML header', async () => {
  const env = fakeEnv();
  const res = await upload(env, 'video/webm', webm(1024));
  assert.equal(res.status, 200);
  assert.match((await res.json()).url, /\.webm$/);
});

test('hero video: a file that only claims to be MP4 is rejected', async () => {
  const res = await upload(fakeEnv(), 'video/mp4', new Uint8Array(1024));
  assert.equal(res.status, 400);
});

test('hero video: up to 20 MB is allowed, above that is refused', async () => {
  const ok = await upload(fakeEnv(), 'video/mp4', mp4(19 * 1024 * 1024));
  assert.equal(ok.status, 200);
  const big = await upload(fakeEnv(), 'video/mp4', mp4(21 * 1024 * 1024));
  assert.equal(big.status, 413);
});

test('images keep their own 5 MB limit', async () => {
  const png = new Uint8Array(6 * 1024 * 1024);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const res = await upload(fakeEnv(), 'image/png', png, 5);
  assert.equal(res.status, 413);
});

test('admin: hotel management view has the ids its script uses', () => {
  const html = read('public/admin/index.html');
  for (const id of ['hotels', 'hotel-add', 'hotel-search', 'hotel-table', 'hotel-rows', 'hotel-count', 'hotel-empty']) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
});

test('admin: sidebar shows one hotel link and the picker takes video for the hero', () => {
  const js = read('public/admin/admin.js');
  assert.match(js, /title: 'Quản lý khách sạn'/);
  assert.match(js, /function renderHotels\(\)/);
  assert.match(js, /allowVideo = key === 'heroImage'/);
  assert.match(js, /video\/mp4,video\/webm/);
});

test('site: hero switches to a muted, looping, inline video when the setting is a video file', () => {
  const js = read('public/site.js');
  assert.match(js, /function heroMedia\(src\)/);
  assert.match(js, /heroMedia\(settings\.heroImage\)/);
  assert.match(js, /setAttribute\('muted',''\)/);
  assert.match(js, /setAttribute\('playsinline',''\)/);
  assert.match(js, /v\.loop=true/);
});

test('media route answers byte ranges so iPhone Safari can play the video', () => {
  const src = read('public/_worker.js/index.js');
  assert.match(src, /accept-ranges/);
  assert.match(src, /status:206/);
});

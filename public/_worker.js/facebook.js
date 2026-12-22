// Hẹn giờ đăng bài lên Trang Facebook bằng Graph API, không qua Make.
// Chỉ dùng khi biến FB_DIRECT = 'on'. Token nằm trong secret FB_PAGE_TOKEN, không ghi vào code và không ghi vào log.
const GRAPH = 'https://graph.facebook.com/v27.0/';
const TIMEOUT_MS = 15000;

export class FbError extends Error {
 constructor(msg, {unsure = false, code = 0} = {}) {
  super(msg);
  this.unsure = unsure; // true nếu chưa rõ Facebook đã nhận yêu cầu hay chưa (timeout)
  this.code = code;
 }
}

export const fbEnabled = env => env.FB_DIRECT === 'on';

async function graph(env, method, path, params) {
 if (!env.FB_PAGE_TOKEN || !env.FB_PAGE_ID) throw new FbError('Chưa cài Trang hoặc token Facebook trong Cloudflare.');
 let url = GRAPH + path;
 const headers = {authorization: 'Bearer ' + env.FB_PAGE_TOKEN};
 const init = {method, headers, signal: AbortSignal.timeout(TIMEOUT_MS)};
 if (method === 'GET') {
  const q = new URLSearchParams(params || {});
  url += '?' + q.toString();
 } else {
  const b = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== '') b.set(k, String(v));
  init.body = b;
 }
 let res;
 try {
  res = await fetch(url, init);
 } catch (e) {
  if (e?.name === 'TimeoutError') throw new FbError('Facebook không phản hồi kịp. Chưa rõ bài đã lên hay chưa, hãy kiểm tra Trang Facebook trước khi thử lại.', {unsure: true});
  throw new FbError('Không kết nối được tới Facebook.');
 }
 const data = await res.json().catch(() => ({}));
 if (!res.ok) throw new FbError(data?.error?.message || ('Facebook trả lỗi mã ' + res.status), {code: data?.error?.code || res.status});
 return data;
}

// Bài chữ hoặc bài có ảnh: ảnh được tải trước ở chế độ chưa đăng, rồi gắn vào bài hẹn giờ.
export async function fbCreateScheduled(env, {message, photoUrls, unixSec}) {
 const page = env.FB_PAGE_ID;
 if (!photoUrls.length) {
  const d = await graph(env, 'POST', page + '/feed', {message, published: 'false', scheduled_publish_time: unixSec});
  return d.id;
 }
 const media = [];
 for (const url of photoUrls) {
  const p = await graph(env, 'POST', page + '/photos', {url, published: 'false', temporary: 'true'});
  media.push(p.id);
 }
 const params = {message, published: 'false', scheduled_publish_time: unixSec, unpublished_content_type: 'SCHEDULED'};
 media.forEach((id, i) => { params['attached_media[' + i + ']'] = JSON.stringify({media_fbid: id}); });
 const d = await graph(env, 'POST', page + '/feed', params);
 return d.id;
}

export async function fbReschedule(env, fbId, unixSec) {
 await graph(env, 'POST', fbId, {scheduled_publish_time: unixSec});
}

export async function fbCancel(env, fbId) {
 await graph(env, 'DELETE', fbId);
}

export async function fbCheck(env, fbId) {
 return graph(env, 'GET', fbId, {fields: 'is_published,permalink_url'});
}

// Chỉ hủy khi Facebook xác nhận bài CHƯA đăng. Nếu không đọc được trạng thái thì từ chối, không đoán.
export async function fbCancelSafe(env, fbId) {
 const info = await fbCheck(env, fbId);
 if (info.is_published !== false) throw new FbError('Bài đã được đăng lên Facebook hoặc chưa xác định được trạng thái, nên không hủy được.');
 await fbCancel(env, fbId);
}

// Tìm bài hẹn giờ đã có trên Trang (cùng nội dung và cùng giờ), để không tạo bài trùng sau lỗi mạng.
export async function fbFindScheduled(env, message, unixSec) {
 const d = await graph(env, 'GET', env.FB_PAGE_ID + '/scheduled_posts', {fields: 'id,message,scheduled_publish_time', limit: 100});
 const want = String(message).trim();
 const hit = (d.data || []).find(p => String(p.message || '').trim() === want && Number(p.scheduled_publish_time) === unixSec);
 return hit ? hit.id : '';
}

// Kiểm tra kết nối: Trang nào, token có đọc được không.
export async function fbConnection(env) {
 const page = await graph(env, 'GET', env.FB_PAGE_ID, {fields: 'id,name'});
 return {ok: true, page: {id: page.id, name: page.name}};
}

// Báo lỗi qua Telegram. Không ném lỗi ra ngoài để không làm hỏng việc lưu bài.
export async function notifyTelegram(env, text) {
 if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
 try {
  await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
   method: 'POST',
   headers: {'content-type': 'application/json'},
   body: JSON.stringify({chat_id: env.TELEGRAM_CHAT_ID, text}),
   signal: AbortSignal.timeout(8000),
  });
 } catch {}
}

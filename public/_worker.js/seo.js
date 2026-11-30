// Module seo: robots.txt, sitemap.xml và URL thật cho từng dịch vụ/bài viết.
// Trang dịch vụ và bài viết được trả về kèm tiêu đề, mô tả, canonical, nội dung và JSON-LD ngay trong HTML,
// nên công cụ tìm kiếm và AI không cần chạy JavaScript mới thấy nội dung.
import {sanitize} from './content.js';

export const DEFAULT_SITE='https://serene-travel.pages.dev';
const PHONE='+84327818196';
const SLUG_PATH=/^\/(dich-vu|bai-viet)\/([a-z0-9-]+)\/?$/;

export function siteBase(env){return String(env.SITE_URL||DEFAULT_SITE).replace(/\/+$/,'')}

export function esc(s){return String(s??'').replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')}

export function robotsTxt(env){return `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${siteBase(env)}/sitemap.xml\n`}

// Chỉ đưa vào sitemap các mục dịch vụ và bài viết đã đăng; bỏ khách sạn (hotel-) và cài đặt (settings).
export function pathFor(id){
 if(/^service-[a-z0-9-]+$/.test(id))return '/dich-vu/'+id.slice(8);
 if(/^post-[a-z0-9-]+$/.test(id))return '/bai-viet/'+id;
 return null;
}

export async function sitemapXml(env){
 const base=siteBase(env);
 const {results}=await env.DB.prepare('SELECT id,updated FROM content WHERE published IS NOT NULL ORDER BY id').all();
 const urls=[`  <url><loc>${esc(base+'/')}</loc></url>`];
 for(const r of results){
  const path=pathFor(r.id);if(!path)continue;
  const lastmod=String(r.updated||'').slice(0,10);
  urls.push(`  <url><loc>${esc(base+path)}</loc>${/^\d{4}-\d{2}-\d{2}$/.test(lastmod)?`<lastmod>${lastmod}</lastmod>`:''}</url>`);
 }
 return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

function clip(s,n){const t=String(s||'').replace(/\s+/g,' ').trim();return t.length>n?t.slice(0,n-1).trimEnd()+'…':t}

function absolute(base,src){return src?base+src:''}

// Thay nội dung của trang giao diện chung (index.html) bằng nội dung của mục đã đăng.
export function renderShell(shell,{base,url,title,desc,cover,heading,bodyHtml,ld}){
 const json=JSON.stringify(ld).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026');
 const image=absolute(base,cover);
 let html=shell
  .replace(/<title>[^<]*<\/title>/,`<title>${esc(title)}</title>`)
  .replace(/<meta name="description" content="[^"]*">/,`<meta name="description" content="${esc(desc)}">`)
  .replace(/<link rel="canonical" href="[^"]*">/,`<link rel="canonical" href="${esc(url)}">`)
  .replace(/<meta property="og:title" content="[^"]*">/,`<meta property="og:title" content="${esc(title)}">`)
  .replace(/<meta property="og:description" content="[^"]*">/,`<meta property="og:description" content="${esc(desc)}">`)
  .replace(/<meta property="og:url" content="[^"]*">/,`<meta property="og:url" content="${esc(url)}">`)
  .replace(/<h1 id="cms-title">[\s\S]*?<\/h1>/,`<h1 id="cms-title">${esc(heading)}</h1>`)
  .replace(/<p id="cms-summary" class="lead">[\s\S]*?<\/p>/,`<p id="cms-summary" class="lead">${esc(desc)}</p>`)
  .replace(/<div id="cms-body" class="article-body">[\s\S]*?<\/div>/,()=>`<div id="cms-body" class="article-body">${bodyHtml}</div>`)
  .replace('</head>',()=>`<script type="application/ld+json">${json}</script>\n</head>`);
 if(image)html=html.replace(/<meta property="og:image" content="[^"]*">/,`<meta property="og:image" content="${esc(image)}">`);
 return html;
}

export async function contentPage(req,env,path,m){
 const kind=m[1]==='dich-vu'?'service':'post';
 const id=kind==='service'?'service-'+m[2]:m[2];
 if(kind==='post'&&!id.startsWith('post-'))return null;
 const base=siteBase(env);
 const row=await env.DB.prepare('SELECT published,updated FROM content WHERE id=?').bind(id).first();
 let p=null;try{p=row?.published?JSON.parse(row.published):null}catch{p=null}
 const shellRes=await env.ASSETS.fetch(new Request(new URL('/',req.url)));
 const shell=await shellRes.text();
 const headers=new Headers(shellRes.headers);headers.set('content-type','text/html; charset=utf-8');
 if(!p||!p.title){
  headers.set('X-Robots-Tag','noindex');
  return new Response(shell,{status:404,headers});
 }
 const url=base+path;
 const title=`${p.title} | Serene Travel`;
 const desc=clip(p.summary,160)||`Serene Travel: ${p.title}.`;
 const ld=kind==='service'?{
  '@context':'https://schema.org','@type':'Service',name:p.title,description:desc,url,
  ...(p.cover?{image:absolute(base,p.cover)}:{}),
  provider:{'@type':'TravelAgency',name:'Serene Travel',url:base+'/',telephone:PHONE}
 }:{
  '@context':'https://schema.org','@type':'Article',headline:p.title,description:desc,url,
  ...(row?.updated?{dateModified:String(row.updated).slice(0,10)}:{}),
  ...(p.author?{author:{'@type':'Person',name:p.author}}:{}),
  ...(p.cover?{image:absolute(base,p.cover)}:{}),
  publisher:{'@type':'Organization',name:'Serene Travel',url:base+'/'}
 };
 const html=renderShell(shell,{base,url,title,desc,cover:p.cover,heading:p.title,bodyHtml:sanitize(p.body),ld});
 return new Response(html,{status:200,headers});
}

// Trang chủ: canonical, og:url, og:image và dữ liệu doanh nghiệp theo domain đang cấu hình (SITE_URL).
export async function homePage(req,env){
 const base=siteBase(env);
 const shellRes=await env.ASSETS.fetch(new Request(new URL('/',req.url)));
 let html=await shellRes.text();
 const ld={'@context':'https://schema.org','@type':'TravelAgency',name:'Serene Travel',url:base+'/',telephone:PHONE,description:'Tư vấn combo Vinpearl, khách sạn, resort, tour trong ngày và vé tại Nha Trang.',logo:base+'/icons/icon-512.png',areaServed:{'@type':'City',name:'Nha Trang'}};
 const json=JSON.stringify(ld).replace(/</g,'\\u003c').replace(/>/g,'\\u003e').replace(/&/g,'\\u0026');
 html=html
  .replace(/<link rel="canonical" href="[^"]*">/,`<link rel="canonical" href="${esc(base+'/')}">`)
  .replace(/<meta property="og:url" content="[^"]*">/,`<meta property="og:url" content="${esc(base+'/')}">`)
  .replace(/<meta property="og:image" content="[^"]*">/,`<meta property="og:image" content="${esc(base+'/assets/serene-og-1200x630.png')}">`)
  .replace('</head>',()=>`<script type="application/ld+json">${json}</script>\n</head>`);
 const headers=new Headers(shellRes.headers);headers.set('content-type','text/html; charset=utf-8');
 return new Response(html,{status:200,headers});
}

// Trả về Response cho robots.txt, sitemap.xml, trang chủ và các URL dịch vụ/bài viết; trả null để đi tiếp tới tài nguyên tĩnh.
export async function seoRoute(req,env,path){
 if(req.method!=='GET'||!env.DB&&path!=='/robots.txt'&&path!=='/')return null;
 if(path==='/')return homePage(req,env);
 if(path==='/robots.txt')return new Response(robotsTxt(env),{headers:{'content-type':'text/plain; charset=utf-8','cache-control':'public, max-age=3600'}});
 if(path==='/sitemap.xml'){
  return new Response(await sitemapXml(env),{headers:{'content-type':'application/xml; charset=utf-8','cache-control':'public, max-age=600'}});
 }
 const m=SLUG_PATH.exec(path);
 if(!m)return null;
 return contentPage(req,env,path.replace(/\/$/,''),m);
}

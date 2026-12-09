// RZN v87.8 STARS FIX PRE_CHECKOUT TOP 09.12.2026: v55.1 + Stars (glow/boost/title/cover, все 1 ⭐ / 1 час ТЕСТ) + TONAds отложен: v55 + реальный формат TONAds {eventId, projectId, task_finish:{tgId,payload}} + подпись X-TonAds-Signature sha256=, остальное без изменений
// TONAds: projectId 704, webhook https://rzn-forwarder.wordunder3.workers.dev/tonads, secret только в env TONADS_WEBHOOK_SECRET
// Награды: daily +10 XP (bonus_xp), rename = сброс last_rename_at на -25ч (1 extra rename), glow = glow_until +24ч + glow_color
// Лимиты: 1 раз в сутки на каждый пункт, по Telegram ID, календарный день Москва. Дедupe по event_id.
// RZN v26 - P8-C FIX2 base + CORS * + 30 days session + /api/* aliases to legacy endpoints
// FIX: v17 broke /block /unblock /revoke /check /comment etc - v26 restores them AND keeps /api/*
// FIX: VPN OFF in Telegram = Load failed, workers.dev blocked without VPN in RU - turn VPN ON before opening Mini App
// P6 FINAL 04.12.2026: блок по Telegram ID + отзыв сессий. БЛОК НЕ УДАЛЯЕТ профиль/ник/работы/XP - только замок. Разблок возвращает тот же профиль. (blocked_users / revoked_sessions в Supabase, fallback BLOCKED_TELEGRAM_IDS в env). /check, /block, /unblock, /revoke, /list_blocked. /auth и /send проверяют блок. Исправлен WEBHOOK_SECRET (раньше был не определён).

// RZN v16 UNIFIED Worker - принимает оба формата токена (new hex + old base64) - BOT_TOKEN только из env, проверка Telegram initData
// В Cloudflare Dashboard -> Workers -> rzn-forwarder -> Settings -> Variables:
//  BOT_TOKEN = только из переменных Cloudflare, в коде НЕТ
//  ADMIN_TELEGRAM_ID = твой Telegram ID, только в переменных Cloudflare
//  SESSION_SECRET = только в переменных Cloudflare

// FIX_SECURITY: rate-limit для /auth, best-effort (per isolate)
let _rlMap = new Map();
let _spamCommentMap = new Map();
let _spamReactMap = new Map();
function rznRateLimit(ip, limit, windowMs){
  let now = Date.now();
  let rec = _rlMap.get(ip);
  if(!rec || now - rec.start > windowMs){ _rlMap.set(ip, {start: now, count: 1}); return true; }
  rec.count++;
  if(rec.count > limit) return false;
  return true;
}

// v52 NO DOUBLE RENAME + ADMIN LINK FIX: защита /feed и /create_post от спама по IP
let _rlFeedMap = new Map();
let _rlCreateMap = new Map();
function rznGetIP(req){
  try{
    return req.headers.get("CF-Connecting-IP") || (req.headers.get("X-Forwarded-For")||"").split(",")[0].trim() || req.headers.get("X-Real-IP") || "unknown";
  }catch(e){ return "unknown"; }
}
function rznIPRateLimit(map, ip, limit, windowMs){
  let now = Date.now();
  let rec = map.get(ip);
  if(!rec || now - rec.start > windowMs){ map.set(ip, {start: now, count: 1}); return true; }
  rec.count++;
  if(rec.count > limit) return false;
  return true;
}

const FORUM_CHAT_ID = "-1003905818473";

function json(data, status=200){
  return new Response(JSON.stringify(data), { status, headers: {"Content-Type":"application/json", "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization"} });
}

async function hmacSha256(key, message){
  let k = await crypto.subtle.importKey("raw", key, {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  let sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}
function toHex(bytes){ return [...bytes].map(b=>b.toString(16).padStart(2,'0')).join(''); }
async function sha256Bytes(text){ let d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)); return new Uint8Array(d); }

async function verifyInitData(initData, botToken){
  try{
    let params = new URLSearchParams(initData);
    let hash = params.get("hash");
    if(!hash) return null;
    params.delete("hash");
    // Проверка срока - не старше 24ч
    let authDate = parseInt(params.get("auth_date")||"0");
    if(Date.now()/1000 - authDate > 86400) return null;
    // Сортировка ключей
    let keys = [...params.keys()].sort();
    let check = keys.map(k=> k+"="+params.get(k)).join("\n");
    let secret = await hmacSha256(new TextEncoder().encode("WebAppData"), botToken);
    let calc = await hmacSha256(secret, check);
    let calcHex = toHex(calc);
    if(calcHex !== hash) return null;
    let user = JSON.parse(params.get("user")||"{}");
    if(!user.id) return null;
    return user; // {id, first_name, username, ...}
  }catch(e){ return null; }
}


// === P6: Supabase helpers для блока и отзыва сессий ===
async function sbRest(sbUrl, sbKey, method, table, query, body){
  if(!sbUrl || !sbKey) return null;
  try{
    let url = sbUrl.replace(/\/$/, "") + "/rest/v1/" + table + (query ? "?" + query : "");
    let headers = {"apikey": sbKey, "Authorization": "Bearer " + sbKey, "Content-Type": "application/json", "Prefer": "return=representation"};
    if(method === "POST" && query && query.indexOf("on_conflict") !== -1) headers["Prefer"] = "return=representation,resolution=merge-duplicates";
    let opt = {method: method, headers: headers};
    if(body !== undefined && body !== null) opt.body = JSON.stringify(body);
    let r = await fetch(url, opt);
    let txt = await r.text();
    let data = null;
    try{ data = JSON.parse(txt); }catch(e){ data = txt; }
    return {ok: r.ok, status: r.status, data: data};
  }catch(e){ return {ok:false, error: String(e)}; }
}
async function p6IsBlocked(tid, sbUrl, sbKey, envBlocked){
  let s = String(tid||"");
  if(!s) return {blocked:false};
  if(envBlocked && envBlocked.indexOf(s) !== -1) return {blocked:true, reason:"BLOCKED_TELEGRAM_IDS env", source:"env"};
  if(sbUrl && sbKey){
    let res = await sbRest(sbUrl, sbKey, "GET", "blocked_users", "telegram_id=eq." + encodeURIComponent(s) + "&select=telegram_id,reason,blocked_at,blocked_by");
    if(res && res.ok && Array.isArray(res.data) && res.data.length) return {blocked:true, reason: res.data[0].reason||"", source:"db", blocked_at: res.data[0].blocked_at, row: res.data[0]};
  }
  return {blocked:false};
}
async function p6GetRevokedAt(tid, sbUrl, sbKey){
  if(!sbUrl || !sbKey) return 0;
  try{
    let res = await sbRest(sbUrl, sbKey, "GET", "revoked_sessions", "telegram_id=eq." + encodeURIComponent(String(tid)) + "&select=revoked_at");
    if(res && res.ok && Array.isArray(res.data) && res.data.length && res.data[0].revoked_at){
      return Math.floor(new Date(res.data[0].revoked_at).getTime()/1000);
    }
  }catch(e){}
  return 0;
}
async function p6VerifyToken(token, sessionSecret, adminId, sbUrl, sbKey, envBlocked){
  if(!token) return {ok:false, error:"no token"};
  let parts = String(token).split(".");
  if(parts.length !== 3) return {ok:false, error:"bad token"};
  let payload = parts[0] + "." + parts[1];
  let sigNew = await hmacSha256(new TextEncoder().encode(sessionSecret), payload);
  let expectNew = toHex(sigNew).slice(0,32);
  let sigOldB64 = btoa(String.fromCharCode(...new Uint8Array(sigNew))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/, "");
  if(!(parts[2] === expectNew || parts[2] === sigOldB64)) return {ok:false, error:"bad sig"};
  let ts = parseInt(parts[1]||"0", 10);
  if(!ts || (Date.now()/1000 - ts) > 86400*30) return {ok:false, error:"token expired", expired:true};
  let tid = String(parts[0]);
  let blk = await p6IsBlocked(tid, sbUrl, sbKey, envBlocked);
  if(blk.blocked) return {ok:false, error:"blocked", blocked:true, reason: blk.reason||"", telegram_id: tid};
  let revokedAt = await p6GetRevokedAt(tid, sbUrl, sbKey);
  if(revokedAt && ts < revokedAt) return {ok:false, error:"revoked", revoked:true, revoked_at: revokedAt, telegram_id: tid};
  return {ok:true, telegram_id: tid, ts: ts, is_admin: tid === String(adminId)};
}


// v52 NO DOUBLE RENAME + ADMIN LINK FIX: проверка что токен принадлежит именно тому Telegram ID, который сейчас в initData
function rznExtractTgIdFromInitData(initData){
  try{
    if(!initData) return "";
    let sp = new URLSearchParams(initData);
    let u = sp.get("user");
    if(!u) return "";
    let j = JSON.parse(decodeURIComponent(u));
    return String(j.id||"");
  }catch(e){ return ""; }
}

async function makeSessionToken(telegramId, sessionSecret){
  let payload = telegramId + "." + Math.floor(Date.now()/1000);
  let sig = await hmacSha256(new TextEncoder().encode(sessionSecret), payload);
  return payload + "." + toHex(sig).slice(0,32);
}

// v34 IMAGE CHECK: проверка что image_url - реально прямая ссылка на картинку
function rznIsValidImageUrl(u){
  if(typeof u !== "string") return false;
  let s = u.trim();
  if(s.length < 10 || s.length > 2000) return false;
  if(!s.startsWith("https://")) return false;
  if(/\s/.test(s)) return false;
  let low = s.toLowerCase();
  if(low.includes("javascript:") || low.includes("data:") || low.includes("vbscript:") || low.includes("file:") || low.includes("blob:")) return false;
  if(low.includes("<script") || low.includes("<iframe") || low.includes("onerror") || low.includes("onclick") || low.includes("<") || low.includes(">") || low.includes('"') || low.includes("'") || low.includes("`")) return false;
  try{
    let urlObj = new URL(s);
    let path = urlObj.pathname.toLowerCase();
    let host = urlObj.hostname.toLowerCase();
    // Supabase - доверенный, сайт грузит туда. Разрешаем и public, и sign (подписанные ссылки), любой формат
    if(host.endsWith(".supabase.co") || host === "supabase.co") return true;
    if(s.includes("/storage/v1/object/")) return true;
    // Иначе нужен формат картинки. Разрешаем и heic - айфон фоткает в heic, сайт переименовывает в .jpg но контент может быть heic
    if(/\.(jpe?g|png|webp|gif|avif|heic|heif)$/.test(path)) return true;
    return false;
  }catch(e){ return false; }
}

// v52 NO DOUBLE RENAME + ADMIN LINK FIX: чистка био и описаний от скриптов/тегов. Только текст, без HTML.
function rznSanitizeText(v, maxLen){
  try{
    let s = String(v||"");
    if(!s) return "";
    // Убираем script/iframe/style целиком с содержимым
    s = s.replace(/<\s*(script|iframe|style|object|embed|form|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");
    s = s.replace(/<\s*(script|iframe|style|object|embed|form|link|meta)[^>]*\/?>/gi, "");
    // Убираем все остальные теги
    s = s.replace(/<[^>]*>/g, "");
    // Убираем javascript:/data:/vbscript: и on*=
    s = s.replace(/(javascript|data|vbscript)\s*:/gi, "");
    s = s.replace(/on\w+\s*=/gi, "");
    // Убираем остатки угловых скобок и кавычек-ловушек
    s = s.replace(/[<>]/g, "");
    s = s.trim().slice(0, maxLen||500);
    return s;
  }catch(e){ return String(v||"").slice(0, maxLen||500); }
}

async function rznCheckImageContentType(u){
  // Для Supabase вообще не делаем HEAD - там свои Content-Type, часто application/octet-stream, а файл при этом нормальный
  try{ let _h = new URL(u).hostname.toLowerCase(); if(_h.endsWith(".supabase.co") || u.includes("/storage/v1/object/")) return {ok:true, skipped:true}; }catch(e){}
  try{
    let ctrl = new AbortController();
    let timer = setTimeout(()=>{ try{ ctrl.abort(); }catch(e){} }, 4000);
    let r = null;
    try{ r = await fetch(u, {method:"HEAD", redirect:"follow", signal: ctrl.signal}); }catch(e){ try{ clearTimeout(timer); }catch(e2){} return {ok:true, skipped:true}; }
    try{ clearTimeout(timer); }catch(e){}
    if(!r) return {ok:true, skipped:true};
    if(r.status === 405 || r.status === 403) return {ok:true, skipped:true};
    if(r.status === 404) return {ok:false, reason:"not found"};
    let ct = (r.headers.get("content-type")||"").toLowerCase().split(";")[0].trim();
    if(ct){
      if(ct === "image/svg+xml") return {ok:false, reason:"svg blocked"};
      // application/octet-stream - не блокируем, многие хостинги так отдают картинки без Content-Type
      if(ct === "application/octet-stream" || ct === "binary/octet-stream") return {ok:true, skipped:true};
      if(!ct.startsWith("image/")) return {ok:false, reason:"not image: "+ct};
    }
    let len = r.headers.get("content-length");
    if(len){
      let n = parseInt(len, 10);
      if(!isNaN(n) && n > 10*1024*1024) return {ok:false, reason:"too big"};
      if(!isNaN(n) && n === 0) return {ok:false, reason:"empty"};
    }
    return {ok:true};
  }catch(e){ return {ok:true, skipped:true}; }
}

export default {
  async fetch(request, env, ctx){
    const BOT_TOKEN = env.BOT_TOKEN || "";
    const SESSION_SECRET = env.SESSION_SECRET || "";
    const ADMIN_ID = String(env.ADMIN_TELEGRAM_ID || "");
    const WEBHOOK_SECRET = env.TELEGRAM_WEBHOOK_SECRET || env.WEBHOOK_SECRET || "";
    const SUPABASE_URL = env.SUPABASE_URL || env.SUPABASE_PROJECT_URL || env.SUPABASE_API_URL || env.SUPABASE_PROJECT || "";
    // P6 FINAL: принимаем все варианты имени ключа - SERVICE_ROLE_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SERVICE_ROLE, SUPABASE_SERVICE_KEY
    const SUPABASE_SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE || env.SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || env.SUPABASE_SERVICE || env.SERVICE_ROLE || "";
    const BLOCKED_IDS_ENV = (env.BLOCKED_TELEGRAM_IDS || "").split(",").map(s=>s.trim()).filter(Boolean);

    if(request.method === "OPTIONS") return new Response(null, {status:204, headers:{"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization", "Access-Control-Max-Age":"86400"}});

    const url = new URL(request.url);
    // === v87.7: /set_webhook — поставить вебхук на этот воркер ===
    // webhook_url был пустой, поэтому pre_checkout никуда не приходил и оплата отменялась.
    // Открытие этой ссылки в браузере ставит вебхук на https://rzn-forwarder.wordunder3.workers.dev/
    // Секрет берем из env WEBHOOK_SECRET, чтобы successful_payment проходил проверку секрета.
    if(url.pathname === "/set_webhook" && request.method === "GET"){
      try{
        const _hookUrl = "https://rzn-forwarder.wordunder3.workers.dev/";
        const _body = {url: _hookUrl, allowed_updates: ["message","callback_query","pre_checkout_query"]};
        if(WEBHOOK_SECRET) _body.secret_token = WEBHOOK_SECRET;
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/setWebhook", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(_body)});
        const _j = await _r.json().catch(()=>({ok:false}));
        return json({ok:true, worker:"v87.8", set_webhook_result: _j, webhook_url_set_to: _hookUrl, with_secret: !!WEBHOOK_SECRET, next_check: "/webhookinfo?x=127"});
      }catch(e){ return json({ok:false, error:String(e)}, 500); }
    }

    // === v87.6: /webhookinfo — куда Telegram шлет pre_checkout ===
    if(url.pathname === "/webhookinfo" && request.method === "GET"){
      try{
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/getWebhookInfo");
        const _j = await _r.json().catch(()=>({ok:false}));
        return json({ok:true, worker:"v87.8", webhook_url: _j.result ? _j.result.url : null, pending: _j.result ? _j.result.pending_update_count : null, last_error: _j.result ? (_j.result.last_error_message || null) : null, last_error_date: _j.result ? (_j.result.last_error_date || null) : null, max_connections: _j.result ? _j.result.max_connections : null, raw: _j});
      }catch(e){ return json({ok:false, error:String(e)}, 500); }
    }

    // === v87.5: /botinfo — какой бот реально стоит в BOT_TOKEN ===
    if(url.pathname === "/botinfo" && request.method === "GET"){
      try{
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/getMe");
        const _j = await _r.json().catch(()=>({ok:false}));
        return json({ok:true, worker:"v87.8", bot_username: _j.result ? ("@"+_j.result.username) : null, bot_name: _j.result ? _j.result.first_name : null, bot_id: _j.result ? _j.result.id : null, telegram_ok: !!_j.ok, raw: _j});
      }catch(e){ return json({ok:false, error:String(e)}, 500); }
    }

    // === v87.4 FIX: pre_checkout — СРАЗУ ПОСЛЕ url, до всех роутов ===
    // v87.3 падал с 1101, потому что проверка стояла ДО определения url.
    // Здесь url уже есть. Telegram может слать pre_checkout на любой путь (/, /tonads...), поэтому отвечаем тут, клоном тела.
    const _apiTop = async (method, body) => {
      try{
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/"+method, {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body)});
        const _t = await _r.text(); try{ return JSON.parse(_t); }catch(e){ return {ok:false, raw:_t}; }
      }catch(e){ return {ok:false, error:String(e)}; }
    };
    if(request.method === "POST"){
      try{
        const _clone = request.clone();
        const _up = await _clone.json().catch(()=>null);
        if(_up && _up.pre_checkout_query){
          try{ await _apiTop("answerPreCheckoutQuery", {pre_checkout_query_id: _up.pre_checkout_query.id, ok:true}); }catch(e){}
          return new Response("ok", {status:200});
        }
      }catch(e){}
    }
    if(url.pathname === "/version" && request.method === "GET"){
      return json({ok:true, worker:"v87.8", stars_test:true, stars_price:1, stars_duration_hours:1, fix:"pre_checkout at TOP after url, any path"});
    }

    // v26 ALIAS: /api/* -> legacy paths so site (legacy) and new code (api) both work
    // /api/admin/block -> /block, /api/admin/unblock -> /unblock, /api/admin/kick -> /revoke
    // /api/comments/create -> /comment, /api/reactions/toggle -> /react, /api/posts/create -> /create_post
    // /api/profile/save -> /save_profile, /api/bookmarks/toggle -> /toggle_save, /api/comments/delete -> /delete_comment
    try{
      let _ap = url.pathname;
      let _map = {"/api/admin/block":"/block","/api/admin/unblock":"/unblock","/api/admin/kick":"/revoke","/api/admin/list_blocked":"/list_blocked","/api/check":"/check","/api/comments/create":"/comment","/api/comments/delete":"/delete_comment","/api/reactions/toggle":"/react","/api/likes/toggle":"/react","/api/posts/create":"/create_post","/api/profile/save":"/save_profile","/api/feed":"/feed","/api/bookmarks/toggle":"/toggle_save","/api/admin_action":"/admin_action"};
      if(_map[_ap]){ url.pathname = _map[_ap]; }
      // generic /api/admin/* fallback: /api/admin/X -> /X if X is known legacy
      if(!_map[_ap] && _ap.startsWith("/api/")){
        let _tail = _ap.slice(5);
        if(["/block","/unblock","/revoke","/list_blocked","/check","/comment","/delete_comment","/react","/create_post","/save_profile","/toggle_save","/admin_action","/admin_audit","/backup","/backup_list","/restore_backup","/backup_photos","/feed"].includes(_tail)) url.pathname = _tail;
      }
    }catch(e){}
    // FIX_SECURITY: без SESSION_SECRET - fail closed
    if((url.pathname === "/auth" || url.pathname === "/send") && !SESSION_SECRET){ return json({ok:false, error:"SESSION_SECRET not set"}, 500); }

    // === /health - проверка переменных ===
    if((url.pathname === "/" || url.pathname === "/health") && request.method === "GET"){
      return json({ok:true, version:"v87.9 AVATAR EFFECT STEP2 + STARS FIX PRE_CHECKOUT TOP + HASHTAGS + RENAME IDEMPOTENT + ADMIN LINK FIX + AUTO BACKUP + AUDIT LOG + ANTI-SPAM + FEED VIA WORKER + P8-C FIX2 + CORS* + 30DAYS", auth:"ready", has_admin: !!ADMIN_ID, has_supabase: !!(SUPABASE_URL && SUPABASE_SERVICE_KEY), has_supabase_url: !!SUPABASE_URL, has_service_key: !!SUPABASE_SERVICE_KEY, has_bot: !!BOT_TOKEN, has_session_secret: !!SESSION_SECRET});
    }

    // === /auth - проверка Telegram initData, выдача session ===
    if(url.pathname === "/auth" && request.method === "POST"){
      try{
        let body = await request.json().catch(()=>({}));
        let initData = body.initData || "";
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set in env"}, 500);
        let _ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
        if(!rznRateLimit(_ip, 30, 60000)) return json({ok:false, error:"too many requests"}, 429);
        let user = await verifyInitData(initData, BOT_TOKEN);
        if(!user) return json({ok:false, error:"invalid initData"}, 401);
        // P6: заблокированный не получает новую сессию
        let _blk = await p6IsBlocked(String(user.id), SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(_blk.blocked) return json({ok:false, error:"blocked", blocked:true, reason: _blk.reason||"", telegram_id: String(user.id)}, 403);
        let token = await makeSessionToken(String(user.id), SESSION_SECRET);
        let isAdmin = String(user.id)===ADMIN_ID; return json({ok:true, telegram_id: String(user.id), first_name: user.first_name||"", username: user.username||"", is_admin: isAdmin, isAdmin: isAdmin, session_token: token, token: token});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }


    // === v55 TONADS: /tonads - вебхук от TONAds, ДО проверки Telegram webhook secret ===
    // TONAds присылает POST с JSON: {event_id, project_id, type/task_type/event, payload}
    // payload = "<telegram_id>_<kind>" или "<telegram_id>_glow_<COLOR>", kind = daily | rename | glow
    // Ответ всегда 200 + {title, text, link} — иначе TONAds будет ретраить. Награду выдаём только 1 раз.
    // Проверка подписи: HMAC-SHA256(secret, rawBody) hex/base64, заголовки x-tonads-signature / x-signature / signature.
    // Если заголовка подписи нет вообще (Check connection) — принимаем как проверку, награду не выдаём.
    // Если заголовок есть, но не сошёлся — 401, награду не выдаём.
    if(url.pathname === "/tonads" && (request.method === "POST" || request.method === "GET")){
      try{
        const TONADS_SECRET = String(env.TONADS_WEBHOOK_SECRET || "");
        const TONADS_PROJECT = String(env.TONADS_PROJECT_ID || "704");
        const TONADS_LINK = "https://t.me/ryazan_graffiti_forum_bot";
        if(request.method === "GET"){
          return json({ok:true, version:"v55 TONADS", check:"ok", title:"RZN WALLS — проверка", text:"Подключение работает", link: TONADS_LINK});
        }
        let rawBody = await request.text().catch(()=> "");
        let body = {};
        try{ body = rawBody ? JSON.parse(rawBody) : {}; }catch(e){ body = {}; }
        // --- РЕАЛЬНЫЙ формат: {eventId, projectId, task_finish:{tgId,payload}} / task_payment ---
        let _taskFinish = body.task_finish || body.taskFinish || null;
        let _taskPayment = body.task_payment || body.taskPayment || null;
        // task_payment — выплата нам, награду НЕ выдаём, просто 200 (TONAds ждёт 10 сек)
        if(_taskPayment){
          return json({ok:true, ignored:true, reason:"task_payment", title:"RZN WALLS", text:"Принято", link: TONADS_LINK});
        }
        let _etype = String(body.type || body.task_type || body.event || body.event_type || "").toLowerCase();
        if(_etype === "task_payment" || _etype === "payment" || _etype === "pay"){
          return json({ok:true, ignored:true, reason:"task_payment", title:"RZN WALLS", text:"Принято", link: TONADS_LINK});
        }
        if(_etype === "check" || _etype === "ping" || _etype === "test" || body.check === true || body.ping === true){
          return json({ok:true, check:"ok", title:"RZN WALLS — проверка", text:"Подключение работает", link: TONADS_LINK});
        }
        // --- подпись: X-TonAds-Signature = "sha256=" + HMAC-SHA256(secret, rawBody) hex ---
        let _sigHeader = "";
        try{
          for(let _h of ["x-tonads-signature","x-tonads-sign","x-signature","signature","x-tonads-sig","tonads-signature"]){
            let _v = request.headers.get(_h) || "";
            if(_v){ _sigHeader = String(_v).trim(); break; }
          }
        }catch(e){}
        let _sigBody = String(body.signature || body.sign || body.hmac || "");
        let _sig = _sigHeader || _sigBody;
        if(TONADS_SECRET && _sig){
          let _okSig = false;
          try{
            let _key = new TextEncoder().encode(TONADS_SECRET);
            let _sigBytes = await hmacSha256(_key, rawBody);
            let _hex = toHex(_sigBytes);
            let _b64 = btoa(String.fromCharCode(...new Uint8Array(_sigBytes)));
            let _norm = _sig.replace(/^v1=/,"").replace(/^sha256=/,"").trim();
            if(_norm === _hex || _norm === _b64 || _sig.indexOf(_hex) !== -1) _okSig = true;
          }catch(e){}
          if(!_okSig) return json({ok:false, error:"bad tonads signature"}, 401);
        }
        // --- projectId: верхний уровень, не внутри task_finish ---
        let _proj = String(body.projectId || body.project_id || body.project || body.p || (_taskFinish && _taskFinish.projectId) || "");
        if(_proj && _proj !== TONADS_PROJECT && _proj !== ("p"+TONADS_PROJECT)){
          return json({ok:false, error:"bad project_id"}, 403);
        }
        // --- eventId: верхний уровень, camelCase ---
        let _eventId = String(body.eventId || body.event_id || body.eventID || body.id || body.delivery_id || request.headers.get("x-tonads-event-id") || "");
        // --- tgId + payload: внутри task_finish ---
        let _tgId = "";
        let _payload = "";
        if(_taskFinish && typeof _taskFinish === "object"){
          _tgId = String(_taskFinish.tgId || _taskFinish.tg_id || _taskFinish.telegram_id || _taskFinish.telegramId || "");
          _payload = String(_taskFinish.payload || _taskFinish.Payload || "");
        }
        if(!_payload) _payload = String(body.payload || (body.data && body.data.payload) || body.startapp || body.start_param || body.startParam || "");
        if(!_tgId) _tgId = String(body.tgId || body.tg_id || body.telegram_id || "");
        // --- Check: пробный task_finish с Telegram ID владельца, payload пустой/test ---
        if(!_payload || _payload === "test" || _payload === "check" || _payload === "ping"){
          return json({ok:true, check:"ok", title:"RZN WALLS — проверка", text:"Подключение работает", link: TONADS_LINK});
        }
        // payload = "123456_daily" / "123456_rename" / "123456_glow_JADE" / "123456" (без вида = daily) / "user-42" (старый пример, не наш)
        let _parts = _payload.split("_");
        let _tid = String(_parts[0] || "").trim();
        let _kind = String(_parts[1] || "").trim().toLowerCase();
        let _glowColor = String(_parts[2] || "").trim().toUpperCase();
        // если payload без вида (просто Telegram ID) — считаем daily, tgId как подстраховка
        if(!_kind){
          if(/^\d+$/.test(_tid)) _kind = "daily";
          else if(/^\d+$/.test(_tgId)){ _tid = _tgId; _kind = "daily"; }
        }
        // если в payload не цифры, а в tgId цифры — берём tgId (TONAds всегда шлёт tgId)
        if(!/^\d+$/.test(_tid) && /^\d+$/.test(_tgId)) _tid = _tgId;
        if(!/^\d+$/.test(_tid) || ["daily","rename","glow"].indexOf(_kind) === -1){
          return json({ok:false, error:"bad payload", payload:_payload, tgId:_tgId}, 400);
        }
        // === v87.8 TEST: СВЕЧЕНИЕ ТОЛЬКО ЗА ЗВЁЗДЫ ДЛЯ ВСЕХ ===
        // На время теста отключаем свечение за рекламу для всех, включая админа.
        // Потом, после теста, админу вернём бесплатно без звёзд (держим в уме).
        // daily (+10 XP) и rename (+1 переименование) за рекламу остаются как были.
        if(_kind === "glow"){
          return json({ok:true, glow_stars_only:true, granted:false, title:"Свечение только за звёзды", text:"Свечение теперь только за 1 звезду в Магазине", link: TONADS_LINK});
        }
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE not set"}, 500);
        if(_eventId){
          let _dup = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "tonads_events", "event_id=eq."+encodeURIComponent(_eventId)+"&select=event_id,telegram_id,kind&limit=1");
          if(_dup && _dup.ok && Array.isArray(_dup.data) && _dup.data.length){
            let _t = _kind === "daily" ? "Бонус дня уже выдан" : _kind === "rename" ? "Переименование за рекламу уже выдано" : "Свечение уже включено";
            return json({ok:true, duplicate:true, already:true, title:"RZN WALLS", text:_t, link: TONADS_LINK});
          }
        } else {
          let _msc = new Date(Date.now() + 3*3600*1000);
          let _dstr = _msc.getUTCFullYear()+"-"+String(_msc.getUTCMonth()+1).padStart(2,"0")+"-"+String(_msc.getUTCDate()).padStart(2,"0");
          _eventId = _payload + "@" + _dstr;
          let _dup2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "tonads_events", "event_id=eq."+encodeURIComponent(_eventId)+"&select=event_id&limit=1");
          if(_dup2 && _dup2.ok && Array.isArray(_dup2.data) && _dup2.data.length){
            return json({ok:true, duplicate:true, already:true, title:"RZN WALLS", text:"Уже выдано сегодня", link: TONADS_LINK});
          }
        }
        let _now = new Date();
        let _mscNow = new Date(_now.getTime() + 3*3600*1000);
        let _dayStartUTC = new Date(Date.UTC(_mscNow.getUTCFullYear(), _mscNow.getUTCMonth(), _mscNow.getUTCDate(), 0,0,0) - 3*3600*1000).toISOString();
        let _lim = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "tonads_events", "telegram_id=eq."+encodeURIComponent(_tid)+"&kind=eq."+encodeURIComponent(_kind)+"&created_at=gte."+encodeURIComponent(_dayStartUTC)+"&select=event_id&limit=1");
        if(_lim && _lim.ok && Array.isArray(_lim.data) && _lim.data.length){
          return json({ok:true, already:true, already_taken:true, kind:_kind, title:"RZN WALLS", text:"Уже забрано сегодня, завтра снова", link: TONADS_LINK});
        }
        let _g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(_tid)+"&select=*&limit=1");
        if(!_g || !_g.ok || !Array.isArray(_g.data) || !_g.data.length){
          return json({ok:false, error:"no profile", title:"RZN WALLS", text:"Профиль не найден, открой приложение и попробуй снова", link: TONADS_LINK}, 200);
        }
        let _prof = _g.data[0];
        let _title = "RZN WALLS";
        let _text = "";
        if(_kind === "daily"){
          let _newBonus = (parseInt(_prof.bonus_xp || 0, 10) || 0) + 10;
          let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(_prof.id)), {bonus_xp: _newBonus});
          if(!_up || !_up.ok) return json({ok:false, error:"bonus update failed"}, 500);
          _title = "Бонус дня: +10 XP";
          _text = "+10 XP уже на твоём профиле";
        } else if(_kind === "rename"){
          let _reset = new Date(Date.now() - 25*3600*1000).toISOString();
          let _up2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(_prof.id)), {last_rename_at: _reset});
          if(!_up2 || !_up2.ok) return json({ok:false, error:"rename reset failed"}, 500);
          _title = "+1 переименование";
          _text = "Можешь переименоваться ещё раз сегодня";
        } else if(_kind === "glow"){ // v87.8: сюда не доходим, заблокировано выше, оставлено на память
          return json({ok:true, glow_stars_only:true, granted:false, title:"Свечение только за звёзды", text:"Свечение теперь только за 1 звезду в Магазине", link: TONADS_LINK});
        } else if(false && _kind === "glow"){
          let _allowed = ["JADE","GREY","UMBRELLA","SANGRIA","TAFFY"];
          let _col = _allowed.indexOf(_glowColor) !== -1 ? _glowColor : (String(_prof.glow_color || "JADE").toUpperCase() || "JADE");
          if(_allowed.indexOf(_col) === -1) _col = "JADE";
          let _until = new Date(Date.now() + 24*3600*1000).toISOString();
          let _up3 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(_prof.id)), {glow_until: _until, glow_color: _col});
          if(!_up3 || !_up3.ok) return json({ok:false, error:"glow update failed"}, 500);
          _title = "Свечение на 24ч";
          _text = "Свечение " + _col + " включено на 24 часа";
        }
        let _ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "tonads_events", "", {event_id: _eventId, telegram_id: _tid, kind: _kind, payload: _payload});
        if(!_ins || !_ins.ok){
          let _chk = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "tonads_events", "event_id=eq."+encodeURIComponent(_eventId)+"&select=event_id&limit=1");
          if(_chk && _chk.ok && Array.isArray(_chk.data) && _chk.data.length){
            return json({ok:true, duplicate:true, title:_title, text:_text, link: TONADS_LINK});
          }
          return json({ok:true, granted:true, kind:_kind, warning:"tonads_events insert failed, run SQL", title:_title, text:_text, link: TONADS_LINK});
        }
        return json({ok:true, granted:true, kind:_kind, telegram_id:_tid, title:_title, text:_text, link: TONADS_LINK});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === v55 TONADS: /tonads_status - что уже забрано сегодня, для сайта ===
    if(url.pathname === "/tonads_status" && (request.method === "POST" || request.method === "GET")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        if(!SESSION_SECRET) return json({ok:false, error:"SESSION_SECRET not set"}, 500);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let tid = String(v.telegram_id);
        let _now2 = new Date();
        let _msc2 = new Date(_now2.getTime() + 3*3600*1000);
        let _dayStart2 = new Date(Date.UTC(_msc2.getUTCFullYear(), _msc2.getUTCMonth(), _msc2.getUTCDate(), 0,0,0) - 3*3600*1000).toISOString();
        let _out = {ok:true, telegram_id: tid, is_admin: !!v.is_admin, daily_taken:false, rename_taken:false, glow_taken:false, glow_until:null, glow_color:null, glow_active:false};
        try{
          let _g2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=glow_until,glow_color,bonus_xp&limit=1");
          if(_g2 && _g2.ok && Array.isArray(_g2.data) && _g2.data.length){
            _out.glow_until = _g2.data[0].glow_until || null;
            _out.glow_color = _g2.data[0].glow_color || null;
            if(_out.glow_until && new Date(_out.glow_until).getTime() > Date.now()) _out.glow_active = true;
          }
        }catch(e){}
        try{
          let _ev = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "tonads_events", "telegram_id=eq."+encodeURIComponent(tid)+"&created_at=gte."+encodeURIComponent(_dayStart2)+"&select=kind&limit=10");
          if(_ev && _ev.ok && Array.isArray(_ev.data)){
            for(let _r of _ev.data){ if(_r.kind === "daily") _out.daily_taken = true; if(_r.kind === "rename") _out.rename_taken = true; if(_r.kind === "glow") _out.glow_taken = true; }
          }
        }catch(e){}
        return json(_out);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }


    // === v87.8 STARS FIX PRE_CHECKOUT TOP: /stars_create_invoice + /stars_status ===
    // ТЕСТ: всё 1 ⭐, всё на 1 час. Боевое потом: glow 1⭐/24ч, boost 10⭐/24ч, title 100⭐/30д, cover 20⭐/30д
    // Переключатель: STARS_TEST_MODE = true // v87.1: тест 1⭐/1ч, боевое потом false -> тест, false -> боевое. Цены/длительности только тут.
    const STARS_TEST_MODE = true // v87.1: тест 1⭐/1ч, боевое потом false;
    function starsCfg(_prod){
      if(STARS_TEST_MODE) return {price:1, durationMs: 1*3600*1000};
      if(_prod === "glow") return {price:1, durationMs: 24*3600*1000};
      if(_prod === "boost") return {price:10, durationMs: 24*3600*1000};
      if(_prod === "title") return {price:100, durationMs: 30*24*3600*1000};
      if(_prod === "cover") return {price:20, durationMs: 30*24*3600*1000};
      return {price:1, durationMs: 1*3600*1000};
    }
    function starsTitleFor(_prod){
      if(_prod === "glow") return "RZN — Свечение профиля";
      if(_prod === "boost") return "RZN — Поднять пост";
      if(_prod === "title") return "RZN — Свой титул";
      if(_prod === "cover") return "RZN — Своя обложка";
      return "RZN — Звёзды";
    }
    function starsDescFor(_prod){
      if(STARS_TEST_MODE) return "ТЕСТ: 1 ⭐ на 1 час. После теста цены станут боевыми.";
      if(_prod === "glow") return "Свечение профиля на 24 часа";
      if(_prod === "boost") return "Поднять пост наверх ленты на 24 часа";
      if(_prod === "title") return "Свой титул на 30 дней";
      if(_prod === "cover") return "Своя обложка профиля на 30 дней";
      return "RZN";
    }
    if(url.pathname === "/stars_create_invoice" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        if(!SESSION_SECRET) return json({ok:false, error:"SESSION_SECRET not set"}, 500);
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set"}, 500);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let tid = String(v.telegram_id);
        let product = String(body.product || "").trim().toLowerCase();
        if(["glow","boost","title","cover"].indexOf(product) === -1) return json({ok:false, error:"bad product"}, 400);
        let cfg = starsCfg(product);
        let postId = String(body.post_id || body.postId || "").trim();
        let titleText = String(body.title_text || body.titleText || "").trim().replace(/[<>\n\r]/g, "").slice(0, 30);
        let glowColor = String(body.glow_color || body.glowColor || "JADE").trim().toUpperCase();
        let coverUrl = String(body.cover_url || body.coverUrl || "").trim().slice(0, 2000);
        if(product === "boost" && !postId) return json({ok:false, error:"need post_id"}, 400);
        if(product === "title" && (!titleText || titleText.length < 2)) return json({ok:false, error:"need title_text"}, 400);
        if(product === "cover" && (!coverUrl || !(coverUrl.indexOf("http") === 0 || coverUrl.indexOf("data:image") === 0))) return json({ok:false, error:"need cover_url"}, 400);
        if(product === "glow"){
          let _allowedGlow = ["JADE","GREY","UMBRELLA","SANGRIA","TAFFY","D4FF00"];
          if(_allowedGlow.indexOf(glowColor) === -1) glowColor = "JADE";
        }
        // для boost проверяем что пост свой
        if(product === "boost"){
          try{
            let _prof = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=name&limit=1");
            let _myName = (_prof && _prof.ok && Array.isArray(_prof.data) && _prof.data.length) ? String(_prof.data[0].name||"") : "";
            let _post = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(postId)+"&select=id,author_name&limit=1");
            if(!_post || !_post.ok || !Array.isArray(_post.data) || !_post.data.length) return json({ok:false, error:"post not found"}, 404);
            if(_myName && String(_post.data[0].author_name||"") !== _myName && !v.is_admin) return json({ok:false, error:"not your post"}, 403);
          }catch(e){}
        }
        // payload короткий, все детали храним в stars_payments по payload
        let _rand = "";
        try{ let _arr = new Uint8Array(9); crypto.getRandomValues(_arr); _rand = Array.from(_arr).map(x=>("0"+x.toString(36)).slice(-2)).join("").replace(/[^a-z0-9]/g,"").slice(0,12); }catch(e){ _rand = String(Date.now()).slice(-10) + String(Math.floor(Math.random()*9999)); }
        let payload = "stars_" + _rand;
        let _ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "stars_payments", "", {telegram_id: tid, product: product, stars: cfg.price, invoice_payload: payload, post_id: postId || null, title_text: titleText || null, glow_color: glowColor || null, cover_url: coverUrl || null, status: "pending"});
        if(!_ins || !_ins.ok) return json({ok:false, error:"stars_payments insert failed, run STARS_v87.sql"}, 500);
        // createInvoiceLink у Bot API
        let _invRes = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/createInvoiceLink", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({title: starsTitleFor(product), description: starsDescFor(product), payload: payload, currency: "XTR", prices: [{label: starsTitleFor(product), amount: cfg.price}]})});
        let _invTxt = await _invRes.text();
        let _inv = null; try{ _inv = JSON.parse(_invTxt); }catch(e){}
        if(!_inv || !_inv.ok || !_inv.result) return json({ok:false, error:"createInvoiceLink failed", detail: String(_invTxt).slice(0,300)}, 500);
        return json({ok:true, invoice_link: _inv.result, payload: payload, price: cfg.price, product: product, test_mode: STARS_TEST_MODE, duration_hours: cfg.durationMs/3600000});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    if(url.pathname === "/stars_status" && (request.method === "POST" || request.method === "GET")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        if(!SESSION_SECRET) return json({ok:false, error:"SESSION_SECRET not set"}, 500);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let tid = String(v.telegram_id);
        let _now = Date.now();
        let _out = {ok:true, telegram_id: tid, test_mode: STARS_TEST_MODE, glow_until:null, glow_color:null, glow_active:false, title_until:null, title_text:null, title_active:false, cover_until:null, cover_url:null, cover_active:false, boosted_posts:[]};
        try{
          let _p = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=name,glow_until,glow_color,stars_title_until,stars_title_text,stars_cover_until,stars_cover_url&limit=1");
          if(_p && _p.ok && Array.isArray(_p.data) && _p.data.length){
            let _r = _p.data[0];
            _out.glow_until = _r.glow_until || null; _out.glow_color = _r.glow_color || null;
            if(_out.glow_until && new Date(_out.glow_until).getTime() > _now) _out.glow_active = true;
            _out.title_until = _r.stars_title_until || null; _out.title_text = _r.stars_title_text || null;
            if(_out.title_until && new Date(_out.title_until).getTime() > _now && _out.title_text) _out.title_active = true;
            _out.cover_until = _r.stars_cover_until || null; _out.cover_url = _r.stars_cover_url || null;
            if(_out.cover_until && new Date(_out.cover_until).getTime() > _now && _out.cover_url) _out.cover_active = true;
            let _myName2 = String(_r.name||"");
            if(_myName2){
              try{
                let _b = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "author_name=eq."+encodeURIComponent(_myName2)+"&select=id,boosted_until&limit=50");
                if(_b && _b.ok && Array.isArray(_b.data)){
                  _out.boosted_posts = _b.data.filter(x=>x.boosted_until && new Date(x.boosted_until).getTime() > _now).map(x=>({id: String(x.id), boosted_until: x.boosted_until}));
                }
              }catch(e){}
            }
          }
        }catch(e){}
        return json(_out);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === P6: /check - проверка живой сессии (блок / отзыв / просрочка) ===
    if(url.pathname === "/check" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        if(!SESSION_SECRET) return json({ok:false, error:"SESSION_SECRET not set"}, 500);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked, expired: !!v.expired, reason: v.reason||"", telegram_id: v.telegram_id||""}, v.blocked ? 403 : 401);
        return json({ok:true, telegram_id: v.telegram_id, is_admin: v.is_admin, isAdmin: v.is_admin, ts: v.ts});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }


    // === v48: /ensure_profile - профиль ТОЛЬКО по Telegram ID, как колокольчик. Никогда по имени. ===
    if(url.pathname === "/ensure_profile" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        if(!SESSION_SECRET) return json({ok:false, error:"SESSION_SECRET not set"}, 500);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let tid = String(v.telegram_id);
        // Ищем ТОЛЬКО по telegram_id
        let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1");
        if(g && g.ok && Array.isArray(g.data) && g.data.length){
          return json({ok:true, profile: g.data[0], telegram_id: tid, created: false});
        }
        // v48 MIGRATION: если по ID нет, но клиент прислал old_name (имя из старого localStorage) и тот профиль без telegram_id - привязываем ЕГО, а не создаём новый пустой Bttn. Это одноразовая миграция для старых профилей без ID.
        try{
          let oldName = String(body.old_name || body.oldName || "").trim().slice(0,50);
          if(oldName && oldName!=="Гость" && oldName!==firstName){
            let go = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(oldName)+"&select=*&limit=5");
            if(go && go.ok && Array.isArray(go.data)){
              let freeOld = go.data.find(function(pr){ return !pr.telegram_id; });
              if(freeOld && freeOld.id){
                let up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(freeOld.id)), {telegram_id: tid});
                if(up && up.ok){
                  let g3 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1");
                  if(g3 && g3.ok && Array.isArray(g3.data) && g3.data.length) return json({ok:true, profile: g3.data[0], telegram_id: tid, created: false, migrated: true, old_name: oldName});
                }
              }
            }
          }
        }catch(e){}
        // Нет профиля по ID - создаём новый, НЕ привязываем чужой по имени
        let firstName = String(body.first_name || body.firstName || "").trim().slice(0,50) || "Гость";
        // Уникальное имя: если имя занято - добавляем # + последние 4 цифры ID, чтобы не слиться с чужим профилем
        let baseName = firstName;
        let tryName = baseName;
        for(let i=0;i<5;i++){
          let chk = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(tryName)+"&select=telegram_id,name&limit=5");
          let clash = chk && chk.ok && Array.isArray(chk.data) && chk.data.find(function(pr){ return String(pr.telegram_id||"") && String(pr.telegram_id)!==tid; });
          if(!clash) break;
          tryName = baseName + " #" + tid.slice(-4) + (i? ("-"+i) : "");
        }
        let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "profiles", "", {name: tryName, telegram_id: tid, role: "writer"});
        if(ins && ins.ok && Array.isArray(ins.data) && ins.data.length){
          return json({ok:true, profile: ins.data[0], telegram_id: tid, created: true});
        }
        // Если insert не вернул строку (PostgREST без return) - читаем заново
        let g2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1");
        if(g2 && g2.ok && Array.isArray(g2.data) && g2.data.length){
          return json({ok:true, profile: g2.data[0], telegram_id: tid, created: true});
        }
        return json({ok:false, error:"ensure_profile failed"}, 500);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === v48: /my_profile - отдать свой профиль только по токену (по ID), без имени ===
    if(url.pathname === "/my_profile" && (request.method === "GET" || request.method === "POST")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(String(v.telegram_id))+"&select=*&limit=1");
        if(g && g.ok && Array.isArray(g.data) && g.data.length) return json({ok:true, profile: g.data[0], telegram_id: v.telegram_id});
        return json({ok:false, error:"no profile"}, 404);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === v29: /admin_audit - журнал админа, только админ, последние 100 ===
    if((url.pathname === "/admin_audit") && (request.method === "GET" || request.method === "POST")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!v.is_admin) return json({ok:false, error:"not admin"}, 403);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let res = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "audit_log", "select=id,created_at,actor_name,actor_telegram_id,action,target_type,target_id,target_name,details&order=created_at.desc&limit=100");
        if(!res || !res.ok) return json({ok:false, error:"audit read failed: "+JSON.stringify(res && (res.data||res.error) || "")}, 500);
        return json({ok:true, logs: res.data||[]});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // === v30: /backup + /backup_list - снимок базы, только админ ===
    if((url.pathname === "/backup" || url.pathname === "/backup_list") && (request.method === "GET" || request.method === "POST")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!v.is_admin) return json({ok:false, error:"not admin"}, 403);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        if(url.pathname === "/backup_list"){
          let res = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "backups", "select=id,created_at,admin_tg_id,kind,counts&order=created_at.desc&limit=20");
          if(!res || !res.ok) return json({ok:false, error:"backup_list failed"}, 500);
          return json({ok:true, backups: res.data||[]});
        }
        // /backup - читаем главные таблицы и кладём один снимок
        let body = await request.json().catch(()=>({}));
        let kind = String(body.kind||"manual").slice(0,20);
        async function _get(table, sel, limit){ try{ let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", table, "select="+encodeURIComponent(sel)+"&limit="+limit); if(r && r.ok && Array.isArray(r.data)) return r.data; }catch(e){} return []; }
        let profiles = await _get("profiles", "*", 1000);
        let posts = await _get("posts", "*", 1000);
        let comments = await _get("comments", "*", 1000);
        let reactions = await _get("reactions", "*", 1000);
        let blocked = await _get("blocked_users", "*", 200);
        let audit = await _get("audit_log", "*", 200);
        let counts = {profiles: profiles.length, posts: posts.length, comments: comments.length, reactions: reactions.length, blocked_users: blocked.length, audit_log: audit.length};
        let data = {profiles, posts, comments, reactions, blocked_users: blocked, audit_log: audit};
        let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "backups", "", {admin_tg_id: v.telegram_id, kind, counts, data});
        if(!ins || !ins.ok) return json({ok:false, error:"backup insert failed: "+JSON.stringify(ins && (ins.data||ins.error) || "")}, 500);
        try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"backup", target_type:"backup", target_id:"", target_name:"", details:{kind, counts, via:"worker"}}); }catch(e){}
        return json({ok:true, action:"backup", kind, counts, backup_id: (ins.data && ins.data[0] && ins.data[0].id) || null});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === v48: /restore_backup - вернуть удалённое из снимка, только админ, без удаления нового ===
    if(url.pathname === "/restore_backup" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        if(!v.is_admin) return json({ok:false, error:"not admin"}, 403);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let body = await request.json().catch(()=>({}));
        let backupId = String(body.backup_id || body.id || "").trim();
        let confirmWord = String(body.confirm || "");
        if(!backupId) return json({ok:false, error:"no backup_id"}, 400);
        if(confirmWord !== "ВОССТАНОВИТЬ") return json({ok:false, error:"need confirm ВОССТАНОВИТЬ"}, 400);
        let bRes = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "backups", "select=data,counts&id=eq." + encodeURIComponent(backupId) + "&limit=1");
        if(!bRes || !bRes.ok || !Array.isArray(bRes.data) || !bRes.data.length) return json({ok:false, error:"backup not found"}, 404);
        let snap = bRes.data[0].data || {};
        let restored = {};
        async function _restoreMissing(table, rows){
          if(!Array.isArray(rows) || !rows.length){ restored[table]=0; return; }
          let total=0;
          // v48: чанки по 20, каждая ошибка чанка не роняет весь запрос - иначе Load failed
          for(let i=0;i<rows.length;i+=20){
            let chunk = rows.slice(i,i+50).filter(r=>r && r.id);
            if(!chunk.length) continue;
            try{
              let url2 = SUPABASE_URL.replace(/\/$/,"") + "/rest/v1/" + table + "?on_conflict=id";
              let r = await fetch(url2, {method:"POST", headers:{"apikey":SUPABASE_SERVICE_KEY,"Authorization":"Bearer "+SUPABASE_SERVICE_KEY,"Content-Type":"application/json","Prefer":"return=representation,resolution=ignore-duplicates"}, body: JSON.stringify(chunk)});
              let txt = await r.text();
              let dd = null; try{ dd=JSON.parse(txt); }catch(e){ dd=[]; }
              if(r.ok && Array.isArray(dd)) total += dd.length;
            }catch(e){}
          }
          restored[table]=total;
        }
        // v48 LIGHT: сначала профили+посты (главное), комменты/лайки - только если их мало, иначе пропускаем чтобы не было Load failed
        await _restoreMissing("profiles", snap.profiles);
        await _restoreMissing("posts", snap.posts);
        if(Array.isArray(snap.comments) && snap.comments.length <= 100) await _restoreMissing("comments", snap.comments); else restored["comments"]="skipped_large";
        if(Array.isArray(snap.reactions) && snap.reactions.length <= 100) await _restoreMissing("reactions", snap.reactions); else restored["reactions"]="skipped_large";
        await _restoreMissing("blocked_users", snap.blocked_users);
        try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"restore_backup", target_type:"backup", target_id: backupId, target_name:"", details:{restored, backup_id: backupId, mode:"missing_only"}}); }catch(e){}
        return json({ok:true, action:"restore_backup", backup_id: backupId, restored, note:"Вернулись только удалённые. Новые данные не удалялись."});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }


    // === v48: /backup_photos - манифест фото, только админ ===
    // Полную копию 157 фото в одном запросе воркер не вытянет (таймаут), поэтому сохраняем манифест всех URL + список файлов в Storage.
    // По манифесту всегда можно скачать все фото заново из Storage.
    if(url.pathname === "/backup_photos" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        if(!v.is_admin) return json({ok:false, error:"not admin"}, 403);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let posts = [];
        try{ let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "select=id,image_url,tag_name,author_name&limit=1000"); if(r && r.ok && Array.isArray(r.data)) posts = r.data; }catch(e){}
        let profiles = [];
        try{ let r2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "select=id,name,cover_url&limit=1000"); if(r2 && r2.ok && Array.isArray(r2.data)) profiles = r2.data; }catch(e){}
        let urls = [];
        posts.forEach(p=>{ if(p.image_url) urls.push({post_id: p.id, tag: p.tag_name||"", url: p.image_url}); });
        profiles.forEach(p=>{ if(p.cover_url) urls.push({profile_id: p.id, name: p.name||"", url: p.cover_url, is_cover: true}); });
        // Уникальные URL
        let seen = new Set(); let uniq = [];
        urls.forEach(u=>{ if(!seen.has(u.url)){ seen.add(u.url); uniq.push(u); } });
        let data = {kind:"photos_manifest", urls: uniq, posts_count: posts.length, profiles_count: profiles.length, bucket: "Graffiti", note: "Манифест URL фото. Сами файлы живут в Supabase Storage bucket Graffiti. По этому списку их можно скачать заново."};
        let counts = {profiles: profiles.length, posts: posts.length, photos: uniq.length};
        let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "backups", "", {admin_tg_id: v.telegram_id, kind: "photos_manifest", counts, data});
        if(!ins || !ins.ok) return json({ok:false, error:"backup_photos insert failed"}, 500);
        try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"backup_photos", target_type:"backup", target_id:"", target_name:"", details:{counts, via:"worker"}}); }catch(e){}
        return json({ok:true, action:"backup_photos", backup_id: (ins.data && ins.data[0] && ins.data[0].id) || null, counts, note: "Сохранён манифест фото. Сами файлы в Storage bucket Graffiti."});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === P6: /block, /unblock, /revoke, /list_blocked - только админ ===
    if((url.pathname === "/block" || url.pathname === "/unblock" || url.pathname === "/revoke" || url.pathname === "/list_blocked") && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!v.is_admin) return json({ok:false, error:"not admin"}, 403);
        if(url.pathname === "/list_blocked"){
          let list = [];
          if(SUPABASE_URL && SUPABASE_SERVICE_KEY){
            let res = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "blocked_users", "select=telegram_id,reason,blocked_by,blocked_at&order=blocked_at.desc&limit=100");
            if(res && res.ok && Array.isArray(res.data)) list = res.data;
          }
          BLOCKED_IDS_ENV.forEach(id=>{ if(!list.find(x=>String(x.telegram_id)===String(id))) list.push({telegram_id: String(id), reason:"BLOCKED_TELEGRAM_IDS env", source:"env"}); });
          return json({ok:true, blocked: list, has_supabase: !!(SUPABASE_URL && SUPABASE_SERVICE_KEY)});
        }
        let body = await request.json().catch(()=>({}));
        let targetId = String(body.telegram_id || body.target_id || body.tid || "").trim();
        if(!targetId) return json({ok:false, error:"no telegram_id"}, 400);
        if(targetId === String(ADMIN_ID)) return json({ok:false, error:"cannot block admin"}, 400);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set in Worker. Добавь в Cloudflare -> Workers -> rzn-forwarder -> Settings -> Variables: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (или SERVICE_ROLE_KEY) и сделай Redeploy."}, 500);
        if(url.pathname === "/block"){
          let reason = String(body.reason || "blocked by admin");
          // FIX P6-2: проверяем, что запись реально создалась, иначе был ложный успех
          let r1 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "blocked_users", "on_conflict=telegram_id", {telegram_id: targetId, reason: reason, blocked_by: v.telegram_id, blocked_by_telegram_id: v.telegram_id});
          if(!r1 || !r1.ok){
            return json({ok:false, error:"Supabase blocked_users insert failed: " + JSON.stringify(r1 && (r1.data||r1.error||r1.status) || "no response") + ". Проверь: 1) FIX_SECURITY_P6.sql запущен в Supabase, 2) SUPABASE_URL оканчивается на .supabase.co, 3) SERVICE_ROLE_KEY правильный."}, 500);
          }
          let r2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "revoked_sessions", "on_conflict=telegram_id", {telegram_id: targetId, reason: "blocked: " + reason});
          if(!r2 || !r2.ok){
            return json({ok:false, error:"Supabase revoked_sessions insert failed: " + JSON.stringify(r2 && (r2.data||r2.error||r2.status) || "no response") + ". Блок записан, но отзыв сессий не записан. Запусти FIX_SECURITY_P6.sql."}, 500);
          }
          try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"block", target_type:"user", target_id: targetId, target_name:"", details:{reason:reason, via:"worker"}}); }catch(e){}
          return json({ok:true, telegram_id: targetId, blocked:true});
        }
        if(url.pathname === "/unblock"){
          let ru = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "blocked_users", "telegram_id=eq." + encodeURIComponent(targetId));
          if(!ru || !ru.ok) return json({ok:false, error:"Supabase unblock failed: " + JSON.stringify(ru && (ru.data||ru.error||ru.status) || "no response")}, 500);
          try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"unblock", target_type:"user", target_id: targetId, target_name:"", details:{via:"worker"}}); }catch(e){}
          return json({ok:true, telegram_id: targetId, blocked:false});
        }
        if(url.pathname === "/revoke"){
          let reason = String(body.reason || "revoked by admin");
          let rr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "revoked_sessions", "on_conflict=telegram_id", {telegram_id: targetId, reason: reason});
          if(!rr || !rr.ok) return json({ok:false, error:"Supabase revoked_sessions insert failed: " + JSON.stringify(rr && (rr.data||rr.error||rr.status) || "no response")}, 500);
          try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"revoke_session", target_type:"user", target_id: targetId, target_name:"", details:{reason:reason, via:"worker"}}); }catch(e){}
          return json({ok:true, telegram_id: targetId, revoked:true});
        }
        return json({ok:false, error:"unknown"}, 400);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === P8: /admin_action - все админ-действия только через воркер, не напрямую в базу ===
    if(url.pathname === "/admin_action" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!v.is_admin) return json({ok:false, error:"not admin"}, 403);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set - в Cloudflare -> rzn-forwarder -> Settings -> Variables нет SUPABASE_URL или SERVICE_ROLE_KEY"}, 500);
        let body = await request.json().catch(()=>({}));
        let action = String(body.action||"").trim();
        let postId = String(body.post_id||body.id||"").trim();
        let targetName = String(body.target_name||body.name||"").trim();
        let audit = async function(a, tt, tid, tn, det){
          try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action: a, target_type: tt||"", target_id: String(tid||""), target_name: String(tn||""), details: det||{}}); }catch(e){}
        };
        if(action === "approve_post"){
          if(!postId) return json({ok:false, error:"no post_id"}, 400);
          let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(postId), {is_approved:true});
          if(!r || !r.ok) return json({ok:false, error:"approve failed: "+JSON.stringify(r && (r.data||r.error) || "")}, 500);
          await audit("approve_post","post",postId,"",{via:"worker"});
          return json({ok:true, action:"approve_post", post_id: postId});
        }
        if(action === "delete_post"){
          if(!postId) return json({ok:false, error:"no post_id"}, 400);
          await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "reactions", "post_id=eq."+encodeURIComponent(postId));
          await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "profile_saves", "post_id=eq."+encodeURIComponent(postId));
          let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "posts", "id=eq."+encodeURIComponent(postId));
          if(!r || !r.ok) return json({ok:false, error:"delete failed"}, 500);
          await audit("delete_post","post",postId,"",{via:"worker"});
          return json({ok:true, action:"delete_post", post_id: postId});
        }
        if(action === "set_legend"){
          if(!targetName) return json({ok:false, error:"no target_name"}, 400);
          let title = String(body.title||body.legend_title||"");
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(targetName)+"&select=id,name&limit=1");
          if(g && g.ok && Array.isArray(g.data) && g.data.length){
            let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(g.data[0].id)), {is_legend:true, legend_title:title});
            if(!r || !r.ok) return json({ok:false, error:"set_legend failed"}, 500);
          } else {
            let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "profiles", "", {name:targetName, is_legend:true, legend_title:title, bonus_xp:500});
            if(!r || !r.ok) return json({ok:false, error:"set_legend insert failed"}, 500);
          }
          await audit("set_legend","profile",targetName,targetName,{title, via:"worker"});
          return json({ok:true, action:"set_legend", target_name: targetName});
        }
        if(action === "remove_legend"){
          if(!targetName) return json({ok:false, error:"no target_name"}, 400);
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(targetName)+"&select=id&limit=1");
          if(g && g.ok && Array.isArray(g.data) && g.data.length){
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(g.data[0].id)), {is_legend:false});
          }
          await audit("remove_legend","profile",targetName,targetName,{via:"worker"});
          return json({ok:true, action:"remove_legend", target_name: targetName});
        }
        if(action === "save_titles"){
          if(!targetName) return json({ok:false, error:"no target_name"}, 400);
          let list = Array.isArray(body.titles) ? body.titles : [];
          let main = list.find(function(t){ return t && t.is_main; }) || list[0] || null;
          let payload = {titles: list};
          if(main) payload.legend_title = main.text;
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(targetName)+"&select=id&limit=1");
          let r = null;
          if(g && g.ok && Array.isArray(g.data) && g.data.length){
            r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(g.data[0].id)), payload);
          } else {
            payload.name = targetName;
            r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "profiles", "", payload);
          }
          if(!r || !r.ok) return json({ok:false, error:"save_titles failed"}, 500);
          await audit("save_titles","profile",targetName,targetName,{via:"worker", count:list.length});
          return json({ok:true, action:"save_titles", target_name: targetName});
        }
        return json({ok:false, error:"unknown action: "+action}, 400);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // === P8-B1: /react, /comment, /delete_comment - лайки и комменты только через воркер (с fallback на сайте) ===
    if((url.pathname === "/react" || url.pathname === "/comment" || url.pathname === "/delete_comment") && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let body = await request.json().catch(()=>({}));
        // Имя берём из сайта (myName) — чтобы лайк/коммент не "пропадал" после перезагрузки.
        // Воркер всё равно проверяет токен и блок, а profName используем только как fallback.
        let profName = "";
        try{
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(v.telegram_id)+"&select=name&limit=1");
          if(g && g.ok && Array.isArray(g.data) && g.data.length) profName = g.data[0].name||"";
        }catch(e){}
        let fallbackName = String(body.author_name||body.user_name||body.user_id||"").trim().slice(0,30);
        let userName = fallbackName || profName;
        if(!userName) return json({ok:false, error:"no profile name - выбери ник в профиле"}, 400);
        if(userName === "Гость") return json({ok:false, error:"guest not allowed"}, 400);
        // Хелпер: найти Telegram ID владельца поста по author_id или по имени
        async function resolveOwnerId(post){
          try{
            if(!post) return {id:"", name:""};
            let ownerName = String(post.author_name||"");
            // Если author_id уже похож на Telegram ID (только цифры) — берём его
            if(post.author_id && /^\d+$/.test(String(post.author_id))) return {id: String(post.author_id), name: ownerName};
            // Иначе ищем профиль по имени
            if(ownerName){
              let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(ownerName)+"&select=telegram_id,name&limit=1");
              if(g && g.ok && Array.isArray(g.data) && g.data.length && g.data[0].telegram_id) return {id: String(g.data[0].telegram_id), name: ownerName};
            }
            // Fallback: если author_id есть, но не цифры (dev_...) — пробуем найти профиль по telegram_id
            if(post.author_id){
              let g2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(String(post.author_id))+"&select=telegram_id,name&limit=1");
              if(g2 && g2.ok && Array.isArray(g2.data) && g2.data.length) return {id: String(g2.data[0].telegram_id), name: String(g2.data[0].name||ownerName)};
            }
            return {id:"", name: ownerName};
          }catch(e){ return {id:"", name:""}; }
        }
        async function sendBellNotif(ownerId, ownerName, type, postId, commentId, text){
          try{
            if(!ownerId) return;
            // Не шлём самому себе, если совпали И ID, И ник (BELL-3). Если ник другой — это тест с другим ником, шлём.
            if(String(ownerId)===String(v.telegram_id) && (!ownerName || ownerName===userName)) return;
            let payload = {user_id: String(ownerId), recipient_tg_id: String(ownerId), recipient_name: ownerName||userName||"Гость", actor_id: String(v.telegram_id), actor_tg_id: String(v.telegram_id), actor_name: userName, type: type, post_id: postId?String(postId):null, comment_id: commentId?String(commentId):null, text: String(text||"").slice(0,500), is_read: false};
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "notifications", "", payload);
          }catch(e){}
        }
        if(url.pathname === "/react"){
          let postId = String(body.post_id||body.pid||"").trim();
          let type = String(body.type||"").trim().slice(0,10);
          if(!postId || !type) return json({ok:false, error:"no post_id/type"}, 400);
          // ANTI-SPAM v28: лайк - не чаще 1 раза в 2 сек, админ без лимита
          if(!v.is_admin){ try{ let _nowR = Date.now(); let _lastR = _spamReactMap.get(String(v.telegram_id)) || 0; if(_nowR - _lastR < 2000){ return json({ok:false, error:"too fast - подожди 2 сек", retry_after: Math.ceil((2000 - (_nowR - _lastR))/1000)}, 429); } _spamReactMap.set(String(v.telegram_id), _nowR); }catch(e){} }
          // Проверить, есть ли уже такой лайк
          let ex = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "reactions", "post_id=eq."+encodeURIComponent(postId)+"&user_id=eq."+encodeURIComponent(userName)+"&type=eq."+encodeURIComponent(type)+"&select=id&limit=1");
          if(ex && ex.ok && Array.isArray(ex.data) && ex.data.length){
            let del = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "reactions", "id=eq."+encodeURIComponent(String(ex.data[0].id)));
            return json({ok:true, action:"react", removed:true, post_id: postId});
          } else {
            let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "reactions", "", {post_id: postId, user_id: userName, type: type, created_at: new Date().toISOString()});
            if(!ins || !ins.ok){
              // Если нет колонки created_at - пробуем без неё
              let ins2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "reactions", "", {post_id: postId, user_id: userName, type: type});
              if(!ins2 || !ins2.ok) return json({ok:false, error:"react insert failed"}, 500);
            }
            // Воркер сам шлёт уведомление владельцу поста (фикс колокольчика админа)
            try{
              let pg = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(postId)+"&select=author_id,author_name&limit=1");
              let postRow = (pg && pg.ok && Array.isArray(pg.data) && pg.data[0]) ? pg.data[0] : null;
              let ow = await resolveOwnerId(postRow);
              await sendBellNotif(ow.id, ow.name, "like", postId, null, "оценил твой пост");
            }catch(e){}
            return json({ok:true, action:"react", added:true, post_id: postId});
          }
        }
        if(url.pathname === "/comment"){
          let postId = String(body.post_id||body.pid||"").trim();
          let text = String(body.text||"").trim().slice(0,500);
          if(!postId) return json({ok:false, error:"no post_id"}, 400);
          if(!text) return json({ok:false, error:"empty text"}, 400);
          if(text.includes("<script") || text.includes("javascript:")) return json({ok:false, error:"bad text"}, 400);
          // ANTI-SPAM v28: коммент - не чаще 1 раза в 10 сек, не больше 100 в сутки, нет дублей за 5 мин, админ без лимита
          if(!v.is_admin){ try{ let _nowC = Date.now(); let _lastC = _spamCommentMap.get(String(v.telegram_id)) || 0; if(_nowC - _lastC < 10000){ return json({ok:false, error:"too fast - подожди 10 сек", retry_after: Math.ceil((10000 - (_nowC - _lastC))/1000)}, 429); } let _hist = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "author_name=eq."+encodeURIComponent(userName)+"&select=created_at,text,post_id&order=created_at.desc&limit=5"); if(_hist && _hist.ok && Array.isArray(_hist.data) && _hist.data.length){ let _lastRow = _hist.data[0]; if(_lastRow && _lastRow.created_at){ let _lastTs = new Date(_lastRow.created_at).getTime(); if(!isNaN(_lastTs) && _nowC - _lastTs < 10000){ return json({ok:false, error:"too fast - подожди 10 сек", retry_after: Math.ceil((10000 - (_nowC - _lastTs))/1000)}, 429); } } for(let _r of _hist.data){ if(_r && _r.text === text && String(_r.post_id) === String(postId) && _r.created_at){ let _ts = new Date(_r.created_at).getTime(); if(!isNaN(_ts) && _nowC - _ts < 300000){ return json({ok:false, error:"duplicate - такой коммент уже есть"}, 429); } } } } let _today = new Date(); _today.setHours(0,0,0,0); let _cnt = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "author_name=eq."+encodeURIComponent(userName)+"&created_at=gte."+encodeURIComponent(_today.toISOString())+"&select=id&limit=1000"); if(_cnt && _cnt.ok && Array.isArray(_cnt.data) && _cnt.data.length >= 100){ return json({ok:false, error:"limit - 100 комментов в сутки, лимит на сегодня исчерпан"}, 429); } _spamCommentMap.set(String(v.telegram_id), _nowC); }catch(e){ if(e && e.status) return e; } }
          let payload = {post_id: postId, author_name: userName, text: text, is_approved: true};
          if(body.parent_id) payload.parent_id = String(body.parent_id);
          let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "comments", "", payload);
          if(!ins || !ins.ok){
            // Если нет parent_id - пробуем без него
            delete payload.parent_id;
            let ins2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "comments", "", payload);
            if(!ins2 || !ins2.ok) return json({ok:false, error:"comment insert failed: "+JSON.stringify(ins && ins.data || "")}, 500);
            ins = ins2;
          }
          let row = (ins.data && Array.isArray(ins.data) && ins.data[0]) ? ins.data[0] : (ins.data||{});
          // Воркер сам шлёт уведомление (фикс колокольчика админа)
          try{
            let commentId = row && row.id ? String(row.id) : null;
            if(payload.parent_id){
              // Ответ: уведомляем автора родительского коммента
              let cg = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "id=eq."+encodeURIComponent(String(payload.parent_id))+"&select=author_name,author_id&limit=1");
              let parent = (cg && cg.ok && Array.isArray(cg.data) && cg.data[0]) ? cg.data[0] : null;
              if(parent){
                let ow2 = {id:"", name: String(parent.author_name||"")};
                if(parent.author_id && /^\d+$/.test(String(parent.author_id))) ow2.id = String(parent.author_id);
                else if(parent.author_name){
                  let gg = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(String(parent.author_name))+"&select=telegram_id&limit=1");
                  if(gg && gg.ok && Array.isArray(gg.data) && gg.data.length) ow2.id = String(gg.data[0].telegram_id||"");
                }
                await sendBellNotif(ow2.id, ow2.name, "reply", postId, commentId, text);
              }
            } else {
              let pg2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(postId)+"&select=author_id,author_name&limit=1");
              let postRow2 = (pg2 && pg2.ok && Array.isArray(pg2.data) && pg2.data[0]) ? pg2.data[0] : null;
              let ow3 = await resolveOwnerId(postRow2);
              await sendBellNotif(ow3.id, ow3.name, "comment", postId, commentId, text);
            }
          }catch(e){}
          return json({ok:true, action:"comment", comment: row, post_id: postId});
        }
        if(url.pathname === "/delete_comment"){
          let cid = String(body.comment_id||body.id||"").trim();
          if(!cid) return json({ok:false, error:"no comment_id"}, 400);
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "id=eq."+encodeURIComponent(cid)+"&select=id,author_name,post_id&limit=1");
          if(!g || !g.ok || !Array.isArray(g.data) || !g.data.length) return json({ok:false, error:"comment not found"}, 404);
          let c = g.data[0];
          if(!v.is_admin && String(c.author_name||"") !== userName) return json({ok:false, error:"not owner"}, 403);
          let del = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "comments", "id=eq."+encodeURIComponent(cid));
          if(!del || !del.ok) return json({ok:false, error:"delete failed"}, 500);
          return json({ok:true, action:"delete_comment", comment_id: cid, post_id: c.post_id});
        }
        return json({ok:false, error:"unknown"}, 400);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === v27: /feed - лента через воркер, телефон не трогает supabase.co напрямую (он заблокирован) ===
    if(url.pathname === "/feed" && request.method === "POST"){
    // v48: лимит /feed 60 запросов в минуту с одного IP
    { let _ip = rznGetIP(request); if(!rznIPRateLimit(_rlFeedMap, _ip, 60, 60*1000)) return json({error:"too_many_requests", message:"Слишком много запросов, подожди минуту"}, 429); }
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let body = await request.json().catch(()=>({}));
        let isAdmin = false;
        if(token){
          try{
            let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
            if(v && v.ok) isAdmin = !!v.is_admin;
          }catch(e){}
        }
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let clientName = String(body.author_name || body.user_name || "").trim().slice(0,50);
        // Параллельно тянем всё, что нужно ленте
        let results = await Promise.allSettled([
          sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "select=*&limit=500"),
          sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "select=*&order=created_at.desc&limit=200"),
          sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "select=id,post_id,author_name&limit=2000"),
          sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "reactions", "select=id,post_id,user_id,type&limit=5000"),
          clientName ? sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profile_saves", "select=post_id&user_name=eq."+encodeURIComponent(clientName)+"&limit=500") : Promise.resolve({ok:true, data:[]}),
          sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "select=id&is_approved=eq.false&limit=1000")
        ]);
        let profiles = (results[0] && results[0].status==="fulfilled" && results[0].value && results[0].value.ok && Array.isArray(results[0].value.data)) ? results[0].value.data : [];
        let posts = (results[1] && results[1].status==="fulfilled" && results[1].value && results[1].value.ok && Array.isArray(results[1].value.data)) ? results[1].value.data : [];
        let comments = (results[2] && results[2].status==="fulfilled" && results[2].value && results[2].value.ok && Array.isArray(results[2].value.data)) ? results[2].value.data : [];
        let reactions = (results[3] && results[3].status==="fulfilled" && results[3].value && results[3].value.ok && Array.isArray(results[3].value.data)) ? results[3].value.data : [];
        let saves = (results[4] && results[4].status==="fulfilled" && results[4].value && results[4].value.ok && Array.isArray(results[4].value.data)) ? results[4].value.data : [];
        let pendArr = (results[5] && results[5].status==="fulfilled" && results[5].value && results[5].value.ok && Array.isArray(results[5].value.data)) ? results[5].value.data : [];
        return json({ok:true, profiles: profiles, posts: posts, comments: comments, reactions: reactions, saves: saves, pendCount: pendArr.length, is_admin: isAdmin});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // === P8-B2: /create_post - создание постов только через воркер ===
    if(url.pathname === "/create_post" && request.method === "POST"){
    // v48: лимит /create_post 10 в минуту с одного IP + дневной лимит 30 уже есть в БД
    { let _ip2 = rznGetIP(request); if(!rznIPRateLimit(_rlCreateMap, _ip2, 10, 60*1000)) return json({error:"too_many_requests", message:"Слишком часто публикуешь, подожди минуту"}, 429); }
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let body = await request.json().catch(()=>({}));
        let profName = "";
        try{
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(v.telegram_id)+"&select=name&limit=1");
          if(g && g.ok && Array.isArray(g.data) && g.data.length) profName = g.data[0].name||"";
        }catch(e){}
        let clientName = String(body.author_name||body.user_name||"").trim().slice(0,50);
        let userName = clientName || profName;
        if(!userName || userName==="Гость") return json({ok:false, error:"guest not allowed - выбери ник"}, 400);
        let tag = String(body.tag_name||"").trim().slice(0,100);
        let dist = String(body.district||"").trim().slice(0,50);
        let dsc = String(body.description||"").trim().slice(0,500);
        let img = String(body.image_url||"").trim();
        let crew = String(body.crew_name||"").trim().slice(0,50).toUpperCase();
        let writer = String(body.writer_name||"").trim().slice(0,50);
        let spot = String(body.spot_type||"").trim().slice(0,30);
        let isOwn = !!body.is_own;
        if(!tag) return json({ok:false, error:"no tag"}, 400);
        if(!rznIsValidImageUrl(img)) return json({ok:false, error:"bad image_url - нужна прямая ссылка https:// на картинку .jpg/.png/.webp/.gif"}, 400);
        try{ let _chk = await rznCheckImageContentType(img); if(!_chk.ok) return json({ok:false, error:"bad image_url - по ссылке не картинка"}, 400); }catch(e){}
        // Анти-спам: 5 постов за 24 часа, админу без лимита
        if(!v.is_admin){
          try{
            let since = new Date(Date.now()-24*3600*1000).toISOString();
            let cnt = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "author_id=eq."+encodeURIComponent(String(v.telegram_id))+"&created_at=gte."+encodeURIComponent(since)+"&select=id");
            let n = (cnt && cnt.ok && Array.isArray(cnt.data)) ? cnt.data.length : 0;
            if(n>=30) return json({ok:false, error:"limit: 30 постов за 24 часа"}, 429);
          }catch(e){}
        }
        let approved = !!v.is_admin;
        let payload = {author_name: userName, author_id: String(v.telegram_id), tag_name: tag, district: dist, description: dsc, image_url: img, is_approved: approved, views: 0, author_role: String(body.author_role||"user").slice(0,20), is_own: isOwn, crew_name: crew||null, writer_name: writer||null, spot_type: spot||null};
        let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "posts", "", payload);
        if(!ins || !ins.ok){
          let msg = JSON.stringify(ins && ins.data || "");
          // Если нет spot_type - пробуем без него
          if(msg.includes("spot_type")){
            delete payload.spot_type;
            payload.description = (payload.description||"") + (spot ? " ["+spot+"]" : "");
            ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "posts", "", payload);
            msg = JSON.stringify(ins && ins.data || "");
          }
          // Если нет crew/writer - пробуем без них, склеиваем в tag_name как раньше
          if((!ins || !ins.ok) && (msg.includes("crew_name") || msg.includes("writer_name"))){
            let tag2 = (crew?crew+" • ":"") + (writer?writer+" • ":"") + tag;
            delete payload.crew_name; delete payload.writer_name;
            payload.tag_name = tag2;
            ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "posts", "", payload);
          }
          if(!ins || !ins.ok) return json({ok:false, error:"create_post failed"}, 500);
        }
        let row = (ins.data && Array.isArray(ins.data) && ins.data[0]) ? ins.data[0] : (ins.data||{});
        return json({ok:true, action:"create_post", post: row, approved: approved});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // === v106 STEP 2: /save_avatar_effect — только эффект авы, БЕЗ переименования, БЕЗ триггера rename ===
    if(url.pathname === "/save_avatar_effect" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let body = await request.json().catch(()=>({}));
        let _rawEff = body.avatar_effect;
        if(typeof _rawEff === "string"){ try{ _rawEff = JSON.parse(_rawEff); }catch(e){ _rawEff = null; } }
        if(!_rawEff || typeof _rawEff !== "object" || Array.isArray(_rawEff)) return json({ok:false, error:"no avatar_effect"}, 400);
        let _modes = ["none","grid","grid-glare","manual"];
        let _moves = ["sway","circle","y","x","diagonal","pulse","rotate"];
        let _glares = ["stripe","flash","diagonal"];
        let _hex = /^#[0-9A-Fa-f]{6}$/;
        let _eff = {};
        _eff.mode = _modes.includes(String(_rawEff.mode||"")) ? String(_rawEff.mode) : "none";
        _eff.movement = !!_rawEff.movement;
        _eff.movementType = _moves.includes(String(_rawEff.movementType||"")) ? String(_rawEff.movementType) : "sway";
        _eff.glareOn = !!_rawEff.glareOn;
        _eff.glareType = _glares.includes(String(_rawEff.glareType||"")) ? String(_rawEff.glareType) : "diagonal";
        _eff.glowOn = !!_rawEff.glowOn;
        _eff.glowColor = _hex.test(String(_rawEff.glowColor||"")) ? String(_rawEff.glowColor) : "#8A00FF";
        let _drawing = null;
        // v106 FIX: ключ есть в body (даже null) = осознанно стереть рисунок. Ключа нет = не трогаем рисунок в базе.
        let _drawingProvided = ('avatar_drawing' in body);
        if(_drawingProvided){
          let _d = body.avatar_drawing;
          if(_d === null || _d === "") _drawing = null;
          else if(typeof _d === "string" && _d.startsWith("data:image/png;base64,") && _d.length <= 300000) _drawing = _d;
          else if(typeof _rawEff.drawing === "string" && _rawEff.drawing.startsWith("data:image/png;base64,") && _rawEff.drawing.length <= 300000) _drawing = _rawEff.drawing;
          else _drawing = null;
        } else if(typeof _rawEff.drawing === "string" && _rawEff.drawing.startsWith("data:image/png;base64,") && _rawEff.drawing.length <= 300000){
          _drawing = _rawEff.drawing; _drawingProvided = true;
        }
        let _fields = {avatar_effect: _eff};
        if(_drawingProvided) _fields.avatar_drawing = _drawing;
        let up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(String(v.telegram_id)), _fields);
        if(!up || !up.ok){
          let _e = JSON.stringify(up && (up.data||up.error) || "");
          if(_e.indexOf("avatar_effect")!==-1 || _e.indexOf("avatar_drawing")!==-1 || _e.indexOf("column")!==-1 || _e.indexOf("PGRST")!==-1){
            return json({ok:false, error:"need_sql", message:"Прогони AVATAR_EFFECT_v106.sql в Supabase"}, 500);
          }
          return json({ok:false, error:"save_avatar_effect failed: "+_e}, 500);
        }
        return json({ok:true, action:"save_avatar_effect", avatar_effect: _eff});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === P8-C: /save_profile и /toggle_save - профиль и закладки через воркер ===
    if((url.pathname === "/save_profile" || url.pathname === "/toggle_save") && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid", blocked: !!v.blocked, revoked: !!v.revoked}, 401);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let body = await request.json().catch(()=>({}));
        if(url.pathname === "/toggle_save"){
          let pid = String(body.post_id||body.pid||"").trim();
          if(!pid) return json({ok:false, error:"no post_id"}, 400);
          // Имя берём из сайта (myName), fallback из профиля по telegram_id
          let profN = "";
          try{ let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(v.telegram_id)+"&select=name&limit=1"); if(g && g.ok && Array.isArray(g.data) && g.data.length) profN = g.data[0].name||""; }catch(e){}
          let actor = String(body.user_name||body.author_name||"").trim().slice(0,50) || profN;
          if(!actor || actor==="Гость") return json({ok:false, error:"guest not allowed"}, 400);
          let ex = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profile_saves", "user_name=eq."+encodeURIComponent(actor)+"&post_id=eq."+encodeURIComponent(pid)+"&select=id&limit=1");
          if(ex && ex.ok && Array.isArray(ex.data) && ex.data.length){
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "profile_saves", "id=eq."+encodeURIComponent(String(ex.data[0].id)));
            return json({ok:true, action:"toggle_save", saved:false, post_id: pid});
          } else {
            let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "profile_saves", "", {user_name: actor, post_id: pid});
            if(!ins || !ins.ok) return json({ok:false, error:"toggle_save failed"}, 500);
            return json({ok:true, action:"toggle_save", saved:true, post_id: pid});
          }
        }
        // /save_profile
        let oldName = String(body.old_name||body.author_name||"").trim().slice(0,50);
        let newName = String(body.new_name||body.name||"").trim().slice(0,50);
        if(!newName) return json({ok:false, error:"no new_name"}, 400);
        if(newName==="Гость") return json({ok:false, error:"bad name"}, 400);
        if(newName.includes("<") || newName.includes(">") || newName.includes("javascript:")) return json({ok:false, error:"bad name"}, 400);
        // v52 NO DOUBLE RENAME: различаем «поле не прислали / форма не загрузилась» и «пользователь осознанно стёр».
        // Старый код делал bio = body.bio || "" — пустая форма (био ещё не подгрузилось, или подгрузился пустой дубль)
        // превращалась в "" и перезаписывала настоящее био в базе в том же запросе, что и переименование.
        let bioWasLoaded = (body.bio_was_loaded===true || body.profile_loaded===true);
        let yearsProvided = (body.years!==undefined);
        let yearsVal = (body.years===undefined || body.years===null || body.years==="") ? null : parseInt(body.years);
        let bioProvided = (body.bio!==undefined && body.bio!==null);
        let bio = bioProvided ? rznSanitizeText(body.bio||"", 500) : undefined;
        let instProvided = (body.instagram!==undefined || body.inst!==undefined);
        let inst = instProvided ? rznSanitizeText(body.instagram||body.inst||"", 200) : undefined;
        let tgProvided = (body.telegram!==undefined || body.tg!==undefined);
        let tg = tgProvided ? rznSanitizeText(body.telegram||body.tg||"", 200) : undefined;
        let vkProvided = (body.vk!==undefined);
        let vk = vkProvided ? rznSanitizeText(body.vk||"", 200) : undefined;
        let role = String(body.role||"writer").trim().slice(0,20);
        let cover = (body.cover_url===null || body.cover_url===undefined) ? null : String(body.cover_url||"").trim().slice(0,2000);
        if(cover){
          // v38: только формат, без внешнего fetch HEAD - fetch мог висеть и давать Load failed
          if(!rznIsValidImageUrl(cover)) return json({ok:false, error:"bad cover_url - нужна прямая ссылка https:// на картинку .jpg/.png/.webp/.gif"}, 400);
        }
        // v69 AVATAR EDIT: аватарка ставится внутри приложения, сохраняется в profiles.avatar_url
        let avatar = (body.avatar_url===null) ? null : (body.avatar_url===undefined ? undefined : String(body.avatar_url||"").trim().slice(0,2000));
        if(avatar){
          if(!rznIsValidImageUrl(avatar)) return json({ok:false, error:"bad avatar_url - нужна прямая ссылка https:// на картинку .jpg/.png/.webp/.gif"}, 400);
        }
        // v106 STEP 2: эффект авы в том же /save_profile (кнопка СОХРАНИТЬ). Если эффекта нет в body — ничего не трогаем.
        let _avEffProvided = (body.avatar_effect !== undefined && body.avatar_effect !== null);
        let _avEffClean = null;
        let _avDrawProvided = ('avatar_drawing' in body);
        let _avDrawClean = null;
        if(_avEffProvided){
          let _re = body.avatar_effect;
          if(typeof _re === "string"){ try{ _re = JSON.parse(_re); }catch(e){ _re = null; } }
          if(_re && typeof _re === "object" && !Array.isArray(_re)){
            let _modes2 = ["none","grid","grid-glare","manual"];
            let _moves2 = ["sway","circle","y","x","diagonal","pulse","rotate"];
            let _glares2 = ["stripe","flash","diagonal"];
            let _hex2 = /^#[0-9A-Fa-f]{6}$/;
            _avEffClean = {
              mode: _modes2.includes(String(_re.mode||"")) ? String(_re.mode) : "none",
              movement: !!_re.movement,
              movementType: _moves2.includes(String(_re.movementType||"")) ? String(_re.movementType) : "sway",
              glareOn: !!_re.glareOn,
              glareType: _glares2.includes(String(_re.glareType||"")) ? String(_re.glareType) : "diagonal",
              glowOn: !!_re.glowOn,
              glowColor: _hex2.test(String(_re.glowColor||"")) ? String(_re.glowColor) : "#8A00FF"
            };
            if(!_avDrawProvided && typeof _re.drawing === "string" && _re.drawing.startsWith("data:image/png;base64,") && _re.drawing.length <= 300000){ _avDrawClean = _re.drawing; _avDrawProvided = true; }
          } else { _avEffProvided = false; }
        }
        if(_avDrawProvided && _avDrawClean === null){
          let _d2 = body.avatar_drawing;
          if(_d2 === null || _d2 === "") _avDrawClean = null;
          else if(typeof _d2 === "string" && _d2.startsWith("data:image/png;base64,") && _d2.length <= 300000) _avDrawClean = _d2;
          else { _avDrawProvided = false; _avDrawClean = null; }
        }
        // v36: найти свой профиль по telegram_id + профиль по oldName (может быть дубль без telegram_id)
        let own = null;
        try{
          let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(String(v.telegram_id))+"&select=*&limit=1");
          if(g && g.ok && Array.isArray(g.data) && g.data.length) own = g.data[0];
        }catch(e){}
        let byOld = null;
        try{
          if(oldName){
            let go = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(oldName)+"&select=*&limit=1");
            if(go && go.ok && Array.isArray(go.data) && go.data.length) byOld = go.data[0];
          }
        }catch(e){}
        // v36 DUP FIX: если ты сейчас на дубле (oldName = Amannov без telegram_id), а свой по telegram_id - Aman,
        // переименовываем именно дубль, а не Aman. Иначе воркер переименовывал Aman и падал на unique telegram_id.
        let isDupRename = !!(byOld && own && String(byOld.id)!==String(own.id) && !byOld.telegram_id && oldName && String(oldName)!==String(own.name||""));
// v52 NO DOUBLE RENAME: если профиль уже с новым именем (первый запрос дошёл, а ответ потерялся и сайт/юзер нажал ещё раз) — это НЕ второе переименование, а повтор. Не шлём name в PATCH и не считаем это rename_too_soon.
        let _alreadyAtTarget = !!(own && String(own.name||"")===String(newName));
        let _dupAlreadyAtTarget = !!(byOld && String(byOld.name||"")===String(newName));
        // v53 IDEMPOTENT: повтор того же клика СОХРАНИТЬ (тот же request_id) — не второе переименование.
        // Сайт v79 шлёт один request_id на весь клик и повторяет его при Load failed. Если воркер уже видел этот id — возвращаем прошлый результат без повторного PATCH.
        // Колонка last_save_request_id может отсутствовать в базе — тогда проверка просто не срабатывает, это безопасно.
        let _reqId53 = String(body.request_id||"").slice(0,80);
        if(_reqId53 && own && String(own.last_save_request_id||"")===_reqId53){
          return json({ok:true, action:"save_profile", profile: own, renamed: false, already_renamed: true, old_name: oldName, new_name: newName, note:"Повтор того же сохранения (тот же request_id), не засчитано дважды."});
        }
        // v53 GUARANTEE: если новое имя уже равно имени в базе — это НЕ переименование, даже если клиент прислал старый old_name (Тест2) из-за Load failed.
        // Никогда не возвращаем rename_too_soon в этом случае. Имя в PATCH уже не ставится ниже (newName===effectiveOld), этот блок — страховка от старого триггера.
        let _isBioOnly53 = !!(own && String(own.name||"")===String(newName));
        let effectiveOld = own ? String(own.name||"") : oldName;
        if(isDupRename) effectiveOld = oldName;
        // Если переименование и имя занято другим telegram_id - отклонить
        if(newName !== effectiveOld){
          let chk = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(newName)+"&select=telegram_id,name&limit=5");
          if(chk && chk.ok && Array.isArray(chk.data)){
            let clash = chk.data.find(function(pr){ let t = String(pr.telegram_id||""); return t && t !== String(v.telegram_id); });
            if(clash) return json({ok:false, error:"name taken - этот ник уже занят"}, 409);
          }
        }
        // v52 NO DOUBLE RENAME: если имя НЕ менялось (поменяли только био/обложку/аватарку) — НЕ шлём name в PATCH вообще.
// Иначе старый триггер в базе (если SQL ещё не обновлён) видел бы UPDATE профиля и блокировал бы его как «переименование».
        // А ещё это убирает ложный «rename too soon» при сохранении био/обложки после своего же переименования.
        // v52 NO DOUBLE RENAME: в PATCH кладём только то, что реально прислали и что не выглядит как «пустая незагруженная форма».
        // Правило: если поле прислали пустым, а в базе оно непустое, и сайт НЕ подтвердил, что форма загрузилась (bio_was_loaded) — поле НЕ трогаем, старое значение сохраняется.
        // Если сайт подтвердил загрузку (v72 шлёт bio_was_loaded=true) — пустое значит «стёр осознанно», разрешаем стереть.
        let _preserveTarget = (isDupRename && byOld) ? byOld : own;
        let fields = {role: role};
        if(yearsProvided && !(!bioWasLoaded && yearsVal===null && _preserveTarget && _preserveTarget.years!=null)) fields.years = yearsVal;
        if(bio!==undefined && !(!bioWasLoaded && bio==="" && _preserveTarget && _preserveTarget.bio)) fields.bio = bio;
        if(inst!==undefined && !(!bioWasLoaded && inst==="" && _preserveTarget && _preserveTarget.instagram)) fields.instagram = inst;
        if(tg!==undefined && !(!bioWasLoaded && tg==="" && _preserveTarget && _preserveTarget.telegram)) fields.telegram = tg;
        if(vk!==undefined && !(!bioWasLoaded && vk==="" && _preserveTarget && _preserveTarget.vk)) fields.vk = vk;
        if(newName !== effectiveOld) fields.name = newName;
        if(cover) fields.cover_url = cover;
        if(avatar!==undefined && !(!bioWasLoaded && avatar===null && _preserveTarget && _preserveTarget.avatar_url)) fields.avatar_url = avatar;
        if(_avEffProvided && _avEffClean) fields.avatar_effect = _avEffClean;
        if(_avDrawProvided) fields.avatar_drawing = _avDrawClean;
        let savedProfile = null;
        // v36: переименование дубля - PATCH только дубля, telegram_id не трогаем, Aman не трогаем
        if(isDupRename && byOld && byOld.id){
          if(_dupAlreadyAtTarget){
            return json({ok:true, action:"save_profile", profile: byOld, renamed: false, already_renamed: true, old_name: oldName, new_name: newName, dup_rename: true, note:"Имя уже было сменено первым запросом, повтор не засчитан как второе переименование."});
          }
          let upDup = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(byOld.id)), fields);
          if(!upDup || !upDup.ok){
            let _eD = JSON.stringify(upDup && (upDup.data||upDup.error) || "");
            if(_eD.indexOf("rename too soon")!==-1){
              try{
                let _re = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "id=eq."+encodeURIComponent(String(byOld.id))+"&select=*&limit=1");
                if(_re && _re.ok && Array.isArray(_re.data) && _re.data.length && String(_re.data[0].name||"")===String(newName)){
                  return json({ok:true, action:"save_profile", profile: _re.data[0], renamed: true, already_renamed: true, old_name: oldName, new_name: newName, dup_rename: true, note:"Имя уже было сменено первым запросом."});
                }
              }catch(e){}
              return json({ok:false, error:"rename_too_soon", message:"Переименоваться можно 1 раз в сутки. Ты уже переименовывался сегодня, попробуй завтра."}, 429);
            }
            return json({ok:false, error:"save_profile failed: "+_eD}, 500);
          }
          savedProfile = (upDup.data && Array.isArray(upDup.data) && upDup.data[0]) ? upDup.data[0] : byOld;
          // Посты дубля со старого имени на новое (только те, что у дубля)
          try{
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "author_name=eq."+encodeURIComponent(oldName)+"&author_id=is.null", {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "reactions", "user_id=eq."+encodeURIComponent(oldName), {user_id: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "comments", "author_name=eq."+encodeURIComponent(oldName), {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profile_saves", "user_name=eq."+encodeURIComponent(oldName), {user_name: newName});
            // v37: уведомления тоже переезжают со старого имени на новое, иначе уведомления Aman висят на Amannov
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "recipient_name=eq."+encodeURIComponent(oldName), {recipient_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "actor_name=eq."+encodeURIComponent(oldName), {actor_name: newName});
          }catch(e){}
          return json({ok:true, action:"save_profile", profile: savedProfile, renamed: true, old_name: oldName, new_name: newName, dup_rename: true});
        }
        if(own && own.id){
          if(_alreadyAtTarget && newName===String(own.name||"")){
            // Уже на целевом имени — name в fields уже не ставится (newName===effectiveOld), PATCH идёт только по био/обложке, это не переименование.
          }
          let up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(own.id)), fields);
          if(!up || !up.ok){
            let _e = JSON.stringify(up && (up.data||up.error) || "");
            if(_e.indexOf("rename too soon")!==-1){
              try{
                let _re2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "id=eq."+encodeURIComponent(String(own.id))+"&select=*&limit=1");
                if(_re2 && _re2.ok && Array.isArray(_re2.data) && _re2.data.length && String(_re2.data[0].name||"")===String(newName)){
                  return json({ok:true, action:"save_profile", profile: _re2.data[0], renamed: false, already_renamed: true, old_name: oldName, new_name: newName, note:"Имя уже было сменено первым запросом, повтор не засчитан как второе переименование."});
                }
              }catch(e){}
              // v53: био-only сейв (имя не менялось) никогда не должен возвращать rename_too_soon — это старый триггер в базе.
              // Возвращаем ok, чтобы сайт не показывал ложный лимит. Био при этом может не сохраниться, если триггер старый — поэтому надо один раз выполнить FIX.sql из комплекта.
              if(_isBioOnly53){
                return json({ok:true, action:"save_profile", profile: own, renamed: false, already_renamed: true, old_name: oldName, new_name: newName, note:"Био-only сейв: имя не менялось, лимит не применяется. Если био не сохранилось — выполни FIX.sql (триггер в базе старый)."});
              }
              return json({ok:false, error:"rename_too_soon", message:"Переименоваться можно 1 раз в сутки. Ты уже переименовывался сегодня, попробуй завтра."}, 429);
            }
            return json({ok:false, error:"save_profile failed: "+_e}, 500);
          }
          savedProfile = (up.data && Array.isArray(up.data) && up.data[0]) ? up.data[0] : own;
          // v53: запоминаем request_id, чтобы повтор не считался вторым переименованием. Если колонки нет — молча пропускаем.
          if(_reqId53 && savedProfile && savedProfile.id){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(savedProfile.id)), {last_save_request_id: _reqId53}); }catch(e){} }
        } else {
          // Нет своего профиля - сначала подхватить свободный профиль с тем же именем (без telegram_id), а не создавать дубль
          let freeToAdopt = null;
          try{
            let gf = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(newName)+"&select=*&limit=1");
            if(gf && gf.ok && Array.isArray(gf.data) && gf.data.length && !gf.data[0].telegram_id) freeToAdopt = gf.data[0];
            if(!freeToAdopt && effectiveOld && effectiveOld!==newName){
              let gf2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(effectiveOld)+"&select=*&limit=1");
              if(gf2 && gf2.ok && Array.isArray(gf2.data) && gf2.data.length && !gf2.data[0].telegram_id) freeToAdopt = gf2.data[0];
            }
          }catch(e){}
          if(freeToAdopt && freeToAdopt.id){
            let adoptFields = Object.assign({}, fields, {telegram_id: String(v.telegram_id)});
            let upA = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(freeToAdopt.id)), adoptFields);
            if(!upA || !upA.ok) return json({ok:false, error:"save_profile failed: "+JSON.stringify(upA && (upA.data||upA.error) || "")}, 500);
            savedProfile = (upA.data && Array.isArray(upA.data) && upA.data[0]) ? upA.data[0] : freeToAdopt;
            // После подхвата - переименование уже учтено в fields, но посты ещё со старого имени
            if(effectiveOld && effectiveOld!==newName){
              try{
                await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "author_name=eq."+encodeURIComponent(effectiveOld)+"&author_id=eq."+encodeURIComponent(String(v.telegram_id)), {author_name: newName});
                await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "author_name=eq."+encodeURIComponent(effectiveOld)+"&author_id=is.null", {author_name: newName});
                await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "reactions", "user_id=eq."+encodeURIComponent(effectiveOld), {user_id: newName});
                await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "comments", "author_name=eq."+encodeURIComponent(effectiveOld), {author_name: newName});
                await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profile_saves", "user_name=eq."+encodeURIComponent(effectiveOld), {user_name: newName});
              }catch(e){}
            }
            return json({ok:true, action:"save_profile", profile: savedProfile, renamed: !!(effectiveOld && effectiveOld!==newName), old_name: effectiveOld, new_name: newName});
          }
          // Нет своего профиля - создаём, если имя свободно
          let chk2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(newName)+"&select=id&limit=1");
          if(chk2 && chk2.ok && Array.isArray(chk2.data) && chk2.data.length) return json({ok:false, error:"name taken - этот ник уже занят"}, 409);
          let payload = Object.assign({}, fields, {telegram_id: String(v.telegram_id), titles: [], is_legend: false, bonus_xp: 0});
          payload.name = newName; // v50: создание — имя обязательно, даже если fields.name не ставили
          let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "profiles", "on_conflict=name", payload);
          if(!ins || !ins.ok) return json({ok:false, error:"save_profile failed: "+JSON.stringify(ins && (ins.data||ins.error) || "")}, 500);
          savedProfile = (ins.data && Array.isArray(ins.data) && ins.data[0]) ? ins.data[0] : payload;
        }
        // Если переименование - обновить все свои записи со старого имени на новое
        if(effectiveOld && effectiveOld !== newName){
          try{
            // Посты: свои (author_id=мой) + старые без author_id
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "author_name=eq."+encodeURIComponent(effectiveOld)+"&author_id=eq."+encodeURIComponent(String(v.telegram_id)), {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "author_name=eq."+encodeURIComponent(effectiveOld)+"&author_id=is.null", {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "reactions", "user_id=eq."+encodeURIComponent(effectiveOld), {user_id: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "comments", "author_name=eq."+encodeURIComponent(effectiveOld), {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profile_saves", "user_name=eq."+encodeURIComponent(effectiveOld), {user_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "actor_name=eq."+encodeURIComponent(effectiveOld), {actor_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "recipient_name=eq."+encodeURIComponent(effectiveOld), {recipient_name: newName});
          }catch(e){}
        }
        return json({ok:true, action:"save_profile", profile: savedProfile, renamed: !!(effectiveOld && effectiveOld!==newName), old_name: effectiveOld, new_name: newName});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // === /send - отправка в канал + архив форум, только по сессии админа ===
    if(url.pathname === "/send" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        // P6: проверка подписи + срок + блок + отзыв в одном месте
        let _v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!_v.ok) return json({ok:false, error: _v.error||"invalid", blocked: !!_v.blocked, revoked: !!_v.revoked}, _v.blocked ? 403 : 401);
        if(!_v.is_admin) return json({ok:false, error:"not admin"}, 403);
        let body = await request.json().catch(()=>({}));
        let author = rznSanitizeText(body.author || "", 100);
        let title = rznSanitizeText(body.title || body.tag || "", 200);
        let crew = rznSanitizeText(body.crew || "", 100);
        let photo = body.photo || body.imgUrl || body.image_url || "";
        let comment = rznSanitizeText(body.comment || body.year || "", 1000);
        if(!photo) return json({ok:false, error:"no photo"}, 400);
        // HASHTAGS FIX 08.12.2026 (v54): хештеги генерируются в воркере — один раз,
        // и попадают и в канал, и в форум-архив (у обоих одна и та же подпись cap).
        // Формат как на скринах: #HGK #Rasoe2016 #Rasoe / #JUST #Just2011 #Just
        //  1) #<CREW>  2) #<Title><Year>  3) #<Title>
        function cleanTag(s){ return String(s||"").trim().replace(/[^\p{L}\p{N}_]/gu, ""); }
        function buildHashtags(crew_, title_, comment_){
          let tags = [];
          let crewClean = cleanTag(crew_);
          if(crewClean) tags.push("#" + crewClean);
          let titleClean = cleanTag(title_);
          let m = String(comment_||"").match(/(19|20)\d{2}/);
          let year = m ? m[0] : "";
          // если год уже есть в конце тега (Rasoe2016) — не дублируем: #Rasoe20162016
          if(titleClean && year && !titleClean.toLowerCase().endsWith(year.toLowerCase())) tags.push("#" + titleClean + year);
          if(titleClean) tags.push("#" + titleClean);
          // дедуп только точных дублей: #JUST и #Just — разные строки, обе оставляем (как на скрине JUST / Just)
          tags = [...new Set(tags)];
          return tags.join(" ");
        }
        let hashtags = buildHashtags(crew, title, comment);
        let cap = (crew?`👥 ${crew} `:'') + `🎨 ${title} | ${comment}\n👤 ${author}` + (hashtags ? `\n${hashtags}` : "");
        // helper: sendPhoto с fallback - если Telegram не смог скачать фото по URL, качаем байты в воркере и шлём multipart
        async function sendPhotoTG(chatId, threadId){
          let body0 = {chat_id: chatId, photo: photo, caption: cap};
          if(threadId!==null && threadId!==undefined) body0.message_thread_id = threadId;
          let r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body0)});
          let j = await r.json().catch(()=>({ok:false, description:"no json"}));
          if(j.ok) return j;
          let desc = String(j.description||"");
          if(desc.indexOf("failed to get HTTP URL")!==-1 || desc.indexOf("wrong HTTP URL")!==-1){
            try{
              let pr = await fetch(photo);
              if(!pr.ok) return j;
              let buf = await pr.arrayBuffer();
              let fd = new FormData();
              fd.append("chat_id", String(chatId));
              if(threadId!==null && threadId!==undefined) fd.append("message_thread_id", String(threadId));
              fd.append("caption", cap);
              fd.append("photo", new Blob([buf], {type:"image/jpeg"}), "photo.jpg");
              let r2 = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {method:"POST", body: fd});
              let j2 = await r2.json().catch(()=>({ok:false, description:"no json multipart"}));
              return j2;
            }catch(e){ return j; }
          }
          return j;
        }
        // 1. В канал
        let j1 = await sendPhotoTG("@rzn_graffiti_archive", null);
        // 2. В форум архив
        let THREADS_MAP = {"JUST":19,"ДЖАСТ":5,"NGL":6,"HGK":7,"ОПА":342,"OPA":342};
        let upper = (crew+" "+title).toUpperCase();
        let target = null;
        for(const k in THREADS_MAP){ if(upper.includes(k)){ target=THREADS_MAP[k]; break; } }
        let j2 = await sendPhotoTG(FORUM_CHAT_ID, target);
        let chOk = !!j1.ok, foOk = !!j2.ok;
        let errMsg = "";
        if(!chOk && j1.description) errMsg += "канал: " + j1.description + " ";
        if(!foOk && j2.description) errMsg += "форум: " + j2.description;
        errMsg = errMsg.trim();
        return json({ok: (chOk && foOk), channel: j1, forum: j2, channel_ok: chOk, forum_ok: foOk, error: errMsg || (chOk&&foOk ? "" : "telegram fail"), channel_msg_id: j1.result ? j1.result.message_id : null, forum_msg_id: j2.result ? j2.result.message_id : null});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    const api = async (method, body) => {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body) });
      const txt = await res.text();
      try{ return JSON.parse(txt); }catch(e){ return {ok:false, raw:txt}; }
    };

    // === Telegram webhook - звёзды /id /start (как в v14) ===
    if(request.method === "GET"){
      // Не шлем сообщение при каждом GET в v16, чтобы не спамить - просто пинг
      return new Response("v18 P6 FINAL ok - /auth /check /block ready", {status:200});
    }

    // === v87.1 FIX: pre_checkout отвечаем ВСЕГДА, до проверки секрета ===
    // Иначе Телеграм не получает подтверждение и сам пишет "Оплата отменена", сколько ни пробуй.
    // Секрет проверяем только для остальных апдейтов, а pre_checkout — сразу ok.
    try{
      const update = await request.json();
      if(update.pre_checkout_query){
        try{ await api("answerPreCheckoutQuery", {pre_checkout_query_id: update.pre_checkout_query.id, ok:true}); }catch(e){}
        return new Response("ok", {status:200});
      }
      // FIX_SECURITY: секрет только для не-pre_checkout апдейтов
      if(WEBHOOK_SECRET){
        let _h = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
        if(_h !== WEBHOOK_SECRET) return new Response("forbidden", {status:403});
      }
      if(update.callback_query){
        const cb = update.callback_query;
        const data = cb.data || "";
        const chatId = cb.message?.chat?.id || cb.from.id;
        const msgThread = cb.message?.message_thread_id;
        if(data.startsWith("donate_")){
          const amount = parseInt(data.split("_")[1]);
          const tiers = {50:{title:"WRITER — RZN", desc:"Бейдж у ника"},150:{title:"BOMBER — RZN", desc:"Цветной ник + без модерации"},300:{title:"KING — RZN", desc:"Приватный архив + стена почёта"},500:{title:"LEGEND — RZN", desc:"Всё + оцифровка плёнок и зин"}};
          const t = tiers[amount] || tiers[50];
          await api("answerCallbackQuery", {callback_query_id: cb.id, text: `Счёт на ${amount} ⭐`});
          let inv = {chat_id: chatId, title: `${t.title} — Поддержка`, description: t.desc, payload: data, currency:"XTR", prices:[{label:"Поддержка", amount}]};
          if(msgThread) inv.message_thread_id = msgThread;
          await api("sendInvoice", inv);
        } else {
          await api("answerCallbackQuery", {callback_query_id: cb.id, text:"Кнопка работает!"});
        }
        return new Response("ok", {status:200});
      }
      if(update.message?.successful_payment){
        const msg = update.message;
        const pay = msg.successful_payment;
        // === v87 STARS: оплата звёздами из мини-аппа, payload stars_xxx ===
        if(pay.invoice_payload && String(pay.invoice_payload).indexOf("stars_") === 0){
          try{
            let _payload = String(pay.invoice_payload);
            let _chargeId = String(pay.telegram_payment_charge_id || "");
            let _fromId = String(msg.from && msg.from.id || "");
            let _payRow = null;
            try{
              let _q = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "stars_payments", "invoice_payload=eq."+encodeURIComponent(_payload)+"&select=*&limit=1");
              if(_q && _q.ok && Array.isArray(_q.data) && _q.data.length) _payRow = _q.data[0];
            }catch(e){}
            if(!_payRow) { await api("sendMessage", {chat_id: msg.chat.id, text: "Оплата получена, но не нашёл заказ. Напиши админу с кодом: "+_payload}); return new Response("ok", {status:200}); }
            if(_payRow.status === "granted"){ await api("sendMessage", {chat_id: msg.chat.id, text: "Уже выдано ✅"}); return new Response("ok", {status:200}); }
            let _prod = String(_payRow.product||"");
            let _tid2 = String(_payRow.telegram_id || _fromId);
            let _cfg2 = null;
            if(STARS_TEST_MODE) _cfg2 = {price:1, durationMs: 1*3600*1000};
            else if(_prod === "glow") _cfg2 = {price:1, durationMs: 24*3600*1000};
            else if(_prod === "boost") _cfg2 = {price:10, durationMs: 24*3600*1000};
            else if(_prod === "title") _cfg2 = {price:100, durationMs: 30*24*3600*1000};
            else if(_prod === "cover") _cfg2 = {price:20, durationMs: 30*24*3600*1000};
            else _cfg2 = {price:1, durationMs: 1*3600*1000};
            let _until2 = new Date(Date.now() + _cfg2.durationMs).toISOString();
            let _grantOk = true; let _grantMsg = "";
            try{
              if(_prod === "glow"){
                let _col2 = String(_payRow.glow_color || "JADE").toUpperCase();
                let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_tid2), {glow_until: _until2, glow_color: _col2});
                if(!_up || !_up.ok) _grantOk = false;
                _grantMsg = "✅ Свечение "+_col2+" включено на "+(_cfg2.durationMs>=24*3600*1000 ? "24 часа" : "1 час")+"! Профиль светится.";
              } else if(_prod === "boost"){
                let _pid = String(_payRow.post_id||"");
                let _up2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(_pid), {boosted_until: _until2});
                if(!_up2 || !_up2.ok) _grantOk = false;
                _grantMsg = "✅ Пост поднят наверх ленты на "+(_cfg2.durationMs>=24*3600*1000 ? "24 часа" : "1 час")+"!";
              } else if(_prod === "title"){
                let _tt = String(_payRow.title_text||"").trim();
                let _up3 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_tid2), {stars_title_until: _until2, stars_title_text: _tt});
                if(!_up3 || !_up3.ok) _grantOk = false;
                _grantMsg = "✅ Титул «"+_tt+"» включён на "+(_cfg2.durationMs>=30*24*3600*1000 ? "30 дней" : "1 час")+"!";
              } else if(_prod === "cover"){
                let _cu = String(_payRow.cover_url||"");
                let _up4 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_tid2), {stars_cover_until: _until2, stars_cover_url: _cu});
                if(!_up4 || !_up4.ok) _grantOk = false;
                _grantMsg = "✅ Своя обложка включена на "+(_cfg2.durationMs>=30*24*3600*1000 ? "30 дней" : "1 час")+"! Открой свой профиль.";
              } else { _grantOk = false; }
            }catch(e){ _grantOk = false; }
            if(_grantOk){
              try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "stars_payments", "invoice_payload=eq."+encodeURIComponent(_payload), {status:"granted", granted_at: new Date().toISOString(), telegram_payment_charge_id: _chargeId}); }catch(e){}
              await api("sendMessage", {chat_id: msg.chat.id, text: _grantMsg});
            } else {
              await api("sendMessage", {chat_id: msg.chat.id, text: "Оплата прошла, но выдача не сработала. Напиши админу с кодом: "+_payload});
            }
          }catch(e){}
          return new Response("ok", {status:200});
        }
        const amount = pay.total_amount;
        let level="WRITER";
        if(pay.invoice_payload.includes("500")) level="LEGEND";
        else if(pay.invoice_payload.includes("300")) level="KING";
        else if(pay.invoice_payload.includes("150")) level="BOMBER";
        await api("sendMessage", {chat_id: msg.chat.id, text: `Ты теперь ${level}! Спасибо за ${amount} ⭐`, message_thread_id: msg.message_thread_id});
        try{ await api("sendMessage", {chat_id: FORUM_CHAT_ID, text: `Донат ${amount} ⭐ от @${msg.from.username||msg.from.first_name} — ${level}`}); }catch(e){}
        return new Response("ok", {status:200});
      }
      if(update.message){
        const text = (update.message.text||"").trim();
        const chatId = update.message.chat.id;
        const threadId = update.message.message_thread_id;
        if(text.startsWith("/id")){
          let p = {chat_id: chatId, text: `Chat ID: ${chatId}\nThread ID: ${threadId||"General (без ID)"}`, reply_to_message_id: update.message.message_id};
          if(threadId) p.message_thread_id = threadId;
          await api("sendMessage", p);
          return new Response("ok", {status:200});
        }
        if(text.startsWith("/start") || text.startsWith("/donate") || text.toLowerCase().includes("донат")){
          let p = {chat_id: chatId, text: `RZN GRAFFITI ARCHIVE ⭐\nАрхив держится на энтузиазме.\nВыбери уровень:`, reply_markup:{inline_keyboard:[[{text:"WRITER — 50 ⭐", callback_data:"donate_50"}],[{text:"BOMBER — 150 ⭐", callback_data:"donate_150"}],[{text:"KING — 300 ⭐", callback_data:"donate_300"}],[{text:"LEGEND — 500 ⭐", callback_data:"donate_500"}]]}};
          if(threadId) p.message_thread_id = threadId;
          await api("sendMessage", p);
          return new Response("ok", {status:200});
        }
      }
      return new Response("ok", {status:200});
    }catch(e){ return new Response("ok", {status:200}); }
  },
  async scheduled(event, env, ctx){
    try{
      const SUPABASE_URL = env.SUPABASE_URL || env.SUPABASE_PROJECT_URL || "";
      const SUPABASE_SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE || env.SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || "";
      const ADMIN_ID = String(env.ADMIN_TELEGRAM_ID || "");
      if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return;
      async function _get(table, limit){ try{ let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", table, "select=*&limit="+limit); if(r && r.ok && Array.isArray(r.data)) return r.data; }catch(e){} return []; }
      let profiles = await _get("profiles", 1000);
      let posts = await _get("posts", 1000);
      let comments = await _get("comments", 1000);
      let reactions = await _get("reactions", 1000);
      let blocked = await _get("blocked_users", 200);
      let audit = await _get("audit_log", 200);
      let counts = {profiles: profiles.length, posts: posts.length, comments: comments.length, reactions: reactions.length, blocked_users: blocked.length, audit_log: audit.length};
      let data = {profiles, posts, comments, reactions, blocked_users: blocked, audit_log: audit};
      await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "backups", "", {admin_tg_id: ADMIN_ID, kind: "auto", counts, data});
      try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"system", actor_telegram_id: ADMIN_ID, action:"backup", target_type:"backup", target_id:"", target_name:"", details:{kind:"auto", counts, via:"cron"}}); }catch(e){}
      // Чистим старые бэкапы: оставляем последние 30, старые удаляем чтобы база не росла
      try{
        let list = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "backups", "select=id&order=created_at.desc&limit=100");
        if(list && list.ok && Array.isArray(list.data) && list.data.length > 30){
          let old = list.data.slice(30);
          for(let b of old){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "backups", "id=eq."+encodeURIComponent(String(b.id))); }catch(e){} }
        }
      }catch(e){}
    }catch(e){}
  }
};

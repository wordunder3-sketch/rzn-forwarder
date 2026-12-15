// RZN v87.18 SEND FIX 15.12.2026 — v87.16 + /loot_apply_choice принимает эффект аватарки как JSON-состояние редактора (пресеты из смены приза, как в Бусте). Короткие имена 1-50 — для совместимости.
// RZN v87.17 ACTIVE CHANGE 15.12.2026 — v87.15 + перевыбор АКТИВНОГО приза/покупки: /loot_status отдаёт active, /loot_apply_choice mode=active меняет значение без купона и БЕЗ продления срока. Купонный путь без изменений.
// RZN v87.17 ADMIN TEST 15.12.2026 — ЭТОТ файл, не worker.js на GitHub. PATCH от 15.12 применён полностью + /loot_admin_grant (админ-тест: купон бесплатно, только is_admin) + доводка granting для stars.
// ПРОВЕРКА ГЛАВНЫМ (grep): /loot_apply_choice | coupon_plus_extend (дубликат +7 дней + купон) | used=eq.false в /loot_use_coupon (атомарно) | createInvoiceLink failed + status:"cancelled" (отмена pending) | _recovering (доводка loot) | _recoveringStars (доводка stars)
// Глюки патча, исправленные при сборке: (1) granting_at НЕ добавляем — колонки нет, PostgREST вернул бы 400 и сломал захват paid->granting; (2) атомарное списание купона в /loot_use_coupon в патче заявлено, а в коде его не было — сделано по-настоящему (захват купона ДО подъёма поста); (3) проверка владельца обложки в /loot_apply_choice в примере отсутствовала — добавлена (http-URL должен совпадать с image_url своего поста, data:image — галерея — разрешён).
// RZN v87.14 BOOST LOOT AUDIT FIX 3 14.12.2026: v87.14 + вердикт главного кодера №2: захват выдачи paid->granting до выдачи (двойная выдача при повторе вебхука), cancelled не молчит, stars плательщик==владелец, проверка drum_hash перед выдачей. Прошлые правки: owner-check в loot_use_coupon, плательщик==владелец игры, expires_at, ранний выход при failed, доводка paid, stars idempotency+atomic paid.
// RZN v87.14 BOOST LOOT AUDIT FIX 14.12.2026: v87.13 + разбор главного кодера: salted drum_hash через nonce (перебор 6,3 млн без соли был возможен), атомарные переходы pending->paid->granted по условию status, idempotency по charge_id, game_id+expires_at в ответе, pre-validation профиля в loot_create, pending без picks.
// RZN v87.13 BOOST LOOT SERVER FIX 14.12.2026: v87.11 + BOOST LOOT (loot_create/loot_status/loot_use_coupon). Барабан НЕ отдаётся до оплаты: /loot_create возвращает только invoice_link+payload+drum_hash, барабан виден только в /loot_status при status=granted. Дубликат=+7 дней, boost=купон 30 дней, авто-применение купона при approve_post.
// RZN v87.11 AVATAR_FX_TEST 13.12.2026: v87.10 + avatar_fx_test 1 звезда / 1 час, week/month НЕ продаём
// RZN v87.10 EDIT_POST 13.12.2026: v87.8 + edit_post в /admin_action (админ-редактирование поста из модерации), остальное без изменений
// v87.8 STARS FIX PRE_CHECKOUT TOP 09.12.2026: v55.1 + Stars (glow/boost/title/cover, все 1 ⭐ / 1 час ТЕСТ) + TONAds отложен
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
    let authDate = parseInt(params.get("auth_date")||"0");
    if(Date.now()/1000 - authDate > 86400) return null;
    let keys = [...params.keys()].sort();
    let check = keys.map(k=> k+"="+params.get(k)).join("\n");
    let secret = await hmacSha256(new TextEncoder().encode("WebAppData"), botToken);
    let calc = await hmacSha256(secret, check);
    let calcHex = toHex(calc);
    if(calcHex !== hash) return null;
    let user = JSON.parse(params.get("user")||"{}");
    if(!user.id) return null;
    return user;
  }catch(e){ return null; }
}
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
    if(host.endsWith(".supabase.co") || host === "supabase.co") return true;
    if(s.includes("/storage/v1/object/")) return true;
    if(/\.(jpe?g|png|webp|gif|avif|heic|heif)$/.test(path)) return true;
    return false;
  }catch(e){ return false; }
}
function rznSanitizeText(v, maxLen){
  try{
    let s = String(v||"");
    if(!s) return "";
    s = s.replace(/<\s*(script|iframe|style|object|embed|form|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");
    s = s.replace(/<\s*(script|iframe|style|object|embed|form|link|meta)[^>]*\/?>/gi, "");
    s = s.replace(/<[^>]*>/g, "");
    s = s.replace(/(javascript|data|vbscript)\s*:/gi, "");
    s = s.replace(/on\w+\s*=/gi, "");
    s = s.replace(/[<>]/g, "");
    s = s.trim().slice(0, maxLen||500);
    return s;
  }catch(e){ return String(v||"").slice(0, maxLen||500); }
}
async function rznCheckImageContentType(u){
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
    const SUPABASE_SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE || env.SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || env.SUPABASE_SERVICE || env.SERVICE_ROLE || "";
    const BLOCKED_IDS_ENV = (env.BLOCKED_TELEGRAM_IDS || "").split(",").map(s=>s.trim()).filter(Boolean);
    if(request.method === "OPTIONS") return new Response(null, {status:204, headers:{"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization", "Access-Control-Max-Age":"86400"}});
    const url = new URL(request.url);
    if(url.pathname === "/set_webhook" && request.method === "GET"){
      try{
        const _hookUrl = "https://rzn-forwarder.wordunder3.workers.dev/";
        const _body = {url: _hookUrl, allowed_updates: ["message","callback_query","pre_checkout_query"]};
        if(WEBHOOK_SECRET) _body.secret_token = WEBHOOK_SECRET;
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/setWebhook", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(_body)});
        const _j = await _r.json().catch(()=>({ok:false}));
        return json({ok:true, worker:"v87.19", set_webhook_result: _j, webhook_url_set_to: _hookUrl, with_secret: !!WEBHOOK_SECRET, next_check: "/webhookinfo?x=127"});
      }catch(e){ return json({ok:false, error:String(e)}, 500); }
    }
    if(url.pathname === "/webhookinfo" && request.method === "GET"){
      try{
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/getWebhookInfo");
        const _j = await _r.json().catch(()=>({ok:false}));
        return json({ok:true, worker:"v87.19", webhook_url: _j.result ? _j.result.url : null, pending: _j.result ? _j.result.pending_update_count : null, last_error: _j.result ? (_j.result.last_error_message || null) : null, last_error_date: _j.result ? (_j.result.last_error_date || null) : null, max_connections: _j.result ? _j.result.max_connections : null, raw: _j});
      }catch(e){ return json({ok:false, error:String(e)}, 500); }
    }
    if(url.pathname === "/botinfo" && request.method === "GET"){
      try{
        const _r = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/getMe");
        const _j = await _r.json().catch(()=>({ok:false}));
        return json({ok:true, worker:"v87.19", bot_username: _j.result ? ("@"+_j.result.username) : null, bot_name: _j.result ? _j.result.first_name : null, bot_id: _j.result ? _j.result.id : null, telegram_ok: !!_j.ok, raw: _j});
      }catch(e){ return json({ok:false, error:String(e)}, 500); }
    }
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
      return json({ok:true, worker:"v87.19", stars_test:true, stars_price:1, stars_duration_hours:1, fix:"pre_checkout at TOP after url, any path + edit_post in admin_action + avatar_fx_test + loot v87.14 granting-capture"});
    }
    try{
      let _ap = url.pathname;
      let _map = {"/api/admin/block":"/block","/api/admin/unblock":"/unblock","/api/admin/kick":"/revoke","/api/admin/list_blocked":"/list_blocked","/api/check":"/check","/api/comments/create":"/comment","/api/comments/delete":"/delete_comment","/api/reactions/toggle":"/react","/api/likes/toggle":"/react","/api/posts/create":"/create_post","/api/profile/save":"/save_profile","/api/feed":"/feed","/api/bookmarks/toggle":"/toggle_save","/api/admin_action":"/admin_action"};
      if(_map[_ap]){ url.pathname = _map[_ap]; }
      if(!_map[_ap] && _ap.startsWith("/api/")){
        let _tail = _ap.slice(5);
        if(["/block","/unblock","/revoke","/list_blocked","/check","/comment","/delete_comment","/react","/create_post","/save_profile","/toggle_save","/admin_action","/admin_audit","/backup","/backup_list","/restore_backup","/backup_photos","/feed"].includes(_tail)) url.pathname = _tail;
      }
    }catch(e){}
    if((url.pathname === "/auth" || url.pathname === "/send") && !SESSION_SECRET){ return json({ok:false, error:"SESSION_SECRET not set"}, 500); }
    if((url.pathname === "/" || url.pathname === "/health") && request.method === "GET"){
      return json({ok:true, version:"v87.19 HASHTAGS (caption hashtag line restored) + v87.18 SEND FIX (channel+forum /send, two branches, separate channel/forum results) + v87.17 ADMIN TEST (loot_admin_grant via lootGrantOne + loot_admin_simulate + stars_admin_grant, без обхода оплаты) + v87.14 BOOST LOOT AUDIT FIX + EDIT_POST + AVATAR_FX_TEST + AVATAR EFFECT STEP2 + STARS FIX PRE_CHECKOUT TOP + HASHTAGS + RENAME IDEMPOTENT + ADMIN LINK FIX + AUTO BACKUP + AUDIT LOG + ANTI-SPAM + FEED VIA WORKER + P8-C FIX2 + CORS* + 30DAYS", auth:"ready", has_admin: !!ADMIN_ID, has_supabase: !!(SUPABASE_URL && SUPABASE_SERVICE_KEY), has_supabase_url: !!SUPABASE_URL, has_service_key: !!SUPABASE_SERVICE_KEY, has_bot: !!BOT_TOKEN, has_session_secret: !!SESSION_SECRET});
    }
    if(url.pathname === "/auth" && request.method === "POST"){
      try{
        let body = await request.json().catch(()=>({}));
        let initData = body.initData || "";
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set in env"}, 500);
        let _ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
        if(!rznRateLimit(_ip, 30, 60000)) return json({ok:false, error:"too many requests"}, 429);
        let user = await verifyInitData(initData, BOT_TOKEN);
        if(!user) return json({ok:false, error:"invalid initData"}, 401);
        let _blk = await p6IsBlocked(String(user.id), SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(_blk.blocked) return json({ok:false, error:"blocked", blocked:true, reason: _blk.reason||"", telegram_id: String(user.id)}, 403);
        let token = await makeSessionToken(String(user.id), SESSION_SECRET);
        let isAdmin = String(user.id)===ADMIN_ID; return json({ok:true, telegram_id: String(user.id), first_name: user.first_name||"", username: user.username||"", is_admin: isAdmin, isAdmin: isAdmin, session_token: token, token: token});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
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
        let _taskFinish = body.task_finish || body.taskFinish || null;
        let _taskPayment = body.task_payment || body.taskPayment || null;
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
        let _proj = String(body.projectId || body.project_id || body.project || body.p || (_taskFinish && _taskFinish.projectId) || "");
        if(_proj && _proj !== TONADS_PROJECT && _proj !== ("p"+TONADS_PROJECT)){
          return json({ok:false, error:"bad project_id"}, 403);
        }
        let _eventId = String(body.eventId || body.event_id || body.eventID || body.id || body.delivery_id || request.headers.get("x-tonads-event-id") || "");
        let _tgId = "";
        let _payload = "";
        if(_taskFinish && typeof _taskFinish === "object"){
          _tgId = String(_taskFinish.tgId || _taskFinish.tg_id || _taskFinish.telegram_id || _taskFinish.telegramId || "");
          _payload = String(_taskFinish.payload || _taskFinish.Payload || "");
        }
        if(!_payload) _payload = String(body.payload || (body.data && body.data.payload) || body.startapp || body.start_param || body.startParam || "");
        if(!_tgId) _tgId = String(body.tgId || body.tg_id || body.telegram_id || "");
        if(!_payload || _payload === "test" || _payload === "check" || _payload === "ping"){
          return json({ok:true, check:"ok", title:"RZN WALLS — проверка", text:"Подключение работает", link: TONADS_LINK});
        }
        let _parts = _payload.split("_");
        let _tid = String(_parts[0] || "").trim();
        let _kind = String(_parts[1] || "").trim().toLowerCase();
        let _glowColor = String(_parts[2] || "").trim().toUpperCase();
        if(!_kind){
          if(/^\d+$/.test(_tid)) _kind = "daily";
          else if(/^\d+$/.test(_tgId)){ _tid = _tgId; _kind = "daily"; }
        }
        if(!/^\d+$/.test(_tid) && /^\d+$/.test(_tgId)) _tid = _tgId;
        if(!/^\d+$/.test(_tid) || ["daily","rename","glow"].indexOf(_kind) === -1){
          return json({ok:false, error:"bad payload", payload:_payload, tgId:_tgId}, 400);
        }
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
        } else if(_kind === "glow"){
          return json({ok:true, glow_stars_only:true, granted:false, title:"Свечение только за звёзды", text:"Свечение теперь только за 1 звезду в Магазине", link: TONADS_LINK});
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
    const STARS_TEST_MODE = true;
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
      if(_prod === "avatar_fx_test") return "RZN — Эффект аватарки (ТЕСТ)";
      return "RZN — Звёзды";
    }
    function starsDescFor(_prod){
      if(_prod === "avatar_fx_test") return "ТЕСТ: эффект аватарки на 1 час за 1 ⭐. Рисунок сохраняется.";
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
        if(["avatar_fx_week","avatar_fx_month"].indexOf(product) !== -1) return json({ok:false, error:"not for sale yet"}, 400);
        if(["glow","boost","title","cover","avatar_fx_test"].indexOf(product) === -1) return json({ok:false, error:"bad product"}, 400);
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
        if(product === "boost"){
          try{
            let _prof = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=name&limit=1");
            let _myName = (_prof && _prof.ok && Array.isArray(_prof.data) && _prof.data.length) ? String(_prof.data[0].name||"") : "";
            let _post = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(postId)+"&select=id,author_name&limit=1");
            if(!_post || !_post.ok || !Array.isArray(_post.data) || !_post.data.length) return json({ok:false, error:"post not found"}, 404);
            if(_myName && String(_post.data[0].author_name||"") !== _myName && !v.is_admin) return json({ok:false, error:"not your post"}, 403);
          }catch(e){}
        }
        let _rand = "";
        try{ let _arr = new Uint8Array(9); crypto.getRandomValues(_arr); _rand = Array.from(_arr).map(x=>("0"+x.toString(36)).slice(-2)).join("").replace(/[^a-z0-9]/g,"").slice(0,12); }catch(e){ _rand = String(Date.now()).slice(-10) + String(Math.floor(Math.random()*9999)); }
        let payload = "stars_" + _rand;
        let _ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "stars_payments", "", {telegram_id: tid, product: product, stars: cfg.price, invoice_payload: payload, post_id: postId || null, title_text: titleText || null, glow_color: glowColor || null, cover_url: coverUrl || null, status: "pending"});
        if(!_ins || !_ins.ok) return json({ok:false, error:"stars_payments insert failed, run STARS_v87.sql"}, 500);
        let _invRes = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/createInvoiceLink", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({title: starsTitleFor(product), description: starsDescFor(product), payload: payload, currency: "XTR", prices: [{label: starsTitleFor(product), amount: cfg.price}]})});
        let _invTxt = await _invRes.text();
        let _inv = null; try{ _inv = JSON.parse(_invTxt); }catch(e){}
        if(!_inv || !_inv.ok || !_inv.result) return json({ok:false, error:"createInvoiceLink failed", detail: String(_invTxt).slice(0,300)}, 500);
        return json({ok:true, invoice_link: _inv.result, payload: payload, price: cfg.price, product: product, test_mode: STARS_TEST_MODE, duration_hours: cfg.durationMs/3600000});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === v87.13 BOOST LOOT: барабан только на сервере, до оплаты НЕ отдаём ===
    async function lootSha256(str){ try{ let h=await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)); return Array.from(new Uint8Array(h)).map(b=>b.toString(16).padStart(2,'0')).join(''); }catch(e){ return 'hash-'+String(str.length); } }
    function lootShuffleDrum(){
      let drum = new Array(25).fill(null);
      let prizes = ['glow','boost','title','cover','avatar_fx'];
      let cells = []; for(let i=0;i<25;i++) cells.push(i);
      // крипто-рандом: crypto.getRandomValues, не Math.random
      let rnd = new Uint32Array(cells.length); crypto.getRandomValues(rnd);
      for(let i=cells.length-1;i>0;i--){ let j = rnd[i] % (i+1); let tmp=cells[i]; cells[i]=cells[j]; cells[j]=tmp; }
      for(let k=0;k<5;k++) drum[cells[k]] = prizes[k];
      return drum;
    }
    function lootPrizeName(id){ if(id==='glow') return 'Свечение профиля'; if(id==='boost') return 'Поднять пост'; if(id==='title') return 'Свой титул'; if(id==='cover') return 'Своя обложка'; if(id==='avatar_fx') return 'Эффект аватарки'; return id; }
    async function lootGrantOne(tid, prize, profile){
      // v87.14 FIX: приз = право выбора заново. Авто-включение старого значения УБРАНО.
      let now = Date.now();
      try{
        if(prize==='boost'){
          let exp = new Date(now + 30*24*3600*1000).toISOString();
          let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "boost_loot_coupons", "", {telegram_id: tid, kind:'boost', expires_at: exp, used:false});
          if(!ins || !ins.ok) return {granted:'failed', label:'Ошибка выдачи купона: '+lootPrizeName(prize)};
          return {granted:'coupon', label:'Купон: подъём поста (30 дней)'};
        }
        let col = prize==='glow' ? 'glow_until' : prize==='title' ? 'stars_title_until' : prize==='cover' ? 'stars_cover_until' : 'avatar_fx_until';
        let cur = profile && profile[col] ? new Date(profile[col]).getTime() : 0;
        let exp = new Date(now + 30*24*3600*1000).toISOString();
        if(cur > now){
          // ДУБЛИКАТ: +7 дней к сроку + право выбрать заново
          let until7 = new Date(cur + 7*24*3600*1000).toISOString();
          await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), {[col]: until7});
          let ins2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "boost_loot_coupons", "", {telegram_id: tid, kind: prize, expires_at: exp, used:false});
          if(!ins2 || !ins2.ok) return {granted:'extend', label:'+7 дней к: '+lootPrizeName(prize)+' (купон выбора не выдан — напиши админу)'};
          return {granted:'coupon_plus_extend', label:'+7 дней к: '+lootPrizeName(prize)+' + право выбрать заново'};
        }
        let ins3 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "boost_loot_coupons", "", {telegram_id: tid, kind: prize, expires_at: exp, used:false});
        if(!ins3 || !ins3.ok) return {granted:'failed', label:'Ошибка выдачи купона: '+lootPrizeName(prize)};
        return {granted:'coupon', label:'Купон: выбрать '+lootPrizeName(prize)+' заново (30 дней)'};
      }catch(e){ return {granted:'failed', label:'Ошибка выдачи купона: '+lootPrizeName(prize)}; }
    }
    if(url.pathname === "/loot_create" && request.method === "POST"){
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
        let picksRaw = Array.isArray(body.picks) ? body.picks : [];
        let stake = parseInt(body.stake, 10) || picksRaw.length || 1;
        // Валидация: picks — уникальные клетки 1..25, количество = ставке, ставка 1..24
        let picks = [];
        for(let p of picksRaw){ let n = parseInt(p,10); if(n>=1 && n<=25 && picks.indexOf(n)<0) picks.push(n); }
        if(stake < 1 || stake > 24) return json({ok:false, error:"bad stake"}, 400);
        if(picks.length !== stake) return json({ok:false, error:"picks must equal stake"}, 400);
        // PRE-VALIDATION до создания игры: профиль должен существовать, иначе приз некому выдавать
        let _profPre = null;
        try{ let _pp = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=telegram_id&limit=1"); if(_pp && _pp.ok && Array.isArray(_pp.data) && _pp.data.length) _profPre = _pp.data[0]; }catch(e){}
        if(!_profPre) return json({ok:false, error:"no profile"}, 400);
        // Отменяем только ПРОСРОЧЕННЫЙ pending (expires_at < now). Живой pending с действующим счётом НЕ трогаем:
        // иначе игрок оплатит отменённую игру и деньги уйдут в никуда. Одна живая игра — за счёт этого условия.
        try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "telegram_id=eq."+encodeURIComponent(tid)+"&status=eq.pending&expires_at=lt."+encodeURIComponent(new Date().toISOString()), {status:"cancelled"}); }catch(e){}
        let drum = lootShuffleDrum();
        // COMMITMENT С СОЛЬЮ: хеш без соли перебирается (25P5 = 6 375 600 вариантов). Генерим секретный nonce,
        // хеш = sha256(nonce + '|' + drum). Nonce храним на сервере, отдаём только после granted — тогда любой
        // может проверить sha256(nonce|drum) == drum_hash. До оплаты и nonce, и drum — только на сервере.
        let _nonceArr = new Uint8Array(16); crypto.getRandomValues(_nonceArr);
        let _nonce = Array.from(_nonceArr).map(b=>b.toString(16).padStart(2,'0')).join('');
        let drumHash = await lootSha256(_nonce + '|' + JSON.stringify(drum));
        let rnd = new Uint32Array(4); crypto.getRandomValues(rnd);
        let payload = "loot_" + Array.from(rnd).map(x=>("0"+x.toString(36)).slice(-2)).join("").replace(/[^a-z0-9]/g,"").slice(0,12);
        let expiresAt = new Date(Date.now() + 10*60*1000).toISOString();
        let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "boost_loot_games", "", {telegram_id: tid, payload: payload, stake: stake, picks: picks, drum: drum, drum_hash: drumHash, drum_nonce: _nonce, status:"pending", expires_at: expiresAt});
        if(!ins || !ins.ok) return json({ok:false, error:"boost_loot_games insert failed, run LOOT_v87_13.sql"}, 500);
        let invRes = await fetch("https://api.telegram.org/bot"+BOT_TOKEN+"/createInvoiceLink", {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({title:"RZN — BOOST LOOT", description:"BOOST LOOT: ставка "+stake+" ⭐, "+stake+" выбор(а) из 25 клеток. Призы покажутся после оплаты.", payload: payload, currency:"XTR", prices:[{label:"BOOST LOOT", amount: stake}]})});
        let invTxt = await invRes.text(); let inv = null; try{ inv = JSON.parse(invTxt); }catch(e){}
        if(!inv || !inv.ok || !inv.result){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "payload=eq."+encodeURIComponent(payload)+"&status=eq.pending", {status:"cancelled"}); }catch(e){} return json({ok:false, error:"createInvoiceLink failed", detail: String(invTxt).slice(0,300)}, 500); }
        // ВАЖНО: drum и drum_preview НЕ отдаём. Только hash для проверки честности после раскрытия.
        let _gameId = (ins && ins.ok && Array.isArray(ins.data) && ins.data.length && ins.data[0].id) ? String(ins.data[0].id) : null;
        return json({ok:true, invoice_link: inv.result, payload: payload, game_id: _gameId, stake: stake, drum_hash: drumHash, expires_at: expiresAt});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    if(url.pathname === "/loot_status" && (request.method === "POST" || request.method === "GET")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let tid = String(v.telegram_id);
        let qr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_games", "telegram_id=eq."+encodeURIComponent(tid)+"&order=created_at.desc&select=*&limit=10");
        let games = [];
        if(qr && qr.ok && Array.isArray(qr.data)){
          for(let g of qr.data){
            if(g.status === "granted"){
              // Барабан, выигрыш и nonce — ТОЛЬКО после оплаты и выдачи. Проверка честности: sha256(nonce + '|' + JSON.stringify(drum)) === drum_hash
              games.push({payload: g.payload, game_id: String(g.id||""), status:"granted", stake: g.stake, picks: g.picks, drum: g.drum, drum_nonce: g.drum_nonce || null, drum_hash: g.drum_hash || null, wins: g.wins || [], expires_at: g.expires_at || null});
            } else {
              // pending: только статус, ставка, время жизни. Без барабана, без выигрыша, без picks.
              games.push({payload: g.payload, game_id: String(g.id||""), status: g.status, stake: g.stake, expires_at: g.expires_at || null});
            }
          }
        }
        let cq = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_coupons", "telegram_id=eq."+encodeURIComponent(tid)+"&order=created_at.desc&select=id,kind,expires_at,used&limit=20");
        let coupons = (cq && cq.ok && Array.isArray(cq.data)) ? cq.data : [];
        // v87.17 АКТИВНЫЕ ПРИЗЫ/ПОКУПКИ: человек меняет значение весь срок, срок НЕ продлевается. Источник — те же колонки профиля, куда пишут и лут, и покупка за звёзды.
        let active = [];
        try{
          let pr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=glow_until,glow_color,stars_title_until,stars_title_text,stars_cover_until,stars_cover_url,avatar_fx_until,avatar_effect&limit=1");
          let prof = (pr && pr.ok && Array.isArray(pr.data) && pr.data.length) ? pr.data[0] : null;
          if(prof){
            let now = Date.now();
            let pairs = [["glow","glow_until","glow_color"],["title","stars_title_until","stars_title_text"],["cover","stars_cover_until","stars_cover_url"],["avatar_fx","avatar_fx_until","avatar_effect"]];
            for(let pp of pairs){
              let u = prof[pp[1]] ? new Date(prof[pp[1]]).getTime() : 0;
              if(u > now) active.push({kind: pp[0], until: prof[pp[1]], value: prof[pp[2]] || ""});
            }
          }
        }catch(e){}
        try{
          let bp = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "telegram_id=eq."+encodeURIComponent(tid)+"&boosted_until=gt."+encodeURIComponent(new Date().toISOString())+"&select=id,boosted_until&limit=20");
          if(bp && bp.ok && Array.isArray(bp.data)) for(let b of bp.data) active.push({kind:"boost", until: b.boosted_until, post_id: String(b.id||"")});
        }catch(e){}
        return json({ok:true, games: games, coupons: coupons, active: active});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    if(url.pathname === "/loot_use_coupon" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let tid = String(v.telegram_id);
        let postId = String(body.post_id || "");
        if(!postId) return json({ok:false, error:"no post_id"}, 400);
        let qr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_coupons", "telegram_id=eq."+encodeURIComponent(tid)+"&kind=eq.boost&used=eq.false&expires_at=gt."+encodeURIComponent(new Date().toISOString())+"&order=created_at.asc&select=*&limit=1");
        if(!qr || !qr.ok || !Array.isArray(qr.data) || !qr.data.length) return json({ok:false, error:"no coupon"}, 400);
        let coupon = qr.data[0];
        // OWNER-CHECK: купоном можно поднять только СВОЙ пост (как в stars_create_invoice для boost)
        let _postOwner = "";
        try{
          let _po = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(postId)+"&select=author_id,author_name&limit=1");
          let _prow = (_po && _po.ok && Array.isArray(_po.data) && _po.data.length) ? _po.data[0] : null;
          if(!_prow) return json({ok:false, error:"post not found"}, 404);
          if(_prow.author_id && /^\d+$/.test(String(_prow.author_id))) _postOwner = String(_prow.author_id);
          else if(_prow.author_name){
            let _gg = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(String(_prow.author_name))+"&select=telegram_id&limit=1");
            if(_gg && _gg.ok && Array.isArray(_gg.data) && _gg.data.length) _postOwner = String(_gg.data[0].telegram_id||"");
          }
        }catch(e){}
        if(!_postOwner || _postOwner !== tid) return json({ok:false, error:"not your post"}, 403);
        // АТОМАРНОЕ списание купона ДО подъёма поста: PATCH только если used=false. 0 строк — купон уже потрачен.
        let _spend = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_coupons", "id=eq."+encodeURIComponent(String(coupon.id))+"&used=eq.false", {used:true, used_post_id: postId, used_at: new Date().toISOString()});
        if(!_spend || !_spend.ok || !Array.isArray(_spend.data) || !_spend.data.length) return json({ok:false, error:"coupon already used"}, 409);
        let until = new Date(Date.now() + 1*3600*1000).toISOString();
        let up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(postId), {boosted_until: until});
        if(!up || !up.ok) return json({ok:false, error:"boost failed"}, 500);
        return json({ok:true, boosted_until: until});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    if(url.pathname === "/loot_apply_choice" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        let tid = String(v.telegram_id);
        let kind = String(body.kind||"");
        if(["title","cover","glow","avatar_fx","boost"].indexOf(kind)<0) return json({ok:false, error:"bad kind"}, 400);
        // v87.17 mode=active: перевыбор АКТИВНОГО приза/покупки. Купон не нужен и не тратится, срок НЕ продлевается.
        let mode = String(body.mode||"coupon");
        let coupon = null;
        if(mode === "active" && kind === "boost"){
          let oldId = String(body.old_post_id||"");
          let newId = String(body.post_id||"");
          if(!oldId || !newId) return json({ok:false, error:"no post"}, 400);
          let oo = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(oldId)+"&select=id,telegram_id,boosted_until&limit=1");
          let oldPost = (oo && oo.ok && Array.isArray(oo.data) && oo.data.length) ? oo.data[0] : null;
          if(!oldPost || String(oldPost.telegram_id||"") !== tid) return json({ok:false, error:"not your post"}, 403);
          let oldUntil = oldPost.boosted_until ? new Date(oldPost.boosted_until).getTime() : 0;
          if(!oldUntil || oldUntil <= Date.now()) return json({ok:false, error:"no active prize"}, 400);
          let nn = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(newId)+"&select=id,telegram_id&limit=1");
          let newPost = (nn && nn.ok && Array.isArray(nn.data) && nn.data.length) ? nn.data[0] : null;
          if(!newPost || String(newPost.telegram_id||"") !== tid) return json({ok:false, error:"not your post"}, 403);
          await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(oldId), {boosted_until: null});
          let upB = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(newId), {boosted_until: new Date(oldUntil).toISOString()});
          if(!upB || !upB.ok) return json({ok:false, error:"boost failed"}, 500);
          return json({ok:true, kind:"boost", until: new Date(oldUntil).toISOString(), mode:"active"});
        }
        if(kind === "boost") return json({ok:false, error:"bad kind"}, 400);
        if(mode !== "active"){
          let qr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_coupons", "telegram_id=eq."+encodeURIComponent(tid)+"&kind=eq."+encodeURIComponent(kind)+"&used=eq.false&expires_at=gt."+encodeURIComponent(new Date().toISOString())+"&order=created_at.asc&select=*&limit=1");
          if(!qr || !qr.ok || !Array.isArray(qr.data) || !qr.data.length) return json({ok:false, error:"no coupon"}, 400);
          coupon = qr.data[0];
        }
        let col = kind==='glow' ? 'glow_until' : kind==='title' ? 'stars_title_until' : kind==='cover' ? 'stars_cover_until' : 'avatar_fx_until';
        let valCol = kind==='glow' ? 'glow_color' : kind==='title' ? 'stars_title_text' : kind==='cover' ? 'stars_cover_url' : 'avatar_effect';
        let newVal = "";
        if(kind==='title'){
          newVal = String(body.title_text||"").trim().replace(/[<>\n\r]/g,"");
          if(newVal.length < 2 || newVal.length > 30) return json({ok:false, error:"bad title"}, 400);
        } else if(kind==='cover'){
          newVal = String(body.cover_url||"").trim();
          if(!newVal.startsWith("http") && !newVal.startsWith("data:image")) return json({ok:false, error:"bad cover"}, 400);
          // ВЛАДЕЛЕЦ ОБЛОЖКИ: http-URL должен быть картинкой СВОЕГО поста (Мои работы). data:image — фото из галереи, разрешён.
          if(newVal.startsWith("http")){
            let _own = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "author_id=eq."+encodeURIComponent(tid)+"&select=image_url&limit=200");
            let _mine = (_own && _own.ok && Array.isArray(_own.data)) ? _own.data.map(r=>String(r.image_url||"")) : [];
            if(_mine.indexOf(newVal) < 0) return json({ok:false, error:"not your cover"}, 403);
          }
        } else if(kind==='glow'){
          newVal = String(body.glow_color||"").trim();
          if(["JADE","GREY","UMBRELLA","SANGRIA","TAFFY","D4FF00"].indexOf(newVal)<0) return json({ok:false, error:"bad glow"}, 400);
        } else {
          // v87.17 ЭФФЕКТ АВАТАРКИ: фронт шлёт JSON-состояние редактора (как в Бусте), а не имя. Старые короткие имена 1-50 символов принимаем для совместимости.
          let _rawFx = String(body.effect||"").trim();
          if(_rawFx.startsWith("{")){
            if(_rawFx.length > 2000) return json({ok:false, error:"bad effect"}, 400);
            let _fx = null; try{ _fx = JSON.parse(_rawFx); }catch(e){ return json({ok:false, error:"bad effect"}, 400); }
            if(!_fx || typeof _fx !== "object" || Array.isArray(_fx)) return json({ok:false, error:"bad effect"}, 400);
            if(["none","grid","grid-glare","manual"].indexOf(String(_fx.mode||"none")) < 0) return json({ok:false, error:"bad effect"}, 400);
            let _clean = {mode: String(_fx.mode||"none")};
            if(_fx.glareOn) _clean.glareOn = true;
            if(_fx.glareType) _clean.glareType = String(_fx.glareType).replace(/[^a-z]/g,"").slice(0,20) || "diagonal";
            if(_fx.glowOn) _clean.glowOn = true;
            if(_fx.glowColor) _clean.glowColor = String(_fx.glowColor).replace(/[^#0-9a-fA-F]/g,"").slice(0,7) || "#8A00FF";
            if(_fx.movement) _clean.movement = true;
            if(_fx.movementType) _clean.movementType = String(_fx.movementType).replace(/[^a-z-]/g,"").slice(0,20) || "sway";
            newVal = JSON.stringify(_clean);
          } else {
            newVal = _rawFx.replace(/[<>\n\r]/g,"");
            if(newVal.length < 1 || newVal.length > 50) return json({ok:false, error:"bad effect"}, 400);
          }
        }
        let pr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1");
        let prof = (pr && pr.ok && Array.isArray(pr.data) && pr.data.length) ? pr.data[0] : null;
        if(!prof) return json({ok:false, error:"no profile"}, 400);
        let cur = prof[col] ? new Date(prof[col]).getTime() : 0;
        let now = Date.now();
        if(mode === "active" && (!cur || cur <= now)) return json({ok:false, error:"no active prize"}, 400);
        // Активный приз: срок НЕ продлевается — until остаётся прежним. Купон: +1 час к max(текущий срок, сейчас), как раньше.
        let newUntil = (mode === "active") ? prof[col] : new Date(Math.max(cur, now) + 1*3600*1000).toISOString();
        let oldUntil = prof[col] || null;
        let oldVal = prof[valCol] || null;
        let fields = {}; fields[col] = newUntil; fields[valCol] = newVal;
        let up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), fields);
        if(!up || !up.ok) return json({ok:false, error:"profile update failed"}, 500);
        if(mode !== "active"){
          let cp = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_coupons", "id=eq."+encodeURIComponent(String(coupon.id))+"&used=eq.false", {used:true, used_at: new Date().toISOString()});
          if(!cp || !cp.ok || !Array.isArray(cp.data) || !cp.data.length){
            try{ let rb = {}; rb[col] = oldUntil; rb[valCol] = oldVal; await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), rb); }catch(e){}
            return json({ok:false, error:"coupon already used"}, 409);
          }
        }
        return json({ok:true, kind: kind, until: newUntil, value: newVal, mode: mode});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // v87.17 АДМИН-ТЕСТ: выдать купон бесплатно, без оплаты. ТОЛЬКО is_admin из токена — фронт это не решает, воркер проверяет.
    if(url.pathname === "/loot_admin_grant" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        if(!v.is_admin) return json({ok:false, error:"admin only"}, 403);
        let tid = String(v.telegram_id);
        let kind = String(body.kind||"");
        let kinds = (kind === "all") ? ["glow","boost","title","cover","avatar_fx"] : [kind];
        if(kinds.some(k=>["glow","boost","title","cover","avatar_fx"].indexOf(k)<0)) return json({ok:false, error:"bad kind"}, 400);
        let prof = null;
        try{ let _pr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1"); if(_pr && _pr.ok && Array.isArray(_pr.data) && _pr.data.length) prof = _pr.data[0]; }catch(e){}
        if(!prof) return json({ok:false, error:"no profile"}, 400);
        let out = [];
        for(let k of kinds){ let _gr = await lootGrantOne(tid, k, prof); out.push({kind:k, granted:_gr.granted, label:_gr.label}); }
        return json({ok:true, admin_test:true, granted: out});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // /loot_admin_simulate — ТЕСТ ИГРЫ для админа: та же валидация и тот же барабан, что в /loot_create, но БЕЗ счёта. Игра сразу granted, payload loot_test_.
    if(url.pathname === "/loot_admin_simulate" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        if(!v.is_admin) return json({ok:false, error:"admin only"}, 403);
        let tid = String(v.telegram_id);
        let picksRaw = Array.isArray(body.picks) ? body.picks : [];
        let stake = parseInt(body.stake, 10) || picksRaw.length || 1;
        let picks = [];
        for(let p of picksRaw){ let n = parseInt(p,10); if(n>=1 && n<=25 && picks.indexOf(n)<0) picks.push(n); }
        if(stake < 1 || stake > 24) return json({ok:false, error:"bad stake"}, 400);
        if(picks.length !== stake) return json({ok:false, error:"picks must equal stake"}, 400);
        let _profPre = null;
        try{ let _pp = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=telegram_id&limit=1"); if(_pp && _pp.ok && Array.isArray(_pp.data) && _pp.data.length) _profPre = _pp.data[0]; }catch(e){}
        if(!_profPre) return json({ok:false, error:"no profile"}, 400);
        let drum = lootShuffleDrum();
        let _nonceArr = new Uint8Array(16); crypto.getRandomValues(_nonceArr);
        let _nonce = Array.from(_nonceArr).map(b=>b.toString(16).padStart(2,'0')).join('');
        let drumHash = await lootSha256(_nonce + '|' + JSON.stringify(drum));
        let rnd = new Uint8Array(4); crypto.getRandomValues(rnd);
        let payload = "loot_test_" + Array.from(rnd).map(x=>("0"+x.toString(36)).slice(-2)).join("").replace(/[^a-z0-9]/g,"").slice(0,12);
        let expiresAt = new Date(Date.now() + 24*3600*1000).toISOString();
        let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "boost_loot_games", "", {telegram_id: tid, payload: payload, stake: stake, picks: picks, drum: drum, drum_hash: drumHash, drum_nonce: _nonce, status:"granted", expires_at: expiresAt});
        if(!ins || !ins.ok) return json({ok:false, error:"boost_loot_games insert failed"}, 500);
        let _gameId = (ins && ins.ok && Array.isArray(ins.data) && ins.data.length && ins.data[0].id) ? String(ins.data[0].id) : null;
        let _winIds = [];
        for(let _p of picks){ let _idx = parseInt(_p,10)-1; if(_idx>=0 && _idx<25 && drum[_idx]) _winIds.push(String(drum[_idx])); }
        let _prof = null;
        try{ let _pr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1"); if(_pr && _pr.ok && Array.isArray(_pr.data) && _pr.data.length) _prof = _pr.data[0]; }catch(e){}
        let _labels = [];
        for(let _wid of _winIds){ let _gr = await lootGrantOne(tid, _wid, _prof); _labels.push(_gr.label); }
        return json({ok:true, test:true, game_id: _gameId, wins: _winIds, labels: _labels, drum: drum, drum_hash: drumHash, drum_nonce: _nonce, payload: payload, stake: stake});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    // /stars_admin_grant — Boost-магазин для админа без звёзд. Выдача ТОЙ ЖЕ логикой, что в вебхуке (starsCfg duration, те же PATCH). Строку в stars_payments НЕ создаём.
    if(url.pathname === "/stars_admin_grant" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        if(!v.is_admin) return json({ok:false, error:"admin only"}, 403);
        let tid = String(v.telegram_id);
        let product = String(body.product||"");
        if(["glow","boost","title","cover","avatar_fx"].indexOf(product)<0) return json({ok:false, error:"bad product"}, 400);
        let until = new Date(Date.now() + starsCfg(product).durationMs).toISOString();
        let grantOk = true, grantMsg = "✅ Админ-тест выдан на 1 час!";
        try{
          if(product === "avatar_fx"){
            let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), {avatar_fx_until: until});
            if(!_up || !_up.ok) grantOk = false; grantMsg = "✅ Эффект аватарки включён на 1 час! Рисунок сохранён.";
          } else if(product === "glow"){
            let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), {glow_until: until, glow_color: String(body.glow_color||"JADE")});
            if(!_up || !_up.ok) grantOk = false; grantMsg = "✅ Свечение профиля включено на 1 час!";
          } else if(product === "boost"){
            let pid = String(body.post_id||"");
            if(!pid){ grantOk = false; grantMsg = "❌ Не указан пост для поднятия."; }
            else {
              let _chk = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(pid)+"&select=id&limit=1");
              if(!_chk || !_chk.ok || !Array.isArray(_chk.data) || !_chk.data.length){ grantOk = false; grantMsg = "❌ Пост не найден."; }
              else {
                let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(pid), {boosted_until: until});
                if(!_up || !_up.ok) grantOk = false; grantMsg = "✅ Пост поднят на 1 час!";
              }
            }
          } else if(product === "title"){
            let txt = String(body.title_text||"").trim().split("").filter(function(c){ return c!=="<" && c!==">" && c!=="\n" && c!=="\r"; }).join("");
            if(txt.length < 2 || txt.length > 30){ grantOk = false; grantMsg = "❌ Титул 2-30 символов."; }
            else {
              let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), {stars_title_until: until, stars_title_text: txt});
              if(!_up || !_up.ok) grantOk = false; grantMsg = "✅ Титул включён на 1 час!";
            }
          } else if(product === "cover"){
            let url = String(body.cover_url||"").trim();
            if(!url.startsWith("http") && !url.startsWith("data:image")){ grantOk = false; grantMsg = "❌ Не указана обложка."; }
            else {
              let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(tid), {stars_cover_until: until, stars_cover_url: url});
              if(!_up || !_up.ok) grantOk = false; grantMsg = "✅ Обложка профиля включена на 1 час!";
            }
          }
        }catch(e){ grantOk = false; grantMsg = "❌ Ошибка выдачи: " + String(e); }
        if(!grantOk) return json({ok:false, error: grantMsg}, 400);
        return json({ok:true, admin_test:true, product: product, until: until, message: grantMsg});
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
        let _out = {ok:true, telegram_id: tid, test_mode: STARS_TEST_MODE, glow_until:null, glow_color:null, glow_active:false, title_until:null, title_text:null, title_active:false, cover_until:null, cover_url:null, cover_active:false, avatar_fx_until:null, avatar_fx_active:false, boosted_posts:[]};
        try{
          let _p = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=name,glow_until,glow_color,stars_title_until,stars_title_text,stars_cover_until,stars_cover_url,avatar_fx_until&limit=1");
          if(_p && _p.ok && Array.isArray(_p.data) && _p.data.length){
            let _r = _p.data[0];
            _out.glow_until = _r.glow_until || null; _out.glow_color = _r.glow_color || null;
            if(_out.glow_until && new Date(_out.glow_until).getTime() > _now) _out.glow_active = true;
            _out.avatar_fx_until = _r.avatar_fx_until || null;
            if(_out.avatar_fx_until && new Date(_out.avatar_fx_until).getTime() > _now) _out.avatar_fx_active = true;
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
        let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1");
        if(g && g.ok && Array.isArray(g.data) && g.data.length){
          return json({ok:true, profile: g.data[0], telegram_id: tid, created: false});
        }
        let firstName = String(body.first_name || body.firstName || "").trim().slice(0,50) || "Гость";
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
        let g2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(tid)+"&select=*&limit=1");
        if(g2 && g2.ok && Array.isArray(g2.data) && g2.data.length){
          return json({ok:true, profile: g2.data[0], telegram_id: tid, created: true});
        }
        return json({ok:false, error:"ensure_profile failed"}, 500);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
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
        await _restoreMissing("profiles", snap.profiles);
        await _restoreMissing("posts", snap.posts);
        if(Array.isArray(snap.comments) && snap.comments.length <= 100) await _restoreMissing("comments", snap.comments); else restored["comments"]="skipped_large";
        if(Array.isArray(snap.reactions) && snap.reactions.length <= 100) await _restoreMissing("reactions", snap.reactions); else restored["reactions"]="skipped_large";
        await _restoreMissing("blocked_users", snap.blocked_users);
        try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "audit_log", "", {actor_name:"admin", actor_telegram_id: v.telegram_id, action:"restore_backup", target_type:"backup", target_id: backupId, target_name:"", details:{restored, backup_id: backupId, mode:"missing_only"}}); }catch(e){}
        return json({ok:true, action:"restore_backup", backup_id: backupId, restored, note:"Вернулись только удалённые. Новые данные не удалялись."});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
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
          // v87.13: купон Boost сам применяется на первый одобренный пост
          try{
            let _pr2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "posts", "id=eq."+encodeURIComponent(postId)+"&select=author_name&limit=1");
            let _an = (_pr2 && _pr2.ok && Array.isArray(_pr2.data) && _pr2.data.length) ? String(_pr2.data[0].author_name||"") : "";
            if(_an){
              let _pf = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(_an)+"&select=telegram_id&limit=1");
              let _tidA = (_pf && _pf.ok && Array.isArray(_pf.data) && _pf.data.length) ? String(_pf.data[0].telegram_id||"") : "";
              if(_tidA){
                let _cq = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_coupons", "telegram_id=eq."+encodeURIComponent(_tidA)+"&kind=eq.boost&used=eq.false&expires_at=gt."+encodeURIComponent(new Date().toISOString())+"&order=created_at.asc&select=*&limit=1");
                if(_cq && _cq.ok && Array.isArray(_cq.data) && _cq.data.length){
                  let _untilA = new Date(Date.now() + 1*3600*1000).toISOString();
                  await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(postId), {boosted_until: _untilA});
                  await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_coupons", "id=eq."+encodeURIComponent(String(_cq.data[0].id)), {used:true, used_post_id: postId, used_at: new Date().toISOString()});
                  try{ await _apiTop("sendMessage", {chat_id: _tidA, text: "🚀 Купон Boost применён: твой новый пост поднят на 1 час!"}); }catch(e){}
                }
              }
            }
          }catch(e){}
          await audit("approve_post","post",postId,"",{via:"worker"});
          return json({ok:true, action:"approve_post", post_id: postId});
        }
        if(action === "edit_post"){
          if(!postId) return json({ok:false, error:"no post_id"}, 400);
          let _fields = {};
          let _has = false;
          if(body.tag_name !== undefined){ _fields.tag_name = String(body.tag_name||"").trim().slice(0,100); _has = true; }
          if(body.description !== undefined){ _fields.description = String(body.description||"").trim().slice(0,500); _has = true; }
          if(body.district !== undefined){ _fields.district = String(body.district||"").trim().slice(0,50); _has = true; }
          if(body.crew_name !== undefined){ _fields.crew_name = String(body.crew_name||"").trim().slice(0,50).toUpperCase() || null; _has = true; }
          if(body.writer_name !== undefined){ _fields.writer_name = String(body.writer_name||"").trim().slice(0,50) || null; _has = true; }
          if(body.spot_type !== undefined){ _fields.spot_type = String(body.spot_type||"").trim().slice(0,30) || null; _has = true; }
          if(body.image_url !== undefined){
            let _img = String(body.image_url||"").trim();
            if(!_img) return json({ok:false, error:"empty image_url"}, 400);
            if(!rznIsValidImageUrl(_img)) return json({ok:false, error:"bad image_url"}, 400);
            try{ let _c = await rznCheckImageContentType(_img); if(!_c.ok) return json({ok:false, error:"bad image_url - по ссылке не картинка"}, 400); }catch(e){}
            _fields.image_url = _img; _has = true;
          }
          if(!_has) return json({ok:false, error:"nothing to update"}, 400);
          if(_fields.tag_name !== undefined && !_fields.tag_name) return json({ok:false, error:"no tag"}, 400);
          let r = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(postId), _fields);
          if(!r || !r.ok){
            let _msg = JSON.stringify(r && (r.data||r.error) || "");
            if(_msg.includes("crew_name") || _msg.includes("writer_name") || _msg.includes("spot_type")){
              let _f2 = {};
              if(_fields.tag_name !== undefined) _f2.tag_name = _fields.tag_name;
              if(_fields.description !== undefined) _f2.description = _fields.description;
              if(_fields.district !== undefined) _f2.district = _fields.district;
              if(_fields.image_url !== undefined) _f2.image_url = _fields.image_url;
              if(_fields.crew_name) _f2.tag_name = (_fields.crew_name + " • " + (_fields.writer_name ? _fields.writer_name + " • " : "") + (_f2.tag_name||"")).slice(0,100);
              let r2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(postId), _f2);
              if(!r2 || !r2.ok) return json({ok:false, error:"edit_post failed: "+_msg}, 500);
              await audit("edit_post","post",postId,"",{via:"worker", fields:Object.keys(_f2), fallback:"no crew columns"});
              return json({ok:true, action:"edit_post", post_id: postId, fallback:"no crew columns"});
            }
            return json({ok:false, error:"edit_post failed: "+_msg}, 500);
          }
          await audit("edit_post","post",postId,"",{via:"worker", fields:Object.keys(_fields)});
          return json({ok:true, action:"edit_post", post_id: postId});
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
    if((url.pathname === "/react" || url.pathname === "/comment" || url.pathname === "/delete_comment") && request.method === "POST"){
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
        let fallbackName = String(body.author_name||body.user_name||body.user_id||"").trim().slice(0,30);
        let userName = fallbackName || profName;
        if(!userName) return json({ok:false, error:"no profile name - выбери ник в профиле"}, 400);
        if(userName === "Гость") return json({ok:false, error:"guest not allowed"}, 400);
        async function resolveOwnerId(post){
          try{
            if(!post) return {id:"", name:""};
            let ownerName = String(post.author_name||"");
            if(post.author_id && /^\d+$/.test(String(post.author_id))) return {id: String(post.author_id), name: ownerName};
            if(ownerName){
              let g = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(ownerName)+"&select=telegram_id,name&limit=1");
              if(g && g.ok && Array.isArray(g.data) && g.data.length && g.data[0].telegram_id) return {id: String(g.data[0].telegram_id), name: ownerName};
            }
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
            if(String(ownerId)===String(v.telegram_id) && (!ownerName || ownerName===userName)) return;
            let payload = {user_id: String(ownerId), recipient_tg_id: String(ownerId), recipient_name: ownerName||userName||"Гость", actor_id: String(v.telegram_id), actor_tg_id: String(v.telegram_id), actor_name: userName, type: type, post_id: postId?String(postId):null, comment_id: commentId?String(commentId):null, text: String(text||"").slice(0,500), is_read: false};
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "notifications", "", payload);
          }catch(e){}
        }
        if(url.pathname === "/react"){
          let postId = String(body.post_id||body.pid||"").trim();
          let type = String(body.type||"").trim().slice(0,10);
          if(!postId || !type) return json({ok:false, error:"no post_id/type"}, 400);
          if(!v.is_admin){ try{ let _nowR = Date.now(); let _lastR = _spamReactMap.get(String(v.telegram_id)) || 0; if(_nowR - _lastR < 2000){ return json({ok:false, error:"too fast - подожди 2 сек", retry_after: Math.ceil((2000 - (_nowR - _lastR))/1000)}, 429); } _spamReactMap.set(String(v.telegram_id), _nowR); }catch(e){} }
          let ex = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "reactions", "post_id=eq."+encodeURIComponent(postId)+"&user_id=eq."+encodeURIComponent(userName)+"&type=eq."+encodeURIComponent(type)+"&select=id&limit=1");
          if(ex && ex.ok && Array.isArray(ex.data) && ex.data.length){
            let del = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "reactions", "id=eq."+encodeURIComponent(String(ex.data[0].id)));
            return json({ok:true, action:"react", removed:true, post_id: postId});
          } else {
            let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "reactions", "", {post_id: postId, user_id: userName, type: type, created_at: new Date().toISOString()});
            if(!ins || !ins.ok){
              let ins2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "reactions", "", {post_id: postId, user_id: userName, type: type});
              if(!ins2 || !ins2.ok) return json({ok:false, error:"react insert failed"}, 500);
            }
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
          if(!v.is_admin){ try{ let _nowC = Date.now(); let _lastC = _spamCommentMap.get(String(v.telegram_id)) || 0; if(_nowC - _lastC < 10000){ return json({ok:false, error:"too fast - подожди 10 сек", retry_after: Math.ceil((10000 - (_nowC - _lastC))/1000)}, 429); } let _hist = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "author_name=eq."+encodeURIComponent(userName)+"&select=created_at,text,post_id&order=created_at.desc&limit=5"); if(_hist && _hist.ok && Array.isArray(_hist.data) && _hist.data.length){ let _lastRow = _hist.data[0]; if(_lastRow && _lastRow.created_at){ let _lastTs = new Date(_lastRow.created_at).getTime(); if(!isNaN(_lastTs) && _nowC - _lastTs < 10000){ return json({ok:false, error:"too fast - подожди 10 сек", retry_after: Math.ceil((10000 - (_nowC - _lastTs))/1000)}, 429); } } for(let _r of _hist.data){ if(_r && _r.text === text && String(_r.post_id) === String(postId) && _r.created_at){ let _ts = new Date(_r.created_at).getTime(); if(!isNaN(_ts) && _nowC - _ts < 300000){ return json({ok:false, error:"duplicate - такой коммент уже есть"}, 429); } } } } let _today = new Date(); _today.setHours(0,0,0,0); let _cnt = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "comments", "author_name=eq."+encodeURIComponent(userName)+"&created_at=gte."+encodeURIComponent(_today.toISOString())+"&select=id&limit=1000"); if(_cnt && _cnt.ok && Array.isArray(_cnt.data) && _cnt.data.length >= 100){ return json({ok:false, error:"limit - 100 комментов в сутки, лимит на сегодня исчерпан"}, 429); } _spamCommentMap.set(String(v.telegram_id), _nowC); }catch(e){ if(e && e.status) return e; } }
          let payload = {post_id: postId, author_name: userName, text: text, is_approved: true};
          if(body.parent_id) payload.parent_id = String(body.parent_id);
          let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "comments", "", payload);
          if(!ins || !ins.ok){
            delete payload.parent_id;
            let ins2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "comments", "", payload);
            if(!ins2 || !ins2.ok) return json({ok:false, error:"comment insert failed: "+JSON.stringify(ins && ins.data || "")}, 500);
            ins = ins2;
          }
          let row = (ins.data && Array.isArray(ins.data) && ins.data[0]) ? ins.data[0] : (ins.data||{});
          try{
            let commentId = row && row.id ? String(row.id) : null;
            if(payload.parent_id){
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
    if(url.pathname === "/feed" && request.method === "POST"){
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
    if(url.pathname === "/create_post" && request.method === "POST"){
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
          if(msg.includes("spot_type")){
            delete payload.spot_type;
            payload.description = (payload.description||"") + (spot ? " ["+spot+"]" : "");
            ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "posts", "", payload);
            msg = JSON.stringify(ins && ins.data || "");
          }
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
        let oldName = String(body.old_name||body.author_name||"").trim().slice(0,50);
        let newName = String(body.new_name||body.name||"").trim().slice(0,50);
        if(!newName) return json({ok:false, error:"no new_name"}, 400);
        if(newName==="Гость") return json({ok:false, error:"bad name"}, 400);
        if(newName.includes("<") || newName.includes(">") || newName.includes("javascript:")) return json({ok:false, error:"bad name"}, 400);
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
          if(!rznIsValidImageUrl(cover)) return json({ok:false, error:"bad cover_url - нужна прямая ссылка https:// на картинку .jpg/.png/.webp/.gif"}, 400);
        }
        let avatar = (body.avatar_url===null) ? null : (body.avatar_url===undefined ? undefined : String(body.avatar_url||"").trim().slice(0,2000));
        if(avatar){
          if(!rznIsValidImageUrl(avatar)) return json({ok:false, error:"bad avatar_url - нужна прямая ссылка https:// на картинку .jpg/.png/.webp/.gif"}, 400);
        }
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
        let isDupRename = !!(byOld && own && String(byOld.id)!==String(own.id) && !byOld.telegram_id && oldName && String(oldName)!==String(own.name||""));
        let _alreadyAtTarget = !!(own && String(own.name||"")===String(newName));
        let _dupAlreadyAtTarget = !!(byOld && String(byOld.name||"")===String(newName));
        let _reqId53 = String(body.request_id||"").slice(0,80);
        if(_reqId53 && own && String(own.last_save_request_id||"")===_reqId53){
          return json({ok:true, action:"save_profile", profile: own, renamed: false, already_renamed: true, old_name: oldName, new_name: newName, note:"Повтор того же сохранения (тот же request_id), не засчитано дважды."});
        }
        let _isBioOnly53 = !!(own && String(own.name||"")===String(newName));
        let effectiveOld = own ? String(own.name||"") : oldName;
        if(isDupRename) effectiveOld = oldName;
        if(newName !== effectiveOld){
          let chk = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(newName)+"&select=telegram_id,name&limit=5");
          if(chk && chk.ok && Array.isArray(chk.data)){
            let clash = chk.data.find(function(pr){ let t = String(pr.telegram_id||""); return t && t !== String(v.telegram_id); });
            if(clash) return json({ok:false, error:"name taken - этот ник уже занят"}, 409);
          }
        }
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
          try{
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "author_name=eq."+encodeURIComponent(oldName)+"&author_id=is.null", {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "reactions", "user_id=eq."+encodeURIComponent(oldName), {user_id: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "comments", "author_name=eq."+encodeURIComponent(oldName), {author_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profile_saves", "user_name=eq."+encodeURIComponent(oldName), {user_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "recipient_name=eq."+encodeURIComponent(oldName), {recipient_name: newName});
            await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "actor_name=eq."+encodeURIComponent(oldName), {actor_name: newName});
          }catch(e){}
          return json({ok:true, action:"save_profile", profile: savedProfile, renamed: true, old_name: oldName, new_name: newName, dup_rename: true});
        }
        if(own && own.id){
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
              if(_isBioOnly53){
                return json({ok:true, action:"save_profile", profile: own, renamed: false, already_renamed: true, old_name: oldName, new_name: newName, note:"Био-only сейв: имя не менялось, лимит не применяется. Если био не сохранилось — выполни FIX.sql (триггер в базе старый)."});
              }
              return json({ok:false, error:"rename_too_soon", message:"Переименоваться можно 1 раз в сутки. Ты уже переименовывался сегодня, попробуй завтра."}, 429);
            }
            return json({ok:false, error:"save_profile failed: "+_e}, 500);
          }
          savedProfile = (up.data && Array.isArray(up.data) && up.data[0]) ? up.data[0] : own;
          if(_reqId53 && savedProfile && savedProfile.id){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "id=eq."+encodeURIComponent(String(savedProfile.id)), {last_save_request_id: _reqId53}); }catch(e){} }
        } else {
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
          let chk2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "name=eq."+encodeURIComponent(newName)+"&select=id&limit=1");
          if(chk2 && chk2.ok && Array.isArray(chk2.data) && chk2.data.length) return json({ok:false, error:"name taken - этот ник уже занят"}, 409);
          let payload = Object.assign({}, fields, {telegram_id: String(v.telegram_id), titles: [], is_legend: false, bonus_xp: 0});
          payload.name = newName;
          let ins = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "POST", "profiles", "on_conflict=name", payload);
          if(!ins || !ins.ok) return json({ok:false, error:"save_profile failed: "+JSON.stringify(ins && (ins.data||ins.error) || "")}, 500);
          savedProfile = (ins.data && Array.isArray(ins.data) && ins.data[0]) ? ins.data[0] : payload;
        }
        if(effectiveOld && effectiveOld !== newName){
          try{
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
    if(url.pathname === "/send" && request.method === "POST"){
      try{
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let body = await request.json().catch(()=>({}));
        let data = body;
        if(data && typeof data === "object" && data.data && typeof data.data === "object") data = data.data;
        let initData = data.initData || "";
        let user = null;
        let _vv = null;
        if(token){
          _vv = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
          let vv = _vv;
          if(vv.ok) user = {id: String(vv.telegram_id)};
          else return json({ok:false, error: vv.error || "invalid token", blocked: !!vv.blocked, revoked: !!vv.revoked}, 401);
        }
        if(!user && initData){
          if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set"}, 500);
          user = await verifyInitData(initData, BOT_TOKEN);
        }
        if(!user) return json({ok:false, error:"no auth (need token or initData)"}, 401);
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set in env"}, 500);
        // v87.18 FIX: admin flag survives both auth paths (token vv.is_admin OR initData ADMIN_ID match).
        let _isAdminSend = (String(user.id) === String(ADMIN_ID)) || !!(_vv && _vv.is_admin);
        // v87.18 /send: TWO branches, never mixed.
        // Branch A (channel+forum): front sendToChannel sends {author, title, crew, photo, comment} - NO message/text.
        // Branch B (DM): notifications/stars send {message|text} - NO photo/title.
        let text = data.message || data.text || "";
        let photo = data.photo || data.photo_url || data.image_url || "";
        let title = data.title || data.tag || "";
        if(photo || title){
          // --- Branch A: channel + forum. One bot, two places. ADMIN ONLY: public channel, no spam. ---
          if(!_isAdminSend) return json({ok:false, error:"admin only"}, 403);
          if(!photo) return json({ok:false, error:"no photo"}, 400);
          const CHANNEL = "@rzn_graffiti_archive";
          const THREADS_MAP = {"JUST":19,"ДЖАСТ":5,"NGL":6,"HGK":7,"ОПА":342,"OPA":342};
          let author = String(data.author || "").trim();
          let crew = String(data.crew || "").trim();
          let comment = String(data.comment || data.year || data.description || "").trim();
          let tag = String(title || "").trim();
          // Caption: clean card, no discussion. Same shape as front expects.
          let capLines = [];
          if(tag) capLines.push("#" + tag.replace(/^#+/, ""));
          if(author) capLines.push("Автор: " + author);
          if(crew) capLines.push("Команда: " + crew);
          if(comment) capLines.push(comment);
          // v87.19 HASHTAGS: restore old caption format - hashtag line was lost in v87.18.
          // Old post: "#ДЖАС #Just2016 #Just" = #author #crew+year #crew (+ #tag if new).
          let _cleanTag = s => String(s||"").replace(/[^\p{L}\p{N}_]/gu, "");
          let _yearM = String(comment).match(/(19|20)\d{2}/);
          let _yearH = _yearM ? _yearM[0] : "";
          let _tags = [];
          for(let _h of [_cleanTag(author), (_yearH && crew) ? _cleanTag(crew) + _yearH : "", _cleanTag(crew), _cleanTag(tag)]){
            if(_h && _tags.indexOf(_h) === -1) _tags.push(_h);
          }
          if(_tags.length) capLines.push(_tags.map(h => "#" + h).join(" "));
          let caption = capLines.join("\n") || tag || author || "RZN WALLS";
          caption = String(caption).slice(0, 1024);
          let writer = String(data.writer || "").trim();
          let threadId = null;
          for(let k of [writer, author, crew]){
            if(k && THREADS_MAP[k.toUpperCase()] !== undefined){ threadId = THREADS_MAP[k.toUpperCase()]; break; }
          }
          // Channel: NO thread, public archive-vitrine, read-only.
          let ch = await _apiTop("sendPhoto", {chat_id: CHANNEL, photo: photo, caption: caption});
          // Forum: FORUM_CHAT_ID + message_thread_id from map; if author not in map -> General, no thread, topics NOT created.
          let forumBody = {chat_id: FORUM_CHAT_ID, photo: photo, caption: caption};
          if(threadId !== null) forumBody.message_thread_id = threadId;
          let fo = await _apiTop("sendPhoto", forumBody);
          let chOk = !!(ch && ch.ok), foOk = !!(fo && fo.ok);
          return json({ok: chOk && foOk,
            channel_msg_id: (ch && ch.result && ch.result.message_id) || null,
            forum_msg_id: (fo && fo.result && fo.result.message_id) || null,
            channel: {ok: chOk, description: (ch && (ch.description || ch.error)) || (chOk ? "ok" : "unknown")},
            forum: {ok: foOk, description: (fo && (fo.description || fo.error)) || (foOk ? "ok" : "unknown")},
            error: (!chOk || !foOk) ? ("channel: " + ((ch && (ch.description || ch.error)) || "ok") + " | forum: " + ((fo && (fo.description || fo.error)) || "ok")) : undefined});
        }
        // --- Branch B: DM to user (old behaviour, untouched). ---
        if(!text) return json({ok:false, error:"no text"}, 400);
        let chatId = String(user.id);
        let sendRes = await _apiTop("sendMessage", {chat_id: chatId, text: String(text).slice(0, 4000)});
        return json({ok:!!sendRes.ok, result: sendRes.result || sendRes});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    if((url.pathname === "/notifications" || url.pathname === "/mark_notifications_read" || url.pathname === "/delete_notifications" || url.pathname === "/notifications_count") && (request.method === "POST" || request.method === "GET")){
      try{
        let auth = request.headers.get("Authorization") || "";
        let body = await request.json().catch(()=>({}));
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : (body.token || body.session_token || "");
        if(!token) return json({ok:false, error:"no token"}, 401);
        let v = await p6VerifyToken(token, SESSION_SECRET, ADMIN_ID, SUPABASE_URL, SUPABASE_SERVICE_KEY, BLOCKED_IDS_ENV);
        if(!v.ok) return json({ok:false, error: v.error||"invalid"}, 401);
        if(!SUPABASE_URL || !SUPABASE_SERVICE_KEY) return json({ok:false, error:"SUPABASE_URL / SERVICE_ROLE_KEY not set"}, 500);
        let tid = String(v.telegram_id);
        if(url.pathname === "/mark_notifications_read"){
          let ids = Array.isArray(body.ids) ? body.ids : null;
          if(ids && ids.length){
            for(let _id of ids){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "id=eq."+encodeURIComponent(String(_id))+"&user_id=eq."+encodeURIComponent(tid), {is_read: true}); }catch(e){} }
            return json({ok:true, action:"mark_notifications_read"});
          }
          let _all = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "notifications", "user_id=eq."+encodeURIComponent(tid)+"&is_read=eq.false&select=id&limit=100");
          if(_all && _all.ok && Array.isArray(_all.data)){
            for(let _r of _all.data){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "notifications", "id=eq."+encodeURIComponent(String(_r.id)), {is_read: true}); }catch(e){} }
          }
          return json({ok:true, action:"mark_notifications_read"});
        }
        if(url.pathname === "/delete_notifications"){
          if(body.id){
            let _del = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "notifications", "id=eq."+encodeURIComponent(String(body.id))+"&user_id=eq."+encodeURIComponent(tid));
            return json({ok:true, action:"delete_notifications", deleted_id: body.id});
          }
          let _sel = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "notifications", "user_id=eq."+encodeURIComponent(tid)+"&select=id&limit=1000");
          if(_sel && _sel.ok && Array.isArray(_sel.data)){
            for(let _r of _sel.data){ try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "DELETE", "notifications", "id=eq."+encodeURIComponent(String(_r.id))); }catch(e){} }
          }
          return json({ok:true, action:"delete_notifications"});
        }
        let q = "user_id=eq."+encodeURIComponent(tid);
        if(url.pathname === "/notifications_count"){
          q = "user_id=eq."+encodeURIComponent(tid)+"&is_read=eq.false&select=id";
          let res = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "notifications", q);
          let c = (res && res.ok && Array.isArray(res.data)) ? res.data.length : 0;
          return json({ok:true, unread_count: c, telegram_id: tid});
        }
        q = "user_id=eq."+encodeURIComponent(tid)+"&select=*&order=created_at.desc&limit=50";
        let res = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "notifications", q);
        if(!res || !res.ok) return json({ok:false, error:"notifications read failed"}, 500);
        return json({ok:true, notifications: res.data||[], telegram_id: tid});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }
    if(request.method === "POST" && (url.pathname === "/" || url.pathname === "")){
      try{
        if(WEBHOOK_SECRET){
          let secretHeader = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
          if(secretHeader !== WEBHOOK_SECRET) return new Response("forbidden", {status:403});
        }
        let upd = await request.json().catch(()=>null);
        if(!upd) return new Response("ok", {status:200});
        if(upd.message){
          let msg = upd.message;
          let chatId = msg.chat ? String(msg.chat.id) : "";
          let text = String(msg.text||"").trim();
          if(text === "/start"){
            await _apiTop("sendMessage", {chat_id: chatId, text: "Привет! Это RZN WALLS — граффити-лента. Открой приложение по кнопке ниже."});
            return new Response("ok", {status:200});
          }
        }
        if(upd.message && upd.message.successful_payment){
          let _pay = upd.message.successful_payment;
          let _payload = String(_pay.invoice_payload||"");
          let _tid2 = String(upd.message.from && upd.message.from.id ? upd.message.from.id : "");
          let _total = Number(_pay.total_amount || 0);
          let _curr = String(_pay.currency || "");
          let _chargeId = String(_pay.telegram_payment_charge_id || "");
          let _provChargeId = String(_pay.provider_payment_charge_id || "");
          let _updId = String(upd.update_id || "");
          if(_payload.startsWith("loot_")){
            let _gRow = null;
            try{
              let _qr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_games", "payload=eq."+encodeURIComponent(_payload)+"&select=*&limit=1");
              if(_qr && _qr.ok && Array.isArray(_qr.data) && _qr.data.length) _gRow = _qr.data[0];
            }catch(e){}
            if(!_gRow){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Ошибка: игра не найдена в базе. Напиши админу."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            if(_gRow.status === "granted"){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "Уже выдано по этому счёту"}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // CANCELLED НЕ МОЛЧИТ: игра отменена — говорим юзеру, приз не выдаём
            if(_gRow.status === "cancelled"){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Игра отменена, приз не выдан. Напиши админу — вернём звёзды."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // ДОВОДКА granting: если статус granting и charge_id совпадает — первый вебхук упал после захвата,
            // доводим выдачу в этом вебхуке. granting с чужим charge_id — чужой захват, выходим.
            let _recovering = (_gRow.status === "granting" && _gRow.telegram_payment_charge_id && String(_gRow.telegram_payment_charge_id) === _chargeId);
            // РАННИЙ ВЫХОД: failed / granting (чужой) / прочее — не выдаём
            if(_gRow.status !== "pending" && _gRow.status !== "paid" && !_recovering){
              return new Response("ok", {status:200});
            }
            // ПЛАТЕЛЬЩИК == ВЛАДЕЛЕЦ ИГРЫ: приз только владельцу
            if(String(_gRow.telegram_id||"") !== String(_tid2||"")){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Этот счёт создан другим игроком. Приз не выдан."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // СРОК: оплата после expires_at — отказ, приз не выдаём
            if(_gRow.expires_at && Date.now() > new Date(_gRow.expires_at).getTime()){
              try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id)), {status:"failed"}); }catch(e){}
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Время игры вышло. Приз не выдан."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            let _sameCharge = !!(_gRow.telegram_payment_charge_id && String(_gRow.telegram_payment_charge_id) === _chargeId) || _recovering;
            // Сумма: застрявший paid с тем же charge_id уже проверялся — не перепроверяем, иначе зависнет
            if(!_sameCharge && (_curr !== "XTR" || _total !== Number(_gRow.stake||0))){
              try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&status=eq.pending", {status:"failed", telegram_payment_charge_id: _chargeId}); }catch(e){}
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Сумма платежа не совпала. Напиши админу."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // ШАГ 1 — pending -> paid (только если ещё pending; застрявший paid пропускает этот шаг)
            if(_gRow.status === "pending" && !_sameCharge){
              let _paidPatch = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&status=eq.pending", {status:"paid", telegram_payment_charge_id: _chargeId, provider_payment_charge_id: _provChargeId});
              let _paidOk = _paidPatch && _paidPatch.ok && Array.isArray(_paidPatch.data) && _paidPatch.data.length > 0;
              if(!_paidOk){
                try{ let _re = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&select=status&limit=1"); if(_re && _re.ok && Array.isArray(_re.data) && _re.data.length && (_re.data[0].status === "granted" || _re.data[0].status === "granting")) return new Response("ok", {status:200}); }catch(e){}
              }
            }
            // ШАГ 2 — ЗАХВАТ ВЫДАЧИ ДО ВЫДАЧИ: paid -> granting с условием status=eq.paid. При доводке захват уже наш — пропускаем.
            if(!_recovering){
            // 0 строк = захват проиграли (другой вебхук уже выдаёт) — выходим, двойной выдачи нет.
            let _cap = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&status=eq.paid", {status:"granting", telegram_payment_charge_id: _chargeId, provider_payment_charge_id: _provChargeId});
            let _capOk = _cap && _cap.ok && Array.isArray(_cap.data) && _cap.data.length > 0;
            if(!_capOk){
              try{ let _re2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&select=status&limit=1"); if(_re2 && _re2.ok && Array.isArray(_re2.data) && _re2.data.length && (_re2.data[0].status === "granting" || _re2.data[0].status === "granted")) return new Response("ok", {status:200}); }catch(e){}
              return new Response("ok", {status:200});
            }
            }
            // ШАГ 3 — ПРОВЕРКА drum_hash ПЕРЕД ВЫДАЧЕЙ: sha256(nonce + '|' + drum) должен совпасть. Не сошёлся — в failed, выдачи нет.
            let _hashOk = false;
            try{
              let _recalc = await lootSha256(String(_gRow.drum_nonce||"") + '|' + JSON.stringify(_gRow.drum||[]));
              _hashOk = (_recalc === String(_gRow.drum_hash||""));
            }catch(e){ _hashOk = false; }
            if(!_hashOk){
              try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&status=eq.granting", {status:"failed"}); }catch(e){}
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Проверка честности игры не прошла. Приз не выдан. Напиши админу."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // ШАГ 4 — ВЫДАЧА (только победитель захвата): выигрыш пересчитываем на СЕРВЕРЕ из drum + picks
            let _ownerId = String(_gRow.telegram_id||_tid2);
            let _drum = _gRow.drum || [];
            let _picks = _gRow.picks || [];
            let _winIds = [];
            for(let _p of _picks){ let _idx = parseInt(_p,10)-1; if(_idx>=0 && _idx<25 && _drum[_idx]) _winIds.push(String(_drum[_idx])); }
            let _prof = null;
            try{ let _pr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "profiles", "telegram_id=eq."+encodeURIComponent(_ownerId)+"&select=*&limit=1"); if(_pr && _pr.ok && Array.isArray(_pr.data) && _pr.data.length) _prof = _pr.data[0]; }catch(e){}
            let _labels = [];
            for(let _wid of _winIds){ let _gr = await lootGrantOne(_ownerId, _wid, _prof); _labels.push(_gr.label); }
            let _wins = _winIds;
            // ШАГ 5 — granting -> granted. Дубликат теперь невозможен: второй вебхук не прошёл захват.
            try{ await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "boost_loot_games", "id=eq."+encodeURIComponent(String(_gRow.id))+"&status=eq.granting", {status:"granted", wins: _wins}); }catch(e){}
            if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: _winIds.length ? ("🎰 BOOST LOOT: ВЫИГРЫШ!\n" + _labels.join("\n")) : "🎰 BOOST LOOT: мимо. В следующий раз повезёт!"}); }catch(e){} }
            return new Response("ok", {status:200});
          }
          if(_payload.startsWith("stars_")){
            let _pRow = null;
            try{
              let _qr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "stars_payments", "invoice_payload=eq."+encodeURIComponent(_payload)+"&select=*&limit=1");
              if(_qr && _qr.ok && Array.isArray(_qr.data) && _qr.data.length) _pRow = _qr.data[0];
            }catch(e){}
            if(!_pRow){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Ошибка: платёж не найден в базе. Напиши админу."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            if(_pRow.status === "granted"){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "Уже выдано по этому счёту"}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // STARS ДОВОДКА granting: статус granting и тот же charge_id — первый вебхук упал после захвата, доводим выдачу здесь.
            let _recoveringStars = (_pRow.status === "granting" && _pRow.telegram_payment_charge_id && String(_pRow.telegram_payment_charge_id) === _chargeId);
            // РАННИЙ ВЫХОД: failed / cancelled / granting (выдаёт другой вебхук) — не выдаём
            if(_pRow.status !== "pending" && _pRow.status !== "paid" && !_recoveringStars){
              return new Response("ok", {status:200});
            }
            // STARS: ПЛАТЕЛЬЩИК == ВЛАДЕЛЕЦ СТРОКИ, как в loot
            if(String(_pRow.telegram_id||"") !== String(_tid2||"")){
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Этот счёт создан другим игроком. Приз не выдан."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            let _prod = String(_pRow.product||"");
            let _cfg = starsCfg(_prod);
            let _starsSameCharge = !!(_pRow.telegram_payment_charge_id && String(_pRow.telegram_payment_charge_id) === _chargeId);
            if(!_starsSameCharge && (_curr !== "XTR" || _total !== _cfg.price)){
              try{
                await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&status=eq.pending", {status:"failed", telegram_payment_charge_id: _chargeId});
              }catch(e){}
              if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "❌ Сумма платежа не совпала. Напиши админу."}); }catch(e){} }
              return new Response("ok", {status:200});
            }
            // ШАГ 1 — pending -> paid (застрявший paid пропускает)
            if(_pRow.status === "pending" && !_starsSameCharge){
              let _sp = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&status=eq.pending", {status:"paid", telegram_payment_charge_id: _chargeId, provider_payment_charge_id: _provChargeId});
              let _spOk = _sp && _sp.ok && Array.isArray(_sp.data) && _sp.data.length > 0;
              if(!_spOk){
                try{ let _sr = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&select=status&limit=1"); if(_sr && _sr.ok && Array.isArray(_sr.data) && _sr.data.length && (_sr.data[0].status === "granted" || _sr.data[0].status === "granting")) return new Response("ok", {status:200}); }catch(e){}
              }
            }
            // ШАГ 2 — ЗАХВАТ ВЫДАЧИ ДО ВЫДАЧИ: paid -> granting. При доводке захват уже наш — пропускаем. 0 строк — выходим, двойной выдачи нет.
            if(!_recoveringStars){
            let _scap = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&status=eq.paid", {status:"granting", telegram_payment_charge_id: _chargeId, provider_payment_charge_id: _provChargeId});
            let _scapOk = _scap && _scap.ok && Array.isArray(_scap.data) && _scap.data.length > 0;
            if(!_scapOk){
              try{ let _sr2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "GET", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&select=status&limit=1"); if(_sr2 && _sr2.ok && Array.isArray(_sr2.data) && _sr2.data.length && (_sr2.data[0].status === "granting" || _sr2.data[0].status === "granted")) return new Response("ok", {status:200}); }catch(e){}
              return new Response("ok", {status:200});
            }
            }
            // ШАГ 3 — ВЫДАЧА (только победитель захвата). Владелец — из строки, не из плательщика.
            let _owner2 = String(_pRow.telegram_id||_tid2);
            let _until2 = new Date(Date.now() + _cfg.durationMs).toISOString();
            let _grantOk = true;
            let _grantMsg = "✅ Оплачено!";
            try{
              if(_prod === "avatar_fx_test"){
                let _upFx = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_owner2), {avatar_fx_until: _until2});
                if(!_upFx || !_upFx.ok) _grantOk = false;
                _grantMsg = "✅ Эффект аватарки включён на 1 час! Рисунок сохранён.";
              } else if(_prod === "glow"){
                let _up = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_owner2), {glow_until: _until2, glow_color: String(_pRow.glow_color||"JADE")});
                if(!_up || !_up.ok) _grantOk = false;
                _grantMsg = "✅ Свечение профиля включено на 1 час!";
              } else if(_prod === "boost"){
                if(!_pRow.post_id){ _grantOk = false; _grantMsg = "❌ Не указан пост для поднятия. Напиши админу."; }
                else {
                  let _up2 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "posts", "id=eq."+encodeURIComponent(String(_pRow.post_id)), {boosted_until: _until2});
                  if(!_up2 || !_up2.ok) _grantOk = false;
                  _grantMsg = "✅ Пост поднят на 1 час!";
                }
              } else if(_prod === "title"){
                if(!_pRow.title_text){ _grantOk = false; _grantMsg = "❌ Не указан титул. Напиши админу."; }
                else {
                  let _up3 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_owner2), {stars_title_until: _until2, stars_title_text: String(_pRow.title_text)});
                  if(!_up3 || !_up3.ok) _grantOk = false;
                  _grantMsg = "✅ Титул включён на 1 час!";
                }
              } else if(_prod === "cover"){
                if(!_pRow.cover_url){ _grantOk = false; _grantMsg = "❌ Не указана обложка. Напиши админу."; }
                else {
                  let _up4 = await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "profiles", "telegram_id=eq."+encodeURIComponent(_owner2), {stars_cover_until: _until2, stars_cover_url: String(_pRow.cover_url)});
                  if(!_up4 || !_up4.ok) _grantOk = false;
                  _grantMsg = "✅ Обложка профиля включена на 1 час!";
                }
              } else { _grantOk = false; _grantMsg = "❌ Неизвестный товар."; }
            }catch(e){ _grantOk = false; _grantMsg = "❌ Ошибка выдачи: " + String(e); }
            // ШАГ 4 — granting -> granted (или granting -> failed при ошибке выдачи)
            try{
              if(_grantOk) await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&status=eq.granting", {status:"granted"});
              else await sbRest(SUPABASE_URL, SUPABASE_SERVICE_KEY, "PATCH", "stars_payments", "id=eq."+encodeURIComponent(String(_pRow.id))+"&status=eq.granting", {status:"failed"});
            }catch(e){}
            if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: _grantMsg}); }catch(e){} }
            return new Response("ok", {status:200});
          }
          if(_tid2) { try{ await _apiTop("sendMessage", {chat_id: _tid2, text: "Спасибо за оплату!"}); }catch(e){} }
          return new Response("ok", {status:200});
        }
        return new Response("ok", {status:200});
      }catch(e){ return new Response("ok", {status:200}); }
    }
    return json({ok:false, error:"not found", path: url.pathname}, 404);
  }
};

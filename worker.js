// P4 VALIDATION 03.12.2026: валидация на воркере — /auth, /send, webhook. Без этого можно было слать в канал что угодно напрямую.
// FIX_SECURITY 02.12.2026: CORS только rzn-walls.pages.dev, сессия 7 дней, SESSION_SECRET fail-closed, webhook secret, rate-limit /auth

// RZN v16 UNIFIED Worker - принимает оба формата токена (new hex + old base64) - BOT_TOKEN только из env, проверка Telegram initData
// В Cloudflare Dashboard -> Workers -> rzn-forwarder -> Settings -> Variables:
//  BOT_TOKEN = только из переменных Cloudflare, в коде НЕТ
//  ADMIN_TELEGRAM_ID = твой Telegram ID, только в переменных Cloudflare
//  SESSION_SECRET = только в переменных Cloudflare

// FIX_SECURITY: rate-limit для /auth, best-effort (per isolate)
let _rlMap = new Map();
function rznRateLimit(ip, limit, windowMs){
  let now = Date.now();
  let rec = _rlMap.get(ip);
  if(!rec || now - rec.start > windowMs){ _rlMap.set(ip, {start: now, count: 1}); return true; }
  rec.count++;
  if(rec.count > limit) return false;
  return true;
}
const FORUM_CHAT_ID = "-1003905818473";

// === P4: валидация ===
function rznCleanStr(v, maxLen, opts={}){
  // opts: {allowEmpty:false, allowNewline:false}
  if(typeof v !== 'string') return null;
  let s = v.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
  if(!opts.allowNewline) s = s.replace(/[\r\n]+/g, ' ').trim();
  if(!opts.allowEmpty && !s) return null;
  if(s.length > maxLen) return null;
  // Не даем вставить HTML / скрипты в подпись Telegram
  if(/[<>]/.test(s)) return null;
  return s;
}
function rznIsPrivateHost(host){
  let h = (host||'').toLowerCase();
  if(h==='localhost' || h.endsWith('.localhost') || h==='metadata.google.internal') return true;
  // IPv4 private / loopback / link-local / metadata
  let m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if(m){
    let a=parseInt(m[1]), b=parseInt(m[2]);
    if(a===10) return true;
    if(a===127) return true;
    if(a===169 && b===254) return true;
    if(a===192 && b===168) return true;
    if(a===172 && b>=16 && b<=31) return true;
    if(a===0) return true;
  }
  if(h.includes('169.254.')) return true;
  return false;
}
function rznValidPhotoUrl(u){
  if(typeof u !== 'string' || !u || u.length>2048) return false;
  let parsed;
  try{ parsed = new URL(u); }catch(e){ return false; }
  if(parsed.protocol !== 'https:') return false;
  if(parsed.username || parsed.password) return false;
  if(rznIsPrivateHost(parsed.hostname)) return false;
  // Только картинки, иначе воркер мог бы скачать что угодно по чужому URL (SSRF)
  let path = parsed.pathname.toLowerCase();
  if(!(path.endsWith('.jpg') || path.endsWith('.jpeg') || path.endsWith('.png') || path.endsWith('.webp'))) return false;
  return true;
}
function rznBodyTooLarge(request, maxBytes){
  try{
    let len = request.headers.get('Content-Length');
    if(len && parseInt(len,10) > maxBytes) return true;
  }catch(e){}
  return false;
}

function json(data, status=200){
  return new Response(JSON.stringify(data), { status, headers: {"Content-Type":"application/json", "Access-Control-Allow-Origin":"https://rzn-walls.pages.dev", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization", "X-Content-Type-Options":"nosniff", "X-Frame-Options":"DENY", "Referrer-Policy":"no-referrer"} });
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
    // P4: проверка срока - не старше 24ч и не из будущего
    let authDate = parseInt(params.get("auth_date")||"0");
    if(!authDate || authDate > Date.now()/1000 + 60) return null;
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

async function makeSessionToken(telegramId, sessionSecret){
  let payload = telegramId + "." + Math.floor(Date.now()/1000);
  let sig = await hmacSha256(new TextEncoder().encode(sessionSecret), payload);
  return payload + "." + toHex(sig).slice(0,32);
}

export default {
  async fetch(request, env, ctx){
    const BOT_TOKEN = env.BOT_TOKEN || "";
    const SESSION_SECRET = env.SESSION_SECRET || "";
    const ADMIN_ID = String(env.ADMIN_TELEGRAM_ID || "");
    const WEBHOOK_SECRET = env.TELEGRAM_WEBHOOK_SECRET || "";

    if(request.method === "OPTIONS") return new Response(null, {status:204, headers:{"Access-Control-Allow-Origin":"https://rzn-walls.pages.dev", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization", "Access-Control-Max-Age":"86400"}});

    const url = new URL(request.url);
    // FIX_SECURITY: без SESSION_SECRET - fail closed
    if((url.pathname === "/auth" || url.pathname === "/send") && !SESSION_SECRET){ return json({ok:false, error:"SESSION_SECRET not set"}, 500); }

    // === /health - проверка переменных ===
    if((url.pathname === "/" || url.pathname === "/health") && request.method === "GET"){
      return json({ok:true, version:"v17 P4 VALIDATION", auth:"ready", has_admin: !!ADMIN_ID});
    }

    // === /auth - проверка Telegram initData, выдача session ===
    if(url.pathname === "/auth" && request.method === "POST"){
      try{
        if(rznBodyTooLarge(request, 65536)) return json({ok:false, error:"body too large"}, 413);
        let body = await request.json().catch(()=>({}));
        // P4: initData должен быть строкой, не объектом и не гигантским
        if(typeof body.initData !== 'string' || !body.initData || body.initData.length > 4096) return json({ok:false, error:"bad initData"}, 400);
        let initData = body.initData;
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set in env"}, 500);
        let _ip = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
        if(!rznRateLimit(_ip, 30, 60000)) return json({ok:false, error:"too many requests"}, 429);
        let user = await verifyInitData(initData, BOT_TOKEN);
        if(!user) return json({ok:false, error:"invalid initData"}, 401);
        let token = await makeSessionToken(String(user.id), SESSION_SECRET);
        let isAdmin = String(user.id)===ADMIN_ID; return json({ok:true, telegram_id: String(user.id), first_name: user.first_name||"", username: user.username||"", is_admin: isAdmin, isAdmin: isAdmin, session_token: token, token: token});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === /send - отправка в канал + архив форум, только по сессии админа ===
    // P4: rate-limit + валидация всех полей, иначе в канал можно было слать что угодно
    if(url.pathname === "/send" && request.method === "POST"){
      try{
        if(rznBodyTooLarge(request, 32768)) return json({ok:false, error:"body too large"}, 413);
        let _ipSend = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
        if(!rznRateLimit('send:'+_ipSend, 10, 60000)) return json({ok:false, error:"too many sends"}, 429);
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if(!token) return json({ok:false, error:"no token"}, 401);
        // token = telegramId.timestamp.sig (sig = HMAC(SESSION_SECRET, telegramId.timestamp).slice 0,32)
        let parts = token.split(".");
        if(parts.length!==3) return json({ok:false, error:"bad token"}, 401);
        let payload = parts[0] + "." + parts[1];
        // NEW format: hex HMAC slice 0,32
        let sigNew = await hmacSha256(new TextEncoder().encode(SESSION_SECRET), payload);
        let expectNew = toHex(sigNew).slice(0,32);
        // OLD v16 format: base64url of full HMAC
        let sigOldBytes = sigNew;
        let sigOldB64 = btoa(String.fromCharCode(...new Uint8Array(sigOldBytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/, "");
        let sigOk = (parts[2] === expectNew) || (parts[2] === sigOldB64);
        if(!sigOk) return json({ok:false, error:"bad sig"}, 401);
        // FIX_SECURITY: сессия живет 7 дней, украденный токен не вечный
        let _ts = parseInt(parts[1]||"0", 10);
        if(!_ts || (Date.now()/1000 - _ts) > 86400*7) return json({ok:false, error:"token expired"}, 401);
        if(String(parts[0]) !== ADMIN_ID) return json({ok:false, error:"not admin"}, 403);
        let body = await request.json().catch(()=>({}));
        if(!body || typeof body !== 'object' || Array.isArray(body)) return json({ok:false, error:"bad body"}, 400);
        // P4: каждое поле проверяем по типу и длине, иначе Telegram подпись могла содержать HTML / управляющие символы
        let author = rznCleanStr(body.author, 40);
        if(!author) return json({ok:false, error:"bad author"}, 400);
        let title = rznCleanStr(body.title || body.tag, 60);
        if(!title) return json({ok:false, error:"bad title"}, 400);
        let crew = body.crew ? rznCleanStr(body.crew, 20, {allowEmpty:true}) : "";
        if(body.crew && crew===null) return json({ok:false, error:"bad crew"}, 400);
        let photo = body.photo || body.imgUrl || body.image_url || "";
        if(typeof photo !== 'string' || !rznValidPhotoUrl(photo)) return json({ok:false, error:"bad photo url, only https image"}, 400);
        let comment = body.comment || body.year || "";
        if(comment){
          let _c = rznCleanStr(String(comment), 200, {allowEmpty:true});
          if(_c===null) return json({ok:false, error:"bad comment"}, 400);
          comment = _c;
        } else comment = "";
        let cap = (crew?`👥 ${crew} `:'') + `🎨 ${title} | ${comment}\n👤 ${author}`;
        // Telegram caption лимит 1024, режем, а не даем упасть sendPhoto
        if(cap.length > 1024) cap = cap.slice(0, 1021) + '...';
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
              // P4: fallback скачивает только проверенный https image URL, max 10MB, timeout 10s
              let _ctrl = new AbortController();
              let _to = setTimeout(()=>{ try{_ctrl.abort();}catch(e){} }, 10000);
              let pr = await fetch(photo, {signal:_ctrl.signal, headers:{'User-Agent':'RZN-forwarder'}});
              clearTimeout(_to);
              if(!pr.ok) return j;
              let _ct = (pr.headers.get('Content-Type')||'').toLowerCase();
              if(_ct && !_ct.startsWith('image/')) return j;
              let _cl = pr.headers.get('Content-Length');
              if(_cl && parseInt(_cl,10) > 10*1024*1024) return j;
              let buf = await pr.arrayBuffer();
              if(buf.byteLength > 10*1024*1024) return j;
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
      return new Response("v17 P4 VALIDATION ok - /auth ready", {status:200});
    }

    // FIX_SECURITY + P4: если задан TELEGRAM_WEBHOOK_SECRET - принимаем вебхук только с этим заголовком от Telegram
    if(WEBHOOK_SECRET){
      let _h = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if(_h !== WEBHOOK_SECRET) return new Response("forbidden", {status:403});
    }
    // P4: webhook тело не больше 64KB, rate-limit
    if(rznBodyTooLarge(request, 65536)) return new Response("too large", {status:413});
    try{
      let _ipWh = request.headers.get("CF-Connecting-IP") || "unknown";
      if(!rznRateLimit('webhook:'+_ipWh, 60, 60000)) return new Response("too many", {status:429});
      const update = await request.json();
      if(!update || typeof update !== 'object') return new Response("ok", {status:200});
      if(update.pre_checkout_query){
        await api("answerPreCheckoutQuery", {pre_checkout_query_id: update.pre_checkout_query.id, ok:true});
        return new Response("ok", {status:200});
      }
      if(update.callback_query){
        const cb = update.callback_query;
        const data = cb.data || "";
        const chatId = cb.message?.chat?.id || cb.from.id;
        const msgThread = cb.message?.message_thread_id;
        if(data.startsWith("donate_")){
          const amount = parseInt(data.split("_")[1]);
          // P4: только 4 суммы, иначе можно было выставить счёт на любую сумму
          if(![50,150,300,500].includes(amount)){ await api("answerCallbackQuery", {callback_query_id: cb.id, text:"Неверная сумма"}); return new Response("ok", {status:200}); }
          const tiers = {50:{title:"WRITER — RZN", desc:"Бейдж у ника"},150:{title:"BOMBER — RZN", desc:"Цветной ник + без модерации"},300:{title:"KING — RZN", desc:"Приватный архив + стена почёта"},500:{title:"LEGEND — RZN", desc:"Всё + оцифровка плёнок и зин"}};
          const t = tiers[amount];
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
        // P4: payload должен быть donate_<сумма> из whitelist, иначе не выдаем уровень
        if(typeof pay.invoice_payload !== 'string' || !pay.invoice_payload.startsWith('donate_')) return new Response("ok", {status:200});
        let _payAmt = parseInt(pay.invoice_payload.split('_')[1]);
        if(![50,150,300,500].includes(_payAmt) || _payAmt !== pay.total_amount) return new Response("ok", {status:200});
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
        if(typeof update.message.text !== 'string' && update.message.text !== undefined) return new Response("ok", {status:200});
        const text = (update.message.text||"").trim();
        if(text.length > 4096) return new Response("ok", {status:200});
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
  }
};

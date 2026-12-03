// FIX_SECURITY_P2 03.12.2026: P2 пункт 1 + 2. /send требует свежий initData + сверка с токеном, rate-limit по Telegram ID, валидация полей. База: FIX_SECURITY_HASHTAGS. FIX_SECURITY + хештеги обратно (#CREW #TitleYear #Title). CORS только rzn-walls.pages.dev, сессия 7 дней, SESSION_SECRET fail-closed, webhook secret, rate-limit /auth

// RZN v16 UNIFIED Worker - принимает оба формата токена (new hex + old base64) - BOT_TOKEN только из env, проверка Telegram initData
// В Cloudflare Dashboard -> Workers -> rzn-forwarder -> Settings -> Variables:
//  BOT_TOKEN = только из переменных Cloudflare, в коде НЕТ
//  ADMIN_TELEGRAM_ID = твой Telegram ID, только в переменных Cloudflare
//  SESSION_SECRET = только в переменных Cloudflare

// FIX_SECURITY: rate-limit для /auth, best-effort (per isolate)
let _rlMap = new Map();
let _sendMap = new Map();
function rznRateLimitById(tid, limit, windowMs){
  let now = Date.now();
  let rec = _sendMap.get(tid);
  if(!rec || now - rec.start > windowMs){ _sendMap.set(tid, {start: now, count: 1}); return true; }
  rec.count++;
  if(rec.count > limit) return false;
  return true;
}
function cleanInput(s, maxLen){
  let v = String(s || '').trim();
  if(v.length > maxLen) v = v.slice(0, maxLen);
  return v.replace(/[<>"'\`]/g, '');
}
function rznRateLimit(ip, limit, windowMs){
  let now = Date.now();
  let rec = _rlMap.get(ip);
  if(!rec || now - rec.start > windowMs){ _rlMap.set(ip, {start: now, count: 1}); return true; }
  rec.count++;
  if(rec.count > limit) return false;
  return true;
}
const FORUM_CHAT_ID = "-1003905818473";

function json(data, status=200){
  return new Response(JSON.stringify(data), { status, headers: {"Content-Type":"application/json", "Access-Control-Allow-Origin":"https://rzn-walls.pages.dev", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization"} });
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
      return json({ok:true, version:"v16 SECURE P2", auth:"ready", has_admin: !!ADMIN_ID});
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
        let token = await makeSessionToken(String(user.id), SESSION_SECRET);
        let isAdmin = String(user.id)===ADMIN_ID; return json({ok:true, telegram_id: String(user.id), first_name: user.first_name||"", username: user.username||"", is_admin: isAdmin, isAdmin: isAdmin, session_token: token, token: token});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === /send - P2 пункт 1 + 2: только по свежему initData + токен, сверка ID, rate-limit по ID, валидация ===
    if(url.pathname === "/send" && request.method === "POST"){
      try{
        if(!ADMIN_ID) return json({ok:false, error:"admin not configured"}, 500);
        // P2: читаем тело ОДИН раз, иначе второй request.json() вернет пустое
        let body = await request.json().catch(()=>({}));
        // P2-1: свежий initData обязателен. Фронт теперь всегда шлет Telegram.WebApp.initData в /send.
        let initData = body.initData || "";
        if(!initData) return json({ok:false, error:"initData required - обнови сайт, открой через кнопку бота"}, 401);
        let verifiedUser = await verifyInitData(initData, BOT_TOKEN);
        if(!verifiedUser) return json({ok:false, error:"invalid initData"}, 401);
        let verifiedId = String(verifiedUser.id);
        // P2-1: токен должен быть от того же Telegram ID, что и свежий initData. Закрывает кэш после смены аккаунта.
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        if(!token) return json({ok:false, error:"no token"}, 401);
        let parts = token.split(".");
        if(parts.length!==3) return json({ok:false, error:"bad token"}, 401);
        let payload = parts[0] + "." + parts[1];
        let sigNew = await hmacSha256(new TextEncoder().encode(SESSION_SECRET), payload);
        let expectNew = toHex(sigNew).slice(0,32);
        let sigOldB64 = btoa(String.fromCharCode(...new Uint8Array(sigNew))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/, "");
        let sigOk = (parts[2] === expectNew) || (parts[2] === sigOldB64);
        if(!sigOk) return json({ok:false, error:"bad sig"}, 401);
        let _ts = parseInt(parts[1]||"0", 10);
        if(!_ts || (Date.now()/1000 - _ts) > 86400*7) return json({ok:false, error:"token expired"}, 401);
        if(String(parts[0]) !== verifiedId) return json({ok:false, error:"token/initData mismatch - сменился аккаунт, зайди заново"}, 401);
        // P2-2: источник правды - только проверенный ID, никогда не поле из тела. body.telegram_id, body.author_id и т.п. игнорируются.
        if(verifiedId !== ADMIN_ID) return json({ok:false, error:"not admin"}, 403);
        // P2-3: анти-спам для /send по Telegram ID, а не только по IP. 10 отправок в час от одного ID.
        if(!rznRateLimitById(verifiedId, 10, 3600000)) return json({ok:false, error:"too many sends - подожди час"}, 429);
        // P2-4: валидация полей. Обрезаем и чистим, SVG и http отклоняем.
        let author = cleanInput(body.author || "", 40);
        let title = cleanInput(body.title || body.tag || "", 60);
        let crew = cleanInput(body.crew || "", 20).toUpperCase();
        let photo = String(body.photo || body.imgUrl || body.image_url || "").trim();
        let comment = cleanInput(body.comment || body.year || "", 100);
        if(!photo) return json({ok:false, error:"no photo"}, 400);
        if(photo.length > 2000) return json({ok:false, error:"photo url too long"}, 400);
        if(!photo.startsWith("https://")) return json({ok:false, error:"photo must be https"}, 400);
        if(photo.toLowerCase().includes(".svg")) return json({ok:false, error:"svg not allowed"}, 400);
        if(photo.includes("<") || photo.includes(">") || photo.includes('"') || photo.includes("'")) return json({ok:false, error:"bad photo url"}, 400);
        if(!title) return json({ok:false, error:"no title"}, 400);
        let capBase = (crew?`👥 ${crew} `:'') + `🎨 ${title} | ${comment}\n👤 ${author}`;
        // HASHTAGS FIX 03.12.2026: вернули хештеги, потерянные в FIX_SECURITY
        function cleanTag(s){ return String(s||'').replace(/[^A-Za-zА-Яа-яЁё0-9_]/g,''); }
        let yearSrc = String(body.year || comment || '');
        let yearMatch = yearSrc.match(/(19|20)\d{2}/);
        let year = yearMatch ? yearMatch[0] : '';
        let hCrew = cleanTag(crew).toUpperCase();
        let hTitle = cleanTag(title);
        let tagsArr = [];
        if(hCrew) tagsArr.push('#' + hCrew);
        if(hTitle && year) tagsArr.push('#' + hTitle + year);
        if(hTitle) tagsArr.push('#' + hTitle);
        let tags = [...new Set(tagsArr)].join(' ');
        let cap = capBase + (tags ? `\n${tags}` : '');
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
        let j1 = await sendPhotoTG("@rzn_graffiti_archive", null);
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
        return json({ok: (chOk && foOk), channel: j1, forum: j2, channel_ok: chOk, forum_ok: foOk, error: errMsg || (chOk&&foOk ? "" : "telegram fail"), channel_msg_id: j1.result ? j1.result.message_id : null, forum_msg_id: j2.result ? j2.result.message_id : null, audit: {by: verifiedId, action: "send", title: title, crew: crew, at: new Date().toISOString()}});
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
      return new Response("v16 SECURE ok - /auth ready", {status:200});
    }

    // FIX_SECURITY: если задан TELEGRAM_WEBHOOK_SECRET - принимаем вебхук только с этим заголовком от Telegram
    if(WEBHOOK_SECRET){
      let _h = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if(_h !== WEBHOOK_SECRET) return new Response("forbidden", {status:403});
    }
    try{
      const update = await request.json();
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
  }
};

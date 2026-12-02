
// RZN v17 SEND-FIX + PHOTO_FIX2 CORS + HASHTAGS Worker - CORS fix: Allow Authorization - BOT_TOKEN только из env, проверка Telegram initData
// В Cloudflare Dashboard -> Workers -> rzn-forwarder -> Settings -> Variables:
//  ADMIN_TELEGRAM_ID = 123456789 (твой Telegram ID, узнай через @userinfobot)
//  SESSION_SECRET = случайная длинная строка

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

async function makeSessionToken(telegramId, sessionSecret){
  let payload = telegramId + "." + Math.floor(Date.now()/1000);
  let sig = await hmacSha256(new TextEncoder().encode(sessionSecret), payload);
  return payload + "." + toHex(sig).slice(0,32);
}


// === RZN PHOTO FIX: sendPhoto + fallback sendDocument on PHOTO_INVALID_DIMENSIONS ===
async function tgCallJson(BOT_TOKEN, method, bodyJson){
  let r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(bodyJson)});
  let j = await r.json().catch(()=>({ok:false, description:"bad json"}));
  return j;
}
async function tgSendPhotoWithFallback(BOT_TOKEN, chatId, photo, caption, threadId){
  let payload = {chat_id: chatId, photo: photo, caption: caption};
  if(threadId!==null && threadId!==undefined) payload.message_thread_id = threadId;
  let j = await tgCallJson(BOT_TOKEN, "sendPhoto", payload);
  if(j.ok) return {ok:true, fallback:false, description:null, result:j.result||null};
  let desc = String(j.description||"");
  if(desc.indexOf("PHOTO_INVALID_DIMENSIONS")===-1) return {ok:false, fallback:false, description: desc||"fail", result:null};
  // Fallback: скачать фото по URL и отправить как документ. Telegram к документам мягче.
  try{
    if(typeof photo!=="string" || !/^https?:\/\//i.test(photo)) return {ok:false, fallback:false, description: desc, result:null};
    let pr = await fetch(photo);
    if(!pr.ok) return {ok:false, fallback:false, description: desc + " | fetch photo failed " + pr.status, result:null};
    let buf = await pr.arrayBuffer();
    if(!buf || buf.byteLength===0) return {ok:false, fallback:false, description: desc, result:null};
    let form = new FormData();
    form.append("chat_id", String(chatId));
    if(threadId!==null && threadId!==undefined) form.append("message_thread_id", String(threadId));
    form.append("caption", caption);
    form.append("document", new Blob([buf], {type:"image/jpeg"}), "photo.jpg");
    let r2 = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {method:"POST", body: form});
    let j2 = await r2.json().catch(()=>({ok:false, description:"bad json"}));
    if(j2.ok) return {ok:true, fallback:true, description:null, result:j2.result||null};
    return {ok:false, fallback:true, description: String(j2.description||desc), result:null};
  }catch(e){ return {ok:false, fallback:true, description: desc + " | fallback error " + String(e), result:null}; }
}

export default {
  async fetch(request, env, ctx){
    const BOT_TOKEN = env.BOT_TOKEN || "";
    const SESSION_SECRET = env.SESSION_SECRET || "change-me";
    const ADMIN_ID = String(env.ADMIN_TELEGRAM_ID || "");

    if(request.method === "OPTIONS") return new Response(null, {status:204, headers:{"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization"}});

    const url = new URL(request.url);

    // === /auth - проверка Telegram initData, выдача session ===
    if(url.pathname === "/auth" && request.method === "POST"){
      try{
        let body = await request.json().catch(()=>({}));
        let initData = body.initData || "";
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set in env"}, 500);
        let user = await verifyInitData(initData, BOT_TOKEN);
        if(!user) return json({ok:false, error:"invalid initData"}, 401);
        let token = await makeSessionToken(String(user.id), SESSION_SECRET);
        let isAdmin = String(user.id)===ADMIN_ID; return json({ok:true, telegram_id: String(user.id), first_name: user.first_name||"", username: user.username||"", is_admin: isAdmin, isAdmin: isAdmin, session_token: token, token: token});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    // === /send - отправка в канал + архив форум ===
    // FIX v17: принимает Bearer-токен ИЛИ initData в теле. Если токен протух (bad sig) — пробуем initData.
    // Возвращает детали по обеим точкам, чтобы сайт мог показать, куда именно не ушло.
    if(url.pathname === "/send" && request.method === "POST"){
      try{
        let body = await request.json().catch(()=>({}));
        let auth = request.headers.get("Authorization") || "";
        let token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        let authed = false;
        let authError = "";
        // Путь 1: Bearer-токен
        if(token){
          let parts = token.split(".");
          if(parts.length===3){
            let payload = parts[0] + "." + parts[1];
            let sig = await hmacSha256(new TextEncoder().encode(SESSION_SECRET), payload);
            let expect = toHex(sig).slice(0,32);
            if(expect === parts[2] && String(parts[0]) === ADMIN_ID) authed = true;
            else authError = (expect !== parts[2] ? "bad sig — токен протух, нужна свежая /auth" : "not admin — токен не админа");
          } else authError = "bad token";
        } else authError = "no token";
        // Путь 2: initData в теле — фолбэк, если токен протух или его нет
        if(!authed && body.initData){
          let u = await verifyInitData(body.initData, BOT_TOKEN);
          if(u && String(u.id) === ADMIN_ID) authed = true;
          else authError = "invalid initData — BOT_TOKEN в воркере не от бота, что открывает мини-приложение (@ryazan_graffiti_forum_bot). Поставь в воркер токен от @ryazan_graffiti_forum_bot и добавь этого бота админом в @rzn_graffiti_archive и в форум.";
        }
        if(!authed) return json({ok:false, error: authError || "no token"}, 401);
        if(!BOT_TOKEN) return json({ok:false, error:"BOT_TOKEN not set in env"}, 500);
        let author = body.author || "";
        let title = body.title || body.tag || "";
        let crew = body.crew || "";
        let photo = body.photo || body.imgUrl || body.image_url || "";
        let comment = body.comment || body.year || "";
        if(!photo) return json({ok:false, error:"no photo"}, 400);
        let _crewTag = String(crew||"").replace(/[^A-Za-zА-Яа-яЁё0-9_]/g,"");
        let _titleTag = String(title||"").replace(/[^A-Za-zА-Яа-яЁё0-9_]/g,"");
        let _ym = String(comment||"").match(/(19|20)\d{2}/);
        let _year = _ym ? _ym[0] : "";
        let _tags = [];
        if(_crewTag) _tags.push("#"+_crewTag);
        if(_titleTag && _year) _tags.push("#"+_titleTag+_year);
        if(_titleTag) _tags.push("#"+_titleTag);
        let cap = (crew?`👥 ${crew} `:'') + `🎨 ${title} | ${comment}\n👤 ${author}` + (_tags.length ? `\n${_tags.join(" ")}` : "");
        // 1. В канал (PHOTO FIX: sendPhoto, при PHOTO_INVALID_DIMENSIONS -> sendDocument)
        let ch = await tgSendPhotoWithFallback(BOT_TOKEN, "@rzn_graffiti_archive", photo, cap, null);
        // 2. В форум архив
        let THREADS_MAP = {"JUST":19,"ДЖАСТ":5,"NGL":6,"HGK":7,"ОПА":342,"OPA":342};
        let upper = (crew+" "+title).toUpperCase();
        let target = null;
        for(const k in THREADS_MAP){ if(upper.includes(k)){ target=THREADS_MAP[k]; break; } }
        let fo = await tgSendPhotoWithFallback(BOT_TOKEN, FORUM_CHAT_ID, photo, cap, target);
        let channelOk = !!ch.ok, forumOk = !!fo.ok;
        let err = "";
        if(!channelOk){
          if(String(ch.description||"").indexOf("PHOTO_INVALID_DIMENSIONS")!==-1) err += "Канал: PHOTO_INVALID_DIMENSIONS - Telegram не принял размеры/формат фото. Пересохрани как JPEG и залей снова. ";
          else err += "Канал: " + (ch.description||"fail") + ". ";
        }
        if(!forumOk){
          if(String(fo.description||"").indexOf("PHOTO_INVALID_DIMENSIONS")!==-1) err += "Форум: PHOTO_INVALID_DIMENSIONS - Telegram не принял размеры/формат фото. Пересохрани как JPEG и залей снова. ";
          else err += "Форум: " + (fo.description||"fail") + ". ";
        }
        return json({ok: channelOk && forumOk, channel: {ok: channelOk, error: ch.description||null, fallback: !!ch.fallback}, forum: {ok: forumOk, error: fo.description||null, fallback: !!fo.fallback}, fallback: !!((ch && ch.fallback) || (fo && fo.fallback)), channel_msg_id: (ch.result && ch.result.message_id) || null, forum_msg_id: (fo.result && fo.result.message_id) || null, error: err || null});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    const api = async (method, body) => {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body) });
      const txt = await res.text();
      try{ return JSON.parse(txt); }catch(e){ return {ok:false, raw:txt}; }
    };

    // === Telegram webhook - звёзды /id /start (как в v14) ===
    if(request.method === "GET"){
      return json({ok:true, version:"v17 SEND-FIX + PHOTO_FIX2 CORS + HASHTAGS", has_token: !!BOT_TOKEN, has_admin: !!ADMIN_ID, has_session: !!(SESSION_SECRET && SESSION_SECRET!=="change-me")});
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

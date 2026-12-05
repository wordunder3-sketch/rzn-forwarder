// RZN FULL Worker v17 - 30 дней сессия + мгновенный кик + RLS + лимит 30 постов
// Cloudflare Workers -> rzn-forwarder -> worker.js - заменить ВЕСЬ файл на этот
// Переменные: BOT_TOKEN, SESSION_SECRET, ADMIN_TELEGRAM_ID, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY

const FORUM_CHAT_ID = "-1003905818473";
const SESSION_DAYS = 30;
const POSTS_PER_DAY = 30;

let _rlMap = new Map();
function rznRateLimit(ip, limit, windowMs){
  let now = Date.now();
  let rec = _rlMap.get(ip);
  if(!rec || now - rec.start > windowMs){ _rlMap.set(ip, {start: now, count: 1}); return true; }
  rec.count++;
  if(rec.count > limit) return false;
  return true;
}

function json(data, status=200){
  return new Response(JSON.stringify(data), { status, headers: {"Content-Type":"application/json", "Access-Control-Allow-Origin":"https://rzn-walls.pages.dev", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization"} });
}
async function hmacSha256(key, message){
  let k = await crypto.subtle.importKey("raw", key, {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  let sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}
function toHex(bytes){ return [...bytes].map(b=>b.toString(16).padStart(2,'0')).join(''); }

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
    if(toHex(calc) !== hash) return null;
    let user = JSON.parse(params.get("user")||"{}");
    if(!user.id) return null;
    return user;
  }catch(e){ return null; }
}
async function makeSessionToken(telegramId, sessionSecret){
  let payload = telegramId + "." + Math.floor(Date.now()/1000);
  let sig = await hmacSha256(new TextEncoder().encode(sessionSecret), payload);
  return payload + "." + toHex(sig).slice(0,32);
}
async function verifySessionToken(token, sessionSecret){
  try{
    if(!token) return null;
    let parts = token.split(".");
    if(parts.length!==3) return null;
    let payload = parts[0] + "." + parts[1];
    let sig = await hmacSha256(new TextEncoder().encode(sessionSecret), payload);
    let expect = toHex(sig).slice(0,32);
    let sigOldB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/, "");
    if(parts[2] !== expect && parts[2] !== sigOldB64) return null;
    let ts = parseInt(parts[1]||"0", 10);
    if(!ts || (Date.now()/1000 - ts) > 86400*SESSION_DAYS) return null;
    return String(parts[0]);
  }catch(e){ return null; }
}
function getBearer(request){
  let auth = request.headers.get("Authorization") || "";
  return auth.startsWith("Bearer ") ? auth.slice(7) : "";
}
async function isBlocked(telegramId, env){
  try{
    if(!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return false;
    let r = await fetch(`${env.SUPABASE_URL}/rest/v1/blocked_users?telegram_id=eq.${encodeURIComponent(telegramId)}&select=telegram_id`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` }
    });
    let j = await r.json().catch(()=>[]);
    return Array.isArray(j) && j.length > 0;
  }catch(e){ return false; }
}
async function sb(env, table, query, method="GET", body=null){
  let url = `${env.SUPABASE_URL}/rest/v1/${table}${query||""}`;
  let opt = { method, headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type":"application/json", Prefer: "return=representation" } };
  if(body) opt.body = JSON.stringify(body);
  let r = await fetch(url, opt);
  let t = await r.text();
  let j = null; try{ j = JSON.parse(t); }catch(e){ j = {raw:t}; }
  return { status: r.status, ok: r.ok, data: j };
}
async function auditLog(env, adminId, action, targetId, details){
  try{
    await sb(env, "audit_log", "", "POST", { admin_id: String(adminId), action: String(action), target_id: targetId ? String(targetId) : null, details: details || "", created_at: new Date().toISOString() });
  }catch(e){}
}
async function checkPostsLimit(env, telegramId){
  try{
    if(String(telegramId) === String(env.ADMIN_TELEGRAM_ID||"")) return { ok: true };
    let today = new Date().toISOString().slice(0,10);
    let r = await sb(env, "posts", `?author_id=eq.${encodeURIComponent(telegramId)}&created_at=gte.${today}T00:00:00&select=id`);
    let arr = Array.isArray(r.data) ? r.data : [];
    if(arr.length >= POSTS_PER_DAY) return { ok: false, count: arr.length };
    return { ok: true, count: arr.length };
  }catch(e){ return { ok: true }; }
}

export default {
  async fetch(request, env, ctx){
    const BOT_TOKEN = env.BOT_TOKEN || "";
    const SESSION_SECRET = env.SESSION_SECRET || "";
    const ADMIN_ID = String(env.ADMIN_TELEGRAM_ID || "");
    const WEBHOOK_SECRET = env.TELEGRAM_WEBHOOK_SECRET || "";

    if(request.method === "OPTIONS") return new Response(null, {status:204, headers:{"Access-Control-Allow-Origin":"https://rzn-walls.pages.dev", "Access-Control-Allow-Methods":"POST, GET, OPTIONS", "Access-Control-Allow-Headers":"Content-Type, Authorization", "Access-Control-Max-Age":"86400"}});
    const url = new URL(request.url);

    if((url.pathname === "/auth" || url.pathname === "/send" || url.pathname.startsWith("/api/")) && !SESSION_SECRET){ return json({ok:false, error:"SESSION_SECRET not set"}, 500); }

    if((url.pathname === "/" || url.pathname === "/health") && request.method === "GET"){
      return json({ok:true, version:"v17 30DAYS + KICK + RLS + LIMIT30", session_days: SESSION_DAYS, auth:"ready", has_supabase: !!env.SUPABASE_URL, has_service_key: !!env.SUPABASE_SERVICE_ROLE_KEY, has_bot: !!BOT_TOKEN, has_session_secret: !!SESSION_SECRET, has_admin: !!ADMIN_ID});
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
        if(await isBlocked(String(user.id), env)) return json({ok:false, error:"blocked"}, 403);
        let token = await makeSessionToken(String(user.id), SESSION_SECRET);
        let isAdmin = String(user.id)===ADMIN_ID;
        return json({ok:true, telegram_id: String(user.id), first_name: user.first_name||"", username: user.username||"", is_admin: isAdmin, isAdmin: isAdmin, session_token: token, token: token});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    if(url.pathname === "/send" && request.method === "POST"){
      try{
        let token = getBearer(request);
        let telegramId = await verifySessionToken(token, SESSION_SECRET);
        if(!telegramId) return json({ok:false, error:"bad token"}, 401);
        if(await isBlocked(telegramId, env)) return json({ok:false, error:"blocked"}, 403);
        if(telegramId !== ADMIN_ID) return json({ok:false, error:"not admin"}, 403);
        let body = await request.json().catch(()=>({}));
        let author = body.author || "";
        let title = body.title || body.tag || "";
        let crew = body.crew || "";
        let photo = body.photo || body.image_url || "";
        let desc = body.description || "";
        let cap = `RZN • ${crew} • ${title}\nАвтор: ${author}\n${desc}`.trim();
        const sendPhotoTG = async (chatId, threadId) => {
          let body0 = {chat_id: chatId, photo: photo, caption: cap};
          if(threadId!==null && threadId!==undefined) body0.message_thread_id = threadId;
          let r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body0)});
          let j = await r.json().catch(()=>({ok:false, description:"no json"}));
          if(j.ok) return j;
          let d = String(j.description||"");
          if(d.indexOf("failed to get HTTP URL")!==-1 || d.indexOf("wrong HTTP URL")!==-1){
            try{
              let pr = await fetch(photo); if(!pr.ok) return j;
              let buf = await pr.arrayBuffer();
              let fd = new FormData();
              fd.append("chat_id", String(chatId));
              if(threadId!==null && threadId!==undefined) fd.append("message_thread_id", String(threadId));
              fd.append("caption", cap);
              fd.append("photo", new Blob([buf], {type:"image/jpeg"}), "photo.jpg");
              let r2 = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {method:"POST", body: fd});
              return await r2.json().catch(()=>({ok:false, description:"no json multipart"}));
            }catch(e){ return j; }
          }
          return j;
        };
        let j1 = await sendPhotoTG("@rzn_graffiti_archive", null);
        let THREADS_MAP = {"JUST":19,"ДЖАСТ":5,"NGL":6,"HGK":7,"ОПА":342,"OPA":342};
        let upper = (crew+" "+title).toUpperCase();
        let target = null; for(const k in THREADS_MAP){ if(upper.includes(k)){ target=THREADS_MAP[k]; break; } }
        let j2 = await sendPhotoTG(FORUM_CHAT_ID, target);
        let chOk = !!j1.ok, foOk = !!j2.ok;
        return json({ok: (chOk && foOk), channel: j1, forum: j2, channel_ok: chOk, forum_ok: foOk, error: (!chOk||!foOk) ? ((j1.description||"")+" "+(j2.description||"")).trim() : "", channel_msg_id: j1.result ? j1.result.message_id : null, forum_msg_id: j2.result ? j2.result.message_id : null});
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    if(url.pathname.startsWith("/api/")){
      try{
        let token = getBearer(request);
        let telegramId = await verifySessionToken(token, SESSION_SECRET);
        if(!telegramId) return json({ok:false, error:"bad token or expired"}, 401);
        if(await isBlocked(telegramId, env)) return json({ok:false, error:"blocked"}, 403);
        let body = await request.json().catch(()=>({}));
        let isAdmin = telegramId === ADMIN_ID;
        let path = url.pathname;

        if(path === "/api/profile/get"){
          let r = await sb(env, "profiles", `?telegram_id=eq.${encodeURIComponent(body.telegram_id || telegramId)}&select=*`);
          return json({ok:true, data: r.data});
        }
        if(path === "/api/profile/save"){
          let upd = {};
          if(body.bio !== undefined) upd.bio = body.bio;
          if(body.name !== undefined) upd.name = body.name;
          if(body.display_name !== undefined) upd.display_name = body.display_name;
          if(body.avatar_url !== undefined) upd.avatar_url = body.avatar_url;
          if(body.username !== undefined) upd.username = body.username;
          let r = await sb(env, "profiles", `?telegram_id=eq.${encodeURIComponent(telegramId)}`, "PATCH", upd);
          if(!r.ok) return json({ok:false, error:"profile save failed", details: r.data}, 400);
          return json({ok:true, data: r.data});
        }
        if(path === "/api/profile/rename"){
          if(!body.name) return json({ok:false, error:"no name"}, 400);
          let r = await sb(env, "profiles", `?telegram_id=eq.${encodeURIComponent(telegramId)}`, "PATCH", {name: body.name});
          if(!r.ok) return json({ok:false, error:"rename failed", details: r.data}, 400);
          return json({ok:true, data: r.data});
        }
        if(path === "/api/bookmarks/toggle"){
          let targetId = body.target_id || body.saved_id || body.profile_id;
          if(!targetId) return json({ok:false, error:"no target"}, 400);
          let ex = await sb(env, "profile_saves", `?saver_id=eq.${encodeURIComponent(telegramId)}&saved_id=eq.${encodeURIComponent(targetId)}&select=id`);
          if(Array.isArray(ex.data) && ex.data.length > 0){
            await sb(env, "profile_saves", `?id=eq.${ex.data[0].id}`, "DELETE");
            return json({ok:true, saved:false});
          } else {
            let ins = await sb(env, "profile_saves", "", "POST", {saver_id: telegramId, saved_id: String(targetId), created_at: new Date().toISOString()});
            if(!ins.ok) return json({ok:false, error:"save failed", details: ins.data}, 400);
            return json({ok:true, saved:true});
          }
        }
        if(path === "/api/bookmarks/list"){
          let r = await sb(env, "profile_saves", `?saver_id=eq.${encodeURIComponent(telegramId)}&select=*&order=created_at.desc`);
          return json({ok:true, data: r.data});
        }
        if(path === "/api/posts/create"){
          let lim = await checkPostsLimit(env, telegramId);
          if(!lim.ok) return json({ok:false, error:"daily limit 30 posts", count: lim.count}, 429);
          let post = body.post || body;
          let payload = {
            author_id: telegramId,
            author_name: post.author_name || post.author || "",
            tag_name: post.tag_name || post.title || "",
            district: post.district || "",
            image_url: post.image_url || post.photo || "",
            description: post.description || "",
            crew: post.crew || "",
            crew_name: post.crew_name || post.crew || "",
            writer_name: post.writer_name || post.author_name || "",
            year: post.year || new Date().getFullYear(),
            spot_type: post.spot_type || "",
            is_approved: false,
            created_at: new Date().toISOString()
          };
          let r = await sb(env, "posts", "", "POST", payload);
          if(!r.ok) return json({ok:false, error:"post create failed", details: r.data}, 400);
          return json({ok:true, data: r.data});
        }
        if(path === "/api/posts/approve"){
          if(!isAdmin) return json({ok:false, error:"not admin"}, 403);
          let r = await sb(env, "posts", `?id=eq.${encodeURIComponent(body.post_id || body.id)}`, "PATCH", {is_approved: true});
          await auditLog(env, telegramId, "approve_post", body.post_id || body.id, "");
          return json({ok:true, data: r.data});
        }
        if(path === "/api/posts/delete"){
          let pid = body.post_id || body.id;
          if(!isAdmin){
            let chk = await sb(env, "posts", `?id=eq.${encodeURIComponent(pid)}&select=author_id`);
            if(!Array.isArray(chk.data) || !chk.data[0] || String(chk.data[0].author_id) !== String(telegramId)) return json({ok:false, error:"not owner"}, 403);
          }
          let r = await sb(env, "posts", `?id=eq.${encodeURIComponent(pid)}`, "DELETE");
          if(isAdmin) await auditLog(env, telegramId, "delete_post", pid, "");
          return json({ok:true, data: r.data});
        }
        if(path === "/api/comments/create"){
          let payload = { post_id: body.post_id, author_id: telegramId, author_name: body.author_name || "", text: body.text || body.comment || "", created_at: new Date().toISOString() };
          let r = await sb(env, "comments", "", "POST", payload);
          if(!r.ok) return json({ok:false, error:"comment failed", details: r.data}, 400);
          try{
            let p = await sb(env, "posts", `?id=eq.${encodeURIComponent(body.post_id)}&select=author_id`);
            if(Array.isArray(p.data) && p.data[0] && String(p.data[0].author_id) !== String(telegramId)){
              await sb(env, "notifications", "", "POST", { recipient_id: String(p.data[0].author_id), actor_id: telegramId, actor_name: body.author_name || "", type: "comment", post_id: body.post_id, is_read: false, created_at: new Date().toISOString() });
            }
          }catch(e){}
          return json({ok:true, data: r.data});
        }
        if(path === "/api/comments/delete"){
          let cid = body.comment_id || body.id;
          if(!isAdmin){
            let chk = await sb(env, "comments", `?id=eq.${encodeURIComponent(cid)}&select=author_id`);
            if(!Array.isArray(chk.data) || !chk.data[0] || String(chk.data[0].author_id) !== String(telegramId)) return json({ok:false, error:"not owner"}, 403);
          }
          let r = await sb(env, "comments", `?id=eq.${encodeURIComponent(cid)}`, "DELETE");
          return json({ok:true, data: r.data});
        }
        if(path === "/api/reactions/toggle" || path === "/api/likes/toggle"){
          let postId = body.post_id || body.id;
          let ex = await sb(env, "reactions", `?post_id=eq.${encodeURIComponent(postId)}&user_id=eq.${encodeURIComponent(telegramId)}&select=id`);
          if(Array.isArray(ex.data) && ex.data.length > 0){
            await sb(env, "reactions", `?id=eq.${ex.data[0].id}`, "DELETE");
            return json({ok:true, liked:false});
          } else {
            let ins = await sb(env, "reactions", "", "POST", { post_id: postId, user_id: telegramId, type: "like", created_at: new Date().toISOString() });
            if(!ins.ok) return json({ok:false, error:"like failed", details: ins.data}, 400);
            try{
              let p = await sb(env, "posts", `?id=eq.${encodeURIComponent(postId)}&select=author_id`);
              if(Array.isArray(p.data) && p.data[0] && String(p.data[0].author_id) !== String(telegramId)){
                await sb(env, "notifications", "", "POST", { recipient_id: String(p.data[0].author_id), actor_id: telegramId, actor_name: body.author_name || "", type: "like", post_id: postId, is_read: false, created_at: new Date().toISOString() });
              }
            }catch(e){}
            return json({ok:true, liked:true});
          }
        }
        if(path === "/api/notifications/list"){
          let r = await sb(env, "notifications", `?recipient_id=eq.${encodeURIComponent(telegramId)}&select=*&order=created_at.desc&limit=50`);
          return json({ok:true, data: r.data});
        }
        if(path === "/api/notifications/mark-all-read" || path === "/api/notifications/mark-read"){
          let r = await sb(env, "notifications", `?recipient_id=eq.${encodeURIComponent(telegramId)}&is_read=eq.false`, "PATCH", {is_read: true});
          return json({ok:true, data: r.data});
        }
        if(path === "/api/admin/block"){
          if(!isAdmin) return json({ok:false, error:"not admin"}, 403);
          let target = body.telegram_id || body.target_id;
          let r = await sb(env, "blocked_users", "", "POST", { telegram_id: String(target), reason: body.reason || "", blocked_by: "admin", blocked_by_telegram_id: telegramId, blocked_at: new Date().toISOString() });
          await sb(env, "profiles", `?telegram_id=eq.${encodeURIComponent(target)}`, "PATCH", {is_blocked: true});
          await auditLog(env, telegramId, "block", target, body.reason || "");
          return json({ok:true, data: r.data});
        }
        if(path === "/api/admin/unblock"){
          if(!isAdmin) return json({ok:false, error:"not admin"}, 403);
          let target = body.telegram_id || body.target_id;
          let r = await sb(env, "blocked_users", `?telegram_id=eq.${encodeURIComponent(target)}`, "DELETE");
          await sb(env, "profiles", `?telegram_id=eq.${encodeURIComponent(target)}`, "PATCH", {is_blocked: false});
          await auditLog(env, telegramId, "unblock", target, "");
          return json({ok:true, data: r.data});
        }
        if(path === "/api/admin/kick"){
          if(!isAdmin) return json({ok:false, error:"not admin"}, 403);
          let target = body.telegram_id || body.target_id;
          await sb(env, "blocked_users", "", "POST", { telegram_id: String(target), reason: "kick", blocked_by: "admin", blocked_by_telegram_id: telegramId, blocked_at: new Date().toISOString() });
          await auditLog(env, telegramId, "kick", target, "");
          return json({ok:true});
        }
        if(body.table){
          if(body.table === "posts" && (body.method === "POST")){
            let lim = await checkPostsLimit(env, telegramId);
            if(!lim.ok) return json({ok:false, error:"daily limit 30 posts", count: lim.count}, 429);
          }
          let r = await sb(env, body.table, body.query || "", body.method || "GET", body.body || null);
          return json({ok: r.ok, data: r.data, status: r.status});
        }

        return json({ok:false, error:"unknown api path: "+path}, 404);
      }catch(e){ return json({ok:false, error: String(e)}, 500); }
    }

    const api = async (method, body) => {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify(body) });
      const txt = await res.text();
      try{ return JSON.parse(txt); }catch(e){ return {ok:false, raw:txt}; }
    };
    if(request.method === "GET") return new Response("v17 30DAYS ok - /auth ready", {status:200});
    if(WEBHOOK_SECRET){
      let _h = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if(_h !== WEBHOOK_SECRET) return new Response("forbidden", {status:403});
    }
    try{
      const update = await request.json();
      if(update.pre_checkout_query){ await api("answerPreCheckoutQuery", {pre_checkout_query_id: update.pre_checkout_query.id, ok:true}); return new Response("ok", {status:200}); }
      if(update.callback_query){
        const cb = update.callback_query; const data = cb.data || ""; const chatId = cb.message?.chat?.id || cb.from.id; const msgThread = cb.message?.message_thread_id;
        if(data.startsWith("donate_")){
          const amount = parseInt(data.split("_")[1]);
          const tiers = {50:{title:"WRITER — RZN", desc:"Бейдж у ника"},150:{title:"BOMBER — RZN", desc:"Цветной ник + без модерации"},300:{title:"KING — RZN", desc:"Приватный архив + стена почёта"},500:{title:"LEGEND — RZN", desc:"Всё + оцифровка плёнок и зин"}};
          const t = tiers[amount] || tiers[50];
          await api("answerCallbackQuery", {callback_query_id: cb.id, text: `Счёт на ${amount} ⭐`});
          let inv = {chat_id: chatId, title: `${t.title} — Поддержка`, description: t.desc, payload: data, currency:"XTR", prices:[{label:"Поддержка", amount}]};
          if(msgThread) inv.message_thread_id = msgThread;
          await api("sendInvoice", inv);
        } else { await api("answerCallbackQuery", {callback_query_id: cb.id, text:"Кнопка работает!"}); }
        return new Response("ok", {status:200});
      }
      if(update.message?.successful_payment){
        const msg = update.message; const pay = msg.successful_payment; const amount = pay.total_amount;
        let level="WRITER"; if(pay.invoice_payload.includes("500")) level="LEGEND"; else if(pay.invoice_payload.includes("300")) level="KING"; else if(pay.invoice_payload.includes("150")) level="BOMBER";
        await api("sendMessage", {chat_id: msg.chat.id, text: `Ты теперь ${level}! Спасибо за ${amount} ⭐`, message_thread_id: msg.message_thread_id});
        try{ await api("sendMessage", {chat_id: FORUM_CHAT_ID, text: `Донат ${amount} ⭐ от @${msg.from.username||msg.from.first_name} — ${level}`}); }catch(e){}
        return new Response("ok", {status:200});
      }
      if(update.message){
        const text = (update.message.text||"").trim(); const chatId = update.message.chat.id; const threadId = update.message.message_thread_id;
        if(text.startsWith("/id")){
          let p = {chat_id: chatId, text: `Chat ID: ${chatId}\nThread ID: ${threadId||"General (без ID)"}`, reply_to_message_id: update.message.message_id};
          if(threadId) p.message_thread_id = threadId;
          await api("sendMessage", p); return new Response("ok", {status:200});
        }
        if(text.startsWith("/start") || text.startsWith("/donate") || text.toLowerCase().includes("донат")){
          let p = {chat_id: chatId, text: `RZN GRAFFITI ARCHIVE ⭐\nАрхив держится на энтузиазме.\nВыбери уровень:`, reply_markup:{inline_keyboard:[[{text:"WRITER — 50 ⭐", callback_data:"donate_50"}],[{text:"BOMBER — 150 ⭐", callback_data:"donate_150"}],[{text:"KING — 300 ⭐", callback_data:"donate_300"}],[{text:"LEGEND — 500 ⭐", callback_data:"donate_500"}]]}};
          if(threadId) p.message_thread_id = threadId;
          await api("sendMessage", p); return new Response("ok", {status:200});
        }
      }
      return new Response("ok", {status:200});
    }catch(e){ return new Response("ok", {status:200}); }
  }
};

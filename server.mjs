// Panel Stream — servidor local: http://127.0.0.1:4466 (solo esta Mac)
// - Reenvía peticiones a OBS WebSocket (lee la contraseña del config de OBS; nunca la manda al navegador)
// - Controla TikTok LIVE Studio con el botón "Iniciar LIVE" vía accesibilidad (bin/ax)
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { crearMusica } from "./musica.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOME;
const PORT = Number(process.env.PANEL_PORT) || 4466;
const PANEL = `${ROOT}/public/panel.html`;
const AX = `${ROOT}/bin/ax`;
const TT = "com.tiktok.livestudio.desktop";
const OBS_CFG = `${HOME}/Library/Application Support/obs-studio/plugin_config/obs-websocket/config.json`;

// ---------- OBS ----------
let obs = null, obsReady = false, rid = 0; const pend = {};
const meters = {}; let metersAt = 0;
const b64sha = s => crypto.createHash("sha256").update(s).digest("base64");
function obsConnect() {
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(OBS_CFG, "utf8")); } catch {}
  const ws = new WebSocket(`ws://127.0.0.1:${cfg.server_port || 4455}`);
  obs = ws; obsReady = false;
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.op === 0) {
      const d = { rpcVersion: 1, eventSubscriptions: 1 << 16 }; // InputVolumeMeters
      if (m.d.authentication) d.authentication = b64sha(b64sha((cfg.server_password || "") + m.d.authentication.salt) + m.d.authentication.challenge);
      ws.send(JSON.stringify({ op: 1, d }));
    } else if (m.op === 2) obsReady = true;
    else if (m.op === 5 && m.d.eventType === "InputVolumeMeters") {
      for (const i of m.d.eventData.inputs) { let pk = 0; for (const ch of i.inputLevelsMul || []) pk = Math.max(pk, ch[1] || 0); meters[i.inputName] = pk; }
      metersAt = Date.now();
    }
    else if (m.op === 7 && pend[m.d.requestId]) { pend[m.d.requestId](m.d); delete pend[m.d.requestId]; }
  };
  ws.onclose = () => { obsReady = false; setTimeout(obsConnect, 3000); };
  ws.onerror = () => {};
}
function obsReq(requestType, requestData = {}) {
  return new Promise(res => {
    if (!obsReady) return res({ requestStatus: { result: false, comment: "OBS cerrado" } });
    const id = String(++rid); pend[id] = res;
    obs.send(JSON.stringify({ op: 6, d: { requestType, requestId: id, requestData } }));
    setTimeout(() => { if (pend[id]) { delete pend[id]; res({ requestStatus: { result: false, comment: "timeout" } }); } }, 5000);
  });
}
obsConnect();

// ---------- TikTok LIVE Studio ----------
const run = (cmd, args) => new Promise(r => execFile(cmd, args, { timeout: 20000 }, (e, out) => r(String(out || ""))));
const ttRunning = async () => (await run("/usr/bin/pgrep", ["-f", "TikTok LIVE Studio.app/Contents/MacOS/TikTok LIVE Studio"])).trim() !== "";
let ttCache = { t: 0, v: null };
async function ttStatus() {
  if (Date.now() - ttCache.t < 4000 && ttCache.v) return ttCache.v;
  let v;
  if (!(await ttRunning())) v = { open: false, live: false };
  else {
    // EN VIVO solo si se VE el botón para terminar el LIVE. Antes bastaba con no ver "Iniciar LIVE", y mientras
    // LIVE Studio carga o muestra otra pantalla eso daba "en vivo" falso (y se abría la ventana de TikTok sola).
    const idle = /AXButton => Iniciar LIVE/i.test(await run(AX, [TT, "iniciar live"]));
    const end = !idle && /AXButton => .*(Finalizar|Terminar|End) LIVE/i.test(await run(AX, [TT, " live"]));
    // En otros idiomas (p. ej. inglés) ese botón solo muestra el cronómetro del LIVE: "00:09:25".
    const clock = !idle && !end && /^AXButton => \d{1,3}:\d{2}:\d{2}\s*(\||$)/m.test(await run(AX, [TT, ":"]));
    v = { open: true, live: end || clock };
  }
  ttCache = { t: Date.now(), v }; return v;
}
async function ttStart() {
  if (!(await ttRunning())) return { ok: false, msg: "Abre TikTok LIVE Studio primero" };
  ttCache.t = 0;
  if ((await ttStatus()).live) return { ok: false, msg: "TikTok ya está EN VIVO" };
  // Texto exacto del botón según el idioma de la app (español, español de Latinoamérica, inglés).
  let out = "";
  for (const w of ["iniciar live", "inicia live", "go live"]) { out = await run(AX, [TT, w, "press-exact"]); if (/press: /.test(out)) break; }
  ttCache.t = 0;
  return { ok: /press: 0/.test(out), msg: /press: 0/.test(out) ? "TikTok: iniciando LIVE" : "No encontré el botón Iniciar LIVE / Go LIVE" };
}
async function ttStop() {
  for (const w of ["finalizar live", "terminar live", "end live", "finalizar", "terminar"]) {
    const out = await run(AX, [TT, w, "press"]);
    if (/press: 0/.test(out)) {
      await new Promise(r => setTimeout(r, 1200));
      for (const c of ["finalizar", "terminar", "confirmar"]) { const o2 = await run(AX, [TT, c, "press"]); if (/press: 0/.test(o2)) break; }
      ttCache.t = 0; return { ok: true, msg: "TikTok: terminando LIVE (revisa la app por si pide confirmar)" };
    }
  }
  return { ok: false, msg: "No encontré el botón para terminar. Termínalo en la app." };
}


// ---------- Vistas previas ----------
const TMP = `${ROOT}/tmp`; fs.mkdirSync(TMP, { recursive: true });
let ttPrev = { t: 0, img: null };
// Respaldo sin permiso de Grabación de pantalla: cuadro actual del video de tu LIVE en la ventana de TikTok (con su retraso).
async function ttAudienceFrame() {
  // TikTok pausa el video si la ventana está oculta: así la página se considera visible y sigue corriendo.
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  // Solo vale si el video avanza en este momento; pausado o congelado no se muestra como actual.
  const r = await cdp("Runtime.evaluate", { returnByValue: true, awaitPromise: true, expression: `(async()=>{const v=[...document.querySelectorAll("video")].filter(v=>v.videoWidth&&v.readyState>=2&&!v.ended).sort((a,b)=>b.videoWidth*b.videoHeight-a.videoWidth*a.videoHeight)[0];if(!v)return null;if(v.paused){v.play().catch(()=>{});return null}const t=v.currentTime;await new Promise(r=>setTimeout(r,400));if(v.paused||v.currentTime===t)return null;const c=document.createElement("canvas");c.width=540;c.height=Math.round(540*v.videoHeight/v.videoWidth);c.getContext("2d").drawImage(v,0,0,c.width,c.height);return{img:c.toDataURL("image/jpeg",.8),url:location.href}})()` });
  const f = r?.result?.value;
  return f?.img && !awayFromLive(f.url) && (await ttStatus()).live ? f.img : null;
}
async function ttPreview() {
  if (Date.now() - ttPrev.t < 1500 && ttPrev.img) return ttPrev;
  const w = (await run(`${ROOT}/bin/wid`, ["TikTok LIVE Studio"])).trim().split(/\s+/).map(Number);
  if (w.length < 5 || !w[0]) return { img: null };
  const [id, , , ww, wh] = w, f = `${TMP}/tt.jpg`, c = `${TMP}/ttc.jpg`;
  // Borra las fotos anteriores: si la captura falla, nunca se muestra una imagen vieja como si fuera actual.
  for (const x of [f, c]) fs.rmSync(x, { force: true });
  await run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(id), "-t", "jpg", f]);
  if (!fs.existsSync(f)) {
    const aud = await ttAudienceFrame();
    if (aud) return (ttPrev = { t: Date.now(), img: aud, src: "audience" });
    ttPrev = { t: 0, img: null }; return { img: null, error: "capture", node: process.execPath };
  }
  // la vista del teléfono está centrada (columna central de la ventana): ~294x638 pt, arriba en y≈129
  const sc = 2, pw = 294 * sc, ph = 638 * sc, px = Math.round((ww / 2) * sc - pw / 2), py = 129 * sc;
  await run("/usr/bin/sips", ["-c", String(ph), String(pw), "--cropOffset", String(py), String(px), f, "--out", c]);
  await run("/usr/bin/sips", ["-Z", "1000", c]);
  try { ttPrev = { t: Date.now(), img: "data:image/jpeg;base64," + fs.readFileSync(c).toString("base64") }; } catch { ttPrev = { t: 0, img: null }; }
  return ttPrev;
}
async function obsPreview() {
  const sc = await obsReq("GetCurrentProgramScene");
  const name = sc?.responseData?.currentProgramSceneName; if (!name) return { img: null };
  const r = await obsReq("GetSourceScreenshot", { sourceName: name, imageFormat: "jpg", imageWidth: 1280, imageCompressionQuality: 85 });
  return { img: r?.responseData?.imageData || null, scene: name };
}


// ---------- Configuración del panel ----------
const CFG_FILE = `${ROOT}/panel-config.json`;
const CFG_DEFAULT = {
  title: "Mi stream",
  destinos: { twitch: { profile: "", scene: "" }, kick: { profile: "", scene: "" }, tiktok: { enabled: true } },
  sources: { camera: "", game: "", background: "", frame: "" },
  bgFilter: "",
  audio: { mic: "", game: "" },
  brbScene: "",
  channels: { tiktok: "", twitch: "", kick: "" },
  privacy: { tiktokScene: "", micDevice: "", tiktokNoCamScene: "" },
  tiktokCdpPort: 9333,
  configured: false,
};
const readCfg = () => { try { return { ...CFG_DEFAULT, ...JSON.parse(fs.readFileSync(CFG_FILE, "utf8")) }; } catch { return CFG_DEFAULT; } };
// Estado de perfiles de OBS sin exponer claves: solo dice si hay clave puesta.
function profilesStatus() {
  const dir = `${HOME}/Library/Application Support/obs-studio/basic/profiles`;
  const out = [];
  for (const f of (fs.existsSync(dir) ? fs.readdirSync(dir) : [])) {
    let name = f, hasKey = false, server = "";
    try { const ini = fs.readFileSync(`${dir}/${f}/basic.ini`, "utf8"); const m = ini.match(/^Name=(.*)$/m); if (m) name = m[1].trim(); } catch {}
    try { const sv = JSON.parse(fs.readFileSync(`${dir}/${f}/service.json`, "utf8")); hasKey = !!(sv.settings && sv.settings.key); server = (sv.settings && (sv.settings.service || sv.settings.server)) || ""; } catch {}
    out.push({ name, hasKey, custom: server ? !/^[A-Za-z]/.test(server) || /:\/\//.test(server) : false });
  }
  return out;
}
const BLOCKED = new Set(["GetStreamServiceSettings", "SetStreamServiceSettings", "CallVendorRequest", "Sleep"]);


// ---------- Comentarios (TikTok + Twitch, solo lectura) ----------
const chat = []; let chatId = 0;
const musica = crearMusica(ROOT); setInterval(() => musica.paso().catch(() => {}), 1000);  // música del LIVE (la eliges tú en el panel)
function pushChat(src, user, text, av, kind) {
  text = String(text || "").replace(/\s+/g, " ").trim().slice(0, 300); if (!text) return;
  av = /^https:\/\/[a-z0-9.-]+\.(tiktokcdn(-[a-z]+)?\.com|ibyteimg\.com)\//i.test(av || "") ? av : "";
  chat.push({ id: ++chatId, src, user: String(user || "").slice(0, 40), text, av, kind: kind || "", t: Date.now() });
  // Lista llena: primero salen las entradas ("se unió") más viejas, para no perder comentarios.
  while (chat.length > 200) chat.splice(Math.max(0, chat.findIndex(c => c.kind === "join")), 1);
}
// Twitch: chat anónimo por IRC (no necesita cuenta)
let tw = null, twChan = "";
function twitchSync() {
  const want = (readCfg().channels?.twitch || "").toLowerCase().replace(/^#/, "").trim();
  if (want === twChan && tw) return;
  try { tw && tw.close(); } catch {}
  tw = null; twChan = want; if (!want) return;
  const ws = new WebSocket("wss://irc-ws.chat.twitch.tv:443"); tw = ws;
  ws.onopen = () => { ws.send("CAP REQ :twitch.tv/tags"); ws.send("PASS SCHMOOPIIE"); ws.send("NICK justinfan" + Math.floor(Math.random() * 1e6)); ws.send("JOIN #" + want); };
  ws.onmessage = e => { for (const l of String(e.data).split("\r\n")) {
    if (l.startsWith("PING")) ws.send("PONG :tmi.twitch.tv");
    const m = l.match(/display-name=([^;]*).* PRIVMSG #\S+ :(.*)$/); if (m) { pushChat("twitch", m[1], m[2]); musica.comentario(m[1], m[2]); }
  } };
  ws.onclose = () => { if (tw === ws) { tw = null; setTimeout(twitchSync, 5000); } };
  ws.onerror = () => {};
}
// TikTok: lee los comentarios de la ventana de chat de TikTok abierta con --remote-debugging-port
// Lee comentarios del chat de TikTok. Solo de TU LIVE (si la ventana está en otro directo, no guarda nada).
// Nombre: data-e2e="message-owner-name"; texto: su propio bloque (sin las insignias "1", "N.º 3"); foto: primera imagen.
const ttHook = user => `(()=>{
  const mine = () => location.pathname.toLowerCase().startsWith("/@" + ${JSON.stringify(String(user || "").toLowerCase())} + "/live");
  const box = document.querySelector('[data-e2e="live-chat-container"]');
  if (!box) return "nobox";
  if (window.__panelq3 && window.__panelBox3 === box) return "ok";
  if (window.__panelObs) window.__panelObs.disconnect();
  window.__panelq3 = window.__panelq3 || []; window.__panelBox3 = box;
  // En "se unió" TikTok no pinta la foto, pero viene en los datos del mensaje (React). Si cambia, queda la inicial.
  const foto = e => { try {
    let f = e[Object.keys(e).find(k => k.startsWith("__reactFiber"))];
    for (let i = 0; f && i < 8; i++, f = f.return) {
      const us = f.memoizedProps?.message?.payload?.user;
      if (us) return (us.avatar_thumb?.url_list || []).find(x => /^https:/.test(x)) || "";
    }
  } catch {} return ""; };
  const take = (n, old) => {
    // Quien entra al LIVE: "Nombre se unió".
    const en = !mine() ? null : n.matches && n.matches('[data-e2e="enter-message"]') ? n : n.querySelector && n.querySelector('[data-e2e="enter-message"]');
    if (en) {
      const o = en.querySelector('[data-e2e="message-owner-name"]'), nom = o ? (o.getAttribute("title") || o.innerText).trim() : "";
      const pon = av => { if (nom && window.__panelq3.length < 100) window.__panelq3.push([nom, "se unió", av, !!old, "join"]); };
      const av = foto(en);
      // TikTok muestra primero una copia temporal sin foto: se espera un momento y se busca la fila real.
      if (av) pon(av);
      else setTimeout(() => pon([...box.querySelectorAll('[data-e2e="enter-message"]')].filter(e => (e.querySelector('[data-e2e="message-owner-name"]')?.getAttribute("title") || "").trim() === nom).map(foto).find(Boolean) || ""), 1500);
      return;
    }
    const m = n.matches && n.matches('[data-e2e="chat-message"]') ? n : n.querySelector && n.querySelector('[data-e2e="chat-message"]');
    if (!m || !mine()) return;
    const o = m.querySelector('[data-e2e="message-owner-name"]');
    const nom = o ? (o.getAttribute("title") || o.innerText).trim() : "";
    const tx = [...m.querySelectorAll("div")].filter(d => !d.closest('[data-e2e="message-owner-name"]') && !d.querySelector('[data-e2e="message-owner-name"]') && !d.closest('[data-e2e="more-action-button"]') && d.innerText.trim()).pop();
    const txt = tx ? tx.innerText.trim() : "";
    const img = m.querySelector("img"); const av = img && /^https:/.test(img.src) ? img.src : "";
    if (txt && window.__panelq3.length < 100) window.__panelq3.push([nom, txt, av, !!old]);
  };
  // Los comentarios que ya estaban en pantalla antes de engancharse también cuentan.
  box.querySelectorAll('[data-e2e="chat-message"],[data-e2e="enter-message"]').forEach(n => take(n, true));
  window.__panelObs = new MutationObserver(ms => { for (const x of ms) for (const n of x.addedNodes) if (n.nodeType === 1) take(n); });
  window.__panelObs.observe(box, { childList: true, subtree: true });
  return "hooked"; })()`;
let ttWs = null, ttAwaySince = 0;
async function tiktokChatPoll() {
  let nuevo = false;
  const port = readCfg().tiktokCdpPort || 9333;
  try {
    if (!ttWs || ttWs.readyState !== 1) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const mine = Object.values(embs).map(e => e.targetId).concat(embIds());
      const pg = list.find(t => t.type === "page" && /tiktok\.com\/@[^/]+\/live/.test(t.url) && !/[?&]panel=1/.test(t.url) && !mine.includes(t.id));
      if (!pg) return;
      ttWs = new WebSocket(pg.webSocketDebuggerUrl);
      await new Promise((r, j) => { ttWs.onopen = r; ttWs.onerror = j; });
      nuevo = true;
    }
    const ev = expr => new Promise(res => { const id = Math.floor(Math.random() * 1e9); const h = e => { const m = JSON.parse(e.data); if (m.id === id) { ttWs.removeEventListener("message", h); res(m.result?.result?.value); } }; ttWs.addEventListener("message", h); ttWs.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true } })); setTimeout(() => res(null), 3000); });
    const user = readCfg().channels?.tiktok;
    if (nuevo) {
      // Con la ventana tapada o minimizada, TikTok se pausa y no pinta comentarios nuevos: se le hace creer que está al frente.
      await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
      await ev("window.__panelBox3 = null");  // panel recién iniciado: vuelve a leer lo que ya está en pantalla
    }
    await ev(ttHook(user));
    const st = JSON.parse(await ev("(()=>{const q=window.__panelq3||[];window.__panelq3=[];return JSON.stringify({q,url:location.href})})()") || "{}");
    // Si un clic llevó la ventana a otro directo, se regresa sola a tu LIVE a los 10 s.
    if (st.url && awayFromLive(st.url)) {
      if (!ttAwaySince) ttAwaySince = Date.now();
      else if (Date.now() - ttAwaySince > 10000 && user) { ttAwaySince = 0; ttWs.send(JSON.stringify({ id: 1, method: "Page.navigate", params: { url: `https://www.tiktok.com/@${encodeURIComponent(user)}/live` } })); }
    } else ttAwaySince = 0;
    for (const [u, t, av, old, kind] of st.q || []) {
      const usr = String(u || "").slice(0, 40), txt = String(t || "").replace(/\s+/g, " ").trim().slice(0, 300);
      if (old && chat.some(c => c.src === "tiktok" && c.user === usr && c.text === txt)) continue;  // ya estaba en la lista
      if (kind === "join" && chat.some(c => c.kind === "join" && c.user === usr && Date.now() - c.t < 30000)) continue;  // misma persona, repetida
      pushChat("tiktok", u, t, av, kind);
      if (!old && !kind) musica.comentario(usr, txt);  // los comentarios viejos no vuelven a pedir
    }
  } catch { try { ttWs && ttWs.close(); } catch {} ttWs = null; }
}
setInterval(() => { twitchSync(); tiktokChatPoll(); }, 2000);

// Llamada CDP a la ventana de chat de TikTok.
const cdp = (method, params = {}) => new Promise(res => {
  if (!ttWs || ttWs.readyState !== 1) return res(null);
  const id = Math.floor(Math.random() * 1e9);
  const h = e => { const m = JSON.parse(e.data); if (m.id === id) { ttWs.removeEventListener("message", h); res(m.result || null); } };
  ttWs.addEventListener("message", h); ttWs.send(JSON.stringify({ id, method, params })); setTimeout(() => { ttWs && ttWs.removeEventListener("message", h); res(null); }, 4000);
});
// Clics, rueda y texto desde el panel hacia la ventana real de TikTok (coordenadas de la página).
const awayFromLive = url => { const u = readCfg().channels?.tiktok; return !!u && !String(url || "").toLowerCase().includes(`/@${u.toLowerCase()}/live`); };
async function ttInput(b) {
  if (!ttWs || ttWs.readyState !== 1) return { ok: false };
  const x = Number(b.x) || 0, y = Number(b.y) || 0;
  if (b.kind === "click") {
    await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  } else if (b.kind === "wheel") {
    await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: Math.max(-2000, Math.min(2000, Number(b.dy) || 0)) });
  } else if (b.kind === "text" && typeof b.text === "string" && b.text.trim()) {
    // Escribe en la caja "Comentar" del chat de TikTok y envía con Enter.
    const f = await cdp("Runtime.evaluate", { returnByValue: true, expression: `(()=>{const c=document.querySelector('[data-e2e="live-chat-container"],[data-e2e="public-screen-container"]')||document;const e=c.querySelector('[contenteditable="true"],textarea,input[type="text"]');if(!e)return false;e.focus();return true})()` });
    if (!f?.result?.value) return { ok: false, error: "no encontré la caja de comentarios" };
    await cdp("Input.insertText", { text: b.text.slice(0, 150) });
    for (const type of ["keyDown", "keyUp"]) await cdp("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
  } else if (b.kind === "home") {
    const u = readCfg().channels?.tiktok;
    if (u) await cdp("Page.navigate", { url: `https://www.tiktok.com/@${encodeURIComponent(u)}/live` });
  }
  return { ok: true };
}
// ---------- TikTok dentro del panel ----------
// Pestañas aparte (ventana minimizada, misma sesión que la ventana de chat) del tamaño exacto de cada recuadro
// del panel; su imagen se transmite (~15 cuadros/s) y los clics, la rueda y el teclado regresan a ellas.
//  live = solo el video de tu LIVE · chat = solo el chat de TikTok, a lo ancho del recuadro.
const EMB_CSS = {
  // "Así te ve tu público": SOLO el video (sin la columna de comentarios ni espectadores; los comentarios van en su propio recuadro).
  live: `#tiktok-live-main-container-id > div > div:first-child,[data-e2e="live-second-screen-container"],[data-e2e="public-screen-container"]{display:none!important}
         [data-e2e="live-content-container"]{width:100vw!important;max-width:none!important;flex:1 1 auto!important;margin:0!important}html,body{overflow:hidden!important}`,
  chat: `#tiktok-live-main-container-id > div > div:first-child,[data-e2e="live-content-container"],[data-e2e="live-second-screen-container"]{display:none!important}
         [data-e2e="public-screen-container"]{zoom:var(--pz,1);width:calc(100vw / var(--pz,1))!important;max-width:none!important;height:calc(100vh / var(--pz,1))!important;margin:0!important;left:0!important;top:0!important;position:fixed!important;border-radius:0!important;z-index:99}
         [data-e2e="public-screen-container"] *{max-width:none}html,body{overflow:hidden!important}`
};
const embs = {};
// Ids de las pestañas del panel (TikTok borra "?panel=1" al cambiar de directo, así que no basta la URL).
// sonido-chat.mjs lee este archivo para no leer en voz alta los chats de estas pestañas.
const EMB_IDS = `${HOME}/.stream/emb-targets.json`;
const embIds = () => { try { return JSON.parse(fs.readFileSync(EMB_IDS, "utf8")); } catch { return []; } };
const embIdsSave = () => { try { fs.writeFileSync(EMB_IDS, JSON.stringify(Object.values(embs).map(e => e.targetId).filter(Boolean))); } catch {} };
// Cada panel abierto (cada pestaña del navegador) tiene su propia vista: clave "live@abc123". Así no se pelean por el tamaño.
const embBase = key => String(key).split("@")[0];
const embOf = key => embs[key] || (embs[key] = { key, which: embBase(key), ws: null, targetId: "", sid: "", frame: "", w: 0, h: 0, url: "", seenAt: 0, awaySince: 0, n: 0 });
const embCall = (e, method, params = {}, sid) => new Promise(res => {
  if (!e.ws || e.ws.readyState !== 1) return res(null);
  const id = ++e.n; const h = ev => { const m = JSON.parse(ev.data); if (m.id === id) { e.ws.removeEventListener("message", h); res(m.result || null); } };
  e.ws.addEventListener("message", h); e.ws.send(JSON.stringify({ id, method, params, sessionId: sid })); setTimeout(() => res(null), 5000);
});
const myLive = () => `https://www.tiktok.com/@${encodeURIComponent(readCfg().channels?.tiktok || "")}/live?panel=1`;
async function embClose(key) {
  const e = embOf(key);
  if (e.ws && e.targetId) await embCall(e, "Target.closeTarget", { targetId: e.targetId });
  try { e.ws && e.ws.close(); } catch {}
  Object.assign(e, { ws: null, targetId: "", sid: "", frame: "", url: "", w: 0, h: 0 });
  embIdsSave();
}
// Una sola apertura a la vez por pestaña (el panel puede pedirla varias veces seguidas).
const embLock = {};
function embOpen(key, w, h) { const p = (embLock[key] || Promise.resolve()).then(() => embOpen1(key, w, h)); embLock[key] = p.catch(() => {}); return p; }
async function embOpen1(key, w, h) {
  const which = embBase(key);
  // Máximo 4 vistas a la vez: se cierra la que lleva más tiempo sin usarse.
  const open = Object.values(embs).filter(x => x.targetId && x.key !== key);
  if (open.length >= 4) await embClose(open.sort((a, b) => a.seenAt - b.seenAt)[0].key);
  if (!EMB_CSS[which]) return { ok: false };
  const c = readCfg(), user = c.channels?.tiktok, e = embOf(key);
  if (!user) return { ok: false, error: "sin usuario" };
  w = Math.max(240, Math.min(1600, Math.round(w || 900))); h = Math.max(240, Math.min(2200, Math.round(h || 700)));  // hasta 2200: columnas de comentarios altas (pantallas verticales)
  e.seenAt = Date.now();
  if (!e.ws || e.ws.readyState !== 1) {
    let v; try { v = await (await fetch(`http://127.0.0.1:${c.tiktokCdpPort || 9333}/json/version`)).json(); } catch { return { ok: false, error: "nochat" }; }  // no se abre nada solo: solo el botón 📱 TikTok abre la ventana
    e.ws = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise((r, j) => { e.ws.onopen = r; e.ws.onerror = j; }).catch(() => {});
    if (e.ws.readyState !== 1) { e.ws = null; return { ok: false, error: "nochat" }; }
    e.ws.onclose = () => { e.ws = null; e.targetId = ""; e.sid = ""; };
    e.ws.addEventListener("message", ev => {
      const m = JSON.parse(ev.data);
      if (m.sessionId && m.sessionId !== e.sid) return;
      if (m.method === "Page.screencastFrame") { e.frame = m.params.data; embCall(e, "Page.screencastFrameAck", { sessionId: m.params.sessionId }, e.sid); }
      // TikTok cambia de directo sin recargar: hay que vigilar ambos avisos de navegación.
      else if (m.method === "Page.frameNavigated" && !m.params.frame.parentId) e.url = m.params.frame.url;
      else if (m.method === "Page.navigatedWithinDocument") e.url = m.params.url;
      else if (m.method === "Target.targetDestroyed" && m.params.targetId === e.targetId) { e.targetId = ""; e.sid = ""; embIdsSave(); }
    });
  }
  // ¿La pestaña sigue viva? (alguien pudo cerrarla)
  if (e.targetId && !(await embCall(e, "Target.getTargetInfo", { targetId: e.targetId }))) { e.targetId = ""; e.sid = ""; e.w = 0; e.h = 0; e.frame = ""; }
  if (!e.targetId) {
    e.url = myLive() + (which === "chat" ? "&v=chat" : "");
    const t = await embCall(e, "Target.createTarget", { url: "about:blank", newWindow: true, background: true, width: w, height: h });
    if (!t) return { ok: false, error: "no se pudo abrir" };
    e.targetId = t.targetId; embIdsSave();
    const win = await embCall(e, "Browser.getWindowForTarget", { targetId: e.targetId });
    if (win) await embCall(e, "Browser.setWindowBounds", { windowId: win.windowId, bounds: { windowState: "minimized" } });
    e.sid = (await embCall(e, "Target.attachToTarget", { targetId: e.targetId, flatten: true }))?.sessionId || "";
    await embCall(e, "Page.enable", {}, e.sid);
    await embCall(e, "Emulation.setFocusEmulationEnabled", { enabled: true }, e.sid);
    // Hoja de estilo "adoptada": no está en el HTML, así que TikTok no la borra al rehacer la página.
    const inject = `(()=>{const css=${JSON.stringify(EMB_CSS[which])};const put=()=>{const d=document;if(!d.adoptedStyleSheets)return;if(!window.__panelSheet){window.__panelSheet=new CSSStyleSheet();window.__panelSheet.replaceSync(css)}if(!d.adoptedStyleSheets.includes(window.__panelSheet))d.adoptedStyleSheets=[...d.adoptedStyleSheets,window.__panelSheet];if(d.documentElement&&window.__pzK&&d.documentElement.style.getPropertyValue("--pz")!=String(window.__pzK))d.documentElement.style.setProperty("--pz",window.__pzK)};put();new MutationObserver(put).observe(document,{childList:true,subtree:true})})()`;
    await embCall(e, "Page.addScriptToEvaluateOnNewDocument", { source: inject }, e.sid);
    await embCall(e, "Page.navigate", { url: e.url }, e.sid);  // se carga TikTok ya con el ajuste listo
  }
  // La página completa necesita ~960 px de ancho: se dibuja más grande y se escala al recuadro. El chat solo, tal cual.
  // El chat solo: TikTok lo esconde si la página es angosta; se dibuja a 1000 px y se amplía con zoom (--pz) para que se lea grande.
  const k = Math.max(1, (which === "live" ? 960 : 1000) / w), vw = Math.round(w * k), vh = Math.round(h * k);
  e.sizeKey = Math.round(w) + "x" + Math.round(h);  // tamaño del recuadro que pidió el panel (si otro lo cambia, el panel se reajusta)
  if (e.w !== vw || e.h !== vh) {
    e.w = vw; e.h = vh;
    if (which === "chat") {
      const set = `window.__pzK=${k.toFixed(3)};document.documentElement&&document.documentElement.style.setProperty("--pz",window.__pzK)`;
      await embCall(e, "Page.addScriptToEvaluateOnNewDocument", { source: set }, e.sid);
      await embCall(e, "Runtime.evaluate", { expression: set }, e.sid);
    }
    await embCall(e, "Page.stopScreencast", {}, e.sid);
    await embCall(e, "Emulation.setDeviceMetricsOverride", { width: vw, height: vh, deviceScaleFactor: Math.max(1, 2 / k), mobile: false }, e.sid);
    await embCall(e, "Page.startScreencast", { format: "jpeg", quality: 72, maxWidth: w * 2, maxHeight: h * 2, everyNthFrame: 1 }, e.sid);
  }
  return { ok: true, vw, vh };
}
// Al arrancar el servidor, cierra las pestañas del panel que hayan quedado de antes (por id guardado o por la marca de la URL).
const EMB_OLD = embIds();  // leído al arrancar, antes de abrir ninguna pestaña nueva
setTimeout(async () => { try { const port = readCfg().tiktokCdpPort || 9333, now = Object.values(embs).map(e => e.targetId); for (const t of await (await fetch(`http://127.0.0.1:${port}/json`)).json()) if (t.type === "page" && !now.includes(t.id) && (EMB_OLD.includes(t.id) || /[?&]panel=1/.test(t.url))) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`); } catch {} embIdsSave(); }, 1500);
// Recarga una pestaña del panel (TikTok no siempre reconecta el chat por sí solo).
function embReload(e, why) { e.reloadAt = Date.now(); console.log(new Date().toLocaleTimeString(), `pestaña ${e.key}: recargando (${why})`); embCall(e, "Page.reload", { ignoreCache: false }, e.sid); }
// Cuando empieza un LIVE nuevo, las pestañas abiertas antes siguen en la sala vieja y no reciben comentarios: se recargan.
let ttLiveWas = null;
setInterval(async () => {
  if (!Object.values(embs).some(e => e.sid)) return;
  const live = !!(await ttStatus()).live;
  if (ttLiveWas === false && live) setTimeout(() => { for (const e of Object.values(embs)) if (e.sid) embReload(e, "LIVE nuevo"); }, 8000);
  ttLiveWas = live;
}, 5000);
// Sin nadie mirando 20 s, se cierra (no gasta CPU). Si se va a otro directo, regresa a tu LIVE a los 10 s.
setInterval(() => {
  for (const e of Object.values(embs)) {
    if (e.targetId && Date.now() - e.seenAt > 20000) { embClose(e.key); continue; }
    // Las pestañas internas del panel viven minimizadas: si alguien las saca del Dock, vuelven a esconderse.
    if (e.sid && e.targetId) embCall(e, "Browser.getWindowForTarget", { targetId: e.targetId }).then(w => {
      if (w && w.bounds && w.bounds.windowState !== "minimized") embCall(e, "Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "minimized" } });
    });
    if (e.targetId && awayFromLive(e.url)) {
      if (!e.awaySince) e.awaySince = Date.now();
      else if (Date.now() - e.awaySince > 10000) { e.awaySince = 0; embCall(e, "Page.navigate", { url: myLive() + (e.which === "chat" ? "&v=chat" : "") }, e.sid); }
    } else e.awaySince = 0;
    // ¿Tu LIVE está apagado? (sin video, TikTok desactiva los comentarios y no deja escribir)
    // Además se cuentan las filas del chat: si estás EN VIVO y la pestaña lleva 30 s sin ninguna, se quedó desconectada → se recarga.
    if (e.sid && !awayFromLive(e.url)) embCall(e, "Runtime.evaluate", { expression: `[document.querySelectorAll("video").length, document.querySelectorAll('[data-e2e="live-chat-container"] [data-index]').length]`, returnByValue: true }, e.sid).then(r => {
      const [n, rows] = r?.result?.value || []; if (typeof n !== "number") return;
      e.offN = n ? 0 : (e.offN || 0) + 1;
      e.emptyN = ttCache.v?.live && rows <= 1 ? (e.emptyN || 0) + 1 : 0;
      if (e.emptyN >= 15 && Date.now() - (e.reloadAt || 0) > 60000) { e.emptyN = 0; embReload(e, "chat vacío"); }
    }).catch(() => {});
    else e.offN = 0;
  }
}, 2000);
const KEYS = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
async function embInput(key, b) {
  const e = embOf(key), which = e.which;
  if (!e.sid) return { ok: false };
  e.seenAt = Date.now();
  const x = Number(b.x) || 0, y = Number(b.y) || 0, sid = e.sid;
  if (b.kind === "click") {
    await embCall(e, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sid);
    await embCall(e, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, sid);
    await embCall(e, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, sid);
  } else if (b.kind === "wheel") await embCall(e, "Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: Math.max(-3000, Math.min(3000, Number(b.dy) || 0)) }, sid);
  else if (b.kind === "text" && typeof b.text === "string") await embCall(e, "Input.insertText", { text: b.text.slice(0, 200) }, sid);
  else if (b.kind === "key" && KEYS[b.key]) {
    const k = { key: b.key, code: b.key, windowsVirtualKeyCode: KEYS[b.key], nativeVirtualKeyCode: KEYS[b.key] };
    await embCall(e, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...k }, sid);
    if (b.key === "Enter") await embCall(e, "Input.dispatchKeyEvent", { type: "char", ...k, text: "\r" }, sid);
    await embCall(e, "Input.dispatchKeyEvent", { type: "keyUp", ...k }, sid);
  } else if (b.kind === "home") await embCall(e, "Page.navigate", { url: myLive() + (which === "chat" ? "&v=chat" : "") }, sid);
  return { ok: true };
}
// Ventana de chat de TikTok (Chrome aparte). Ya NO se abre al arrancar el panel: se abre cuando empiezas un LIVE
// solo con el botón 📱 TikTok (o al empezar el LIVE si en Ajustes eliges "Abrir sola al iniciar el LIVE").
let ttOpenAt = 0;
const ttCdp = () => `http://127.0.0.1:${readCfg().tiktokCdpPort || 9333}`;
const ttChatUp = async () => { try { return (await (await fetch(`${ttCdp()}/json/version`)).json()).webSocketDebuggerUrl || ""; } catch { return ""; } };
// Cambia el estado de la ventana principal de chat (normal = al frente, minimized = escondida en el Dock).
async function ttChatWindow(state) {
  const wsUrl = await ttChatUp(); if (!wsUrl) return false;
  let list = []; try { list = await (await fetch(`${ttCdp()}/json`)).json(); } catch {}
  const mine = Object.values(embs).map(e => e.targetId).concat(embIds());
  const pg = list.find(t => t.type === "page" && /tiktok\.com/.test(t.url) && !/[?&]panel=1/.test(t.url) && !mine.includes(t.id));
  if (!pg) return false;
  const ws = new WebSocket(wsUrl); let n = 0;
  const call = (method, params) => new Promise(res => { const id = ++n; const h = ev => { const m = JSON.parse(ev.data); if (m.id === id) { ws.removeEventListener("message", h); res(m.result || null); } }; ws.addEventListener("message", h); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => res(null), 3000); });
  try {
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const w = await call("Browser.getWindowForTarget", { targetId: pg.id });
    if (!w) return false;
    if (state === "normal") { await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "normal" } }); await call("Target.activateTarget", { targetId: pg.id }); }
    else await call("Browser.setWindowBounds", { windowId: w.windowId, bounds: { windowState: "minimized" } });
    return true;
  } catch { return false; } finally { try { ws.close(); } catch {} }
}
// Abre la ventana si no está (máx. una vez cada 30 s). minimized: se abre y se esconde en cuanto carga.
function openTtChat(minimized = false) {
  const c = readCfg(), user = c.channels?.tiktok;
  if (!user || Date.now() - ttOpenAt < 30000) return false;
  ttOpenAt = Date.now();
  execFile("open", ["-na", "Google Chrome", "--args", `--user-data-dir=${HOME}/Library/Application Support/ChatTikTok`, "--mute-audio",
    `--remote-debugging-port=${c.tiktokCdpPort || 9333}`, "--no-first-run", `--app=https://www.tiktok.com/@${encodeURIComponent(user)}/live`], () => {});
  if (minimized) (async () => { for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 750)); if (await ttChatWindow("minimized")) return; } })();
  return true;
}
// Botón del panel: abre la ventana o la trae al frente.
async function ttChatShow() {
  // Si la ventana normal de TikTok sigue abierta, al frente. Si la cerraste (Chrome sigue corriendo) o no existe, se abre
  // otra: así nunca queda a la vista una de las pestañas internas del panel ("?panel=1", recortadas y sin comentarios).
  if (await ttChatUp() && await ttChatWindow("normal")) return { ok: true, msg: "Ventana de TikTok al frente" };
  ttOpenAt = 0; return { ok: openTtChat(false), msg: "Abriendo la ventana de TikTok…" };
}
// Al empezar un LIVE (o si el panel arranca con el LIVE ya encendido), se abre la ventana de chat para que lleguen
// los comentarios y el sonido. Solo si en Ajustes "Ventana de TikTok" = "al iniciar LIVE" (lo normal).
let ttAutoWas = null, ttLiveN = 0;
setInterval(async () => {
  const c = readCfg();
  if (!c.channels?.tiktok || c.ttWindow !== "live" || c.destinos?.tiktok?.enabled === false) { ttAutoWas = null; return; }
  const live = !!(await ttStatus()).live;
  ttLiveN = live ? ttLiveN + 1 : 0;  // dos lecturas seguidas (10 s) para no abrirla por un parpadeo
  if (live && ttLiveN === 2 && !(await ttChatUp())) { console.log(new Date().toLocaleTimeString(), "LIVE de TikTok detectado: abriendo la ventana de chat"); ttOpenAt = 0; openTtChat(false); }
  ttAutoWas = live;
}, 5000);


// ---------- Escuchar comentarios: salidas de audio y prueba ----------
// Lista de salidas (audífonos, bocinas…) tal como las ve macOS.
async function salidasAudio() {
  const out = await new Promise(r => execFile("/usr/bin/say", ["-a", "?"], (e, so) => r(so || "")));
  return [...new Set(out.split("\n").map(l => l.replace(/^\s*\d+\s+/, "").trim()).filter(n => n && !/teams|zoom|blackhole|virtual/i.test(n)))];
}
// macOS "say -a" se cae si recibe el nombre de la salida: hay que darle su número.
const sayDev = name => new Promise(r => { if (!name) return r(""); execFile("/usr/bin/say", ["-a", "?"], (e, so) => { const l = String(so || "").split("\n").find(x => x.replace(/^\s*\d+\s+/, "").trim() === name); r(l ? l.trim().split(/\s+/)[0] : ""); }); });
// Suena el aviso y la voz por la salida elegida (si no está conectada, por la de la Mac).
function probarVoz(st) {
  const dev = st.salida || "";
  const aviso = () => dev ? execFile("/opt/homebrew/bin/play", ["-q", "-v", "0.6", "/System/Library/Sounds/Pop.aiff"], { env: { ...process.env, AUDIODEV: dev } }, e => e && execFile("/usr/bin/afplay", ["-v", "0.6", "/System/Library/Sounds/Pop.aiff"], () => {}))
    : execFile("/usr/bin/afplay", ["-v", "0.6", "/System/Library/Sounds/Pop.aiff"], () => {});
  const voz = async () => { const id = await sayDev(dev); execFile("/usr/bin/say", [...(id ? ["-a", id] : []), "-r", "185", "Prueba. Así se escuchan los comentarios."], () => {}); };
  if (st.sonido) aviso();
  if (st.voz) setTimeout(voz, st.sonido ? 600 : 0);
  if (!st.sonido && !st.voz) aviso();
}

// ---------- Espectadores (datos públicos) ----------
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0 Safari/537.36";
const vcache = {};
async function cached(key, ms, fn) { const c = vcache[key]; if (c && Date.now() - c.t < ms) return c.v; let v = null; try { v = await fn(); } catch {} vcache[key] = { t: Date.now(), v }; return v; }
async function viewers() {
  const ch = readCfg().channels || {};
  const out = {};
  if (ch.kick) out.kick = await cached("k:" + ch.kick, 20000, async () => {
    const j = await (await fetch("https://kick.com/api/v2/channels/" + encodeURIComponent(ch.kick), { headers: { "user-agent": UA, accept: "application/json" } })).json();
    return j.livestream ? (j.livestream.viewer_count ?? 0) : null;
  });
  if (ch.twitch) out.twitch = await cached("t:" + ch.twitch, 30000, async () => {
    const t = (await (await fetch("https://decapi.me/twitch/viewercount/" + encodeURIComponent(ch.twitch))).text()).trim();
    return /^\d+$/.test(t) ? Number(t) : null;
  });
  if (ttWs && ttWs.readyState === 1) out.tiktok = await cached("tt", 10000, () => new Promise(res => {
    const id = Math.floor(Math.random() * 1e9);
    const h = e => { const m = JSON.parse(e.data); if (m.id === id) { ttWs.removeEventListener("message", h); const v = m.result?.result?.value; res(v == null ? null : v); } };
    ttWs.addEventListener("message", h);
    ttWs.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { returnByValue: true, expression: `(()=>{const e=document.querySelector('[data-e2e="live-people-count"],[data-e2e*="viewer"],[data-e2e*="people"]');if(!e)return null;const t=e.innerText.trim().replace(/,/g,"");const n=parseFloat(t);if(isNaN(n))return null;return /k/i.test(t)?Math.round(n*1000):/m/i.test(t)?Math.round(n*1e6):Math.round(n)})()` } }));
    setTimeout(() => res(null), 2500);
  }));
  return out;
}


// ---------- Privacidad para TikTok (escena) y micrófono a nivel de macOS ----------
const BIN = `${ROOT}/bin`;
const runJson = async (cmd, args) => { try { return JSON.parse((await run(`${BIN}/${cmd}`, args)).trim().split("\n").pop()); } catch { return null; } };
const PRIV_FILE = `${HOME}/.panel-stream-privacy.json`;
const privState = () => { try { return JSON.parse(fs.readFileSync(PRIV_FILE, "utf8")); } catch { return null; } };
async function micStatus() { const d = readCfg().privacy?.micDevice; return d ? await runJson("mic", [d, "status"]) : null; }
async function micSet(mute) { const d = readCfg().privacy?.micDevice; return d ? await runJson("mic", [d, mute ? "mute" : "unmute"]) : null; }
const norm = x => String(x || "").normalize("NFC").toLowerCase();
async function ttSet(name) {
  const r = await runJson("ttscene", ["set", name]);
  if (!r || !r.ok) return { ok: false, error: r?.error || "falló" };
  for (let i = 0; i < 8; i++) { await new Promise(z => setTimeout(z, 500)); const c = await runJson("ttscene", ["current"]); if (c && norm(c.current) === norm(r.pressed)) return { ok: true, scene: c.current }; }
  return { ok: false, error: "no cambió" };
}

// CAM en TikTok: alterna entre tu escena normal y una gemela sin cámara.
const CAM_FILE = `${HOME}/.panel-stream-ttcam.json`;
async function ttCam(off) {
  const pv = readCfg().privacy || {};
  if (!pv.tiktokNoCamScene) return { ok: false, error: "sin escena gemela" };
  if (!(await ttRunning())) return { ok: false, error: "app cerrada" };
  const cur = (await runJson("ttscene", ["current"]))?.current || "";
  const isOff = norm(cur) === norm(pv.tiktokNoCamScene);
  // En Privacidad la cámara no se ve (pantalla de espera): cuenta como apagada y no se toca.
  if (pv.tiktokScene && norm(cur) === norm(pv.tiktokScene)) return off == null ? { ok: true, camOff: true, privacy: true } : { ok: false, camOff: true, error: "quita la Privacidad primero" };
  if (off == null) return { ok: true, camOff: isOff };
  if (off && !isOff) { fs.writeFileSync(CAM_FILE, JSON.stringify({ back: cur })); const r = await ttSet(pv.tiktokNoCamScene); return { ...r, camOff: r.ok }; }
  if (!off && isOff) { let back = ""; try { back = JSON.parse(fs.readFileSync(CAM_FILE, "utf8")).back; } catch {} if (!back) return { ok: false, error: "no sé a qué escena regresar" }; const r = await ttSet(back); return { ...r, camOff: !r.ok }; }
  return { ok: true, camOff: isOff };
}
// Escena "normal" de TikTok a la que volver: la guardada; si no, la de CAM; si no, la primera que no sea Privacidad ni la gemela sin cámara.
async function ttHomeScene(pv, saved) {
  const skip = [pv.tiktokScene, pv.tiktokNoCamScene].map(norm);
  // La escena en la que estabas (aunque sea la "sin cámara": si tenías la cámara apagada, sigue apagada).
  if (saved && norm(saved) !== norm(pv.tiktokScene)) return saved;
  try { const b = JSON.parse(fs.readFileSync(CAM_FILE, "utf8")).back; if (b && !skip.includes(norm(b))) return b; } catch {}
  const l = await runJson("ttscene", ["list"]);
  return (l?.scenes || []).find(x => !skip.includes(norm(x))) || "";
}
async function privacy(on) {
  const pv = readCfg().privacy || {}, out = { tiktok: null, mic: null };
  if (on) {
    const st = { at: Date.now() };
    if (pv.tiktokScene && await ttRunning()) {
      let cur = "";
      for (let i = 0; i < 3 && !cur; i++) cur = (await runJson("ttscene", ["current"]))?.current || "";
      if (norm(cur) !== norm(pv.tiktokScene)) st.ttScene = cur;
      out.tiktok = await ttSet(pv.tiktokScene);
    }
    if (pv.micDevice) { const m = await micStatus(); st.micWasMuted = !!m?.muted; out.mic = await micSet(true); }
    fs.writeFileSync(PRIV_FILE, JSON.stringify(st));
  } else {
    const st = privState() || {};
    if (pv.tiktokScene && await ttRunning()) {
      const cur = (await runJson("ttscene", ["current"]))?.current || "";
      // Solo regresa si sigue en la escena de Privacidad (si ya la cambiaste a mano, no se toca).
      if (!cur || norm(cur) === norm(pv.tiktokScene)) {
        const back = await ttHomeScene(pv, st.ttScene);
        out.tiktok = back ? await ttSet(back) : { ok: false, error: "no sé a qué escena regresar" };
        if (back && !out.tiktok.ok) out.tiktok = await ttSet(back);  // un reintento
      } else out.tiktok = { ok: true, scene: cur };
    }
    if (pv.micDevice && !st.micWasMuted) out.mic = await micSet(false);
    if (!out.tiktok || out.tiktok.ok) { try { fs.unlinkSync(PRIV_FILE); } catch {} }
  }
  ttCache.t = 0;
  return out;
}

// ---------- Volúmenes de TikTok LIVE Studio (solo lectura) ----------
// LIVE Studio guarda su mezcladora en services.json en cuanto la cambias. El panel solo la lee: escribir ahí con la app abierta la dañaría.
const TT_STORE = `${HOME}/Library/Application Support/TikTok LIVE Studio/TTStore/services.json`;
let ttAudioC = { m: 0, items: [] };
function ttAudio() {
  try {
    const m = fs.statSync(TT_STORE).mtimeMs; if (m === ttAudioC.m) return ttAudioC.items;
    const d = JSON.parse(fs.readFileSync(TT_STORE, "utf8")), st = d.StreamSetting?.state || {}, ss = d.SourceService?.state || {};
    const it = (kind, name, a) => ({ kind, name: String(name || ""), vol: Math.round((Number(a.volume) || 0) * 100), mute: !!a.isMute });
    const items = [
      ...(st.audioInputs || []).filter(a => !a.disabled).map(a => it("mic", a.name, a)),
      ...Object.values(ss.sceneSource?.[ss.currentScene]?.data || {}).filter(x => x.audio && x.visible !== false).map(x => it("source", x.name, x.audio)),
      ...(st.audioOutputs || []).filter(a => !a.disabled).map(a => it("output", a.name, a))
    ];
    ttAudioC = { m, items };
  } catch {}  // archivo a medio escribir: se queda la última lectura buena
  return ttAudioC.items;
}

// ---------- HTTP ----------
const body = req => new Promise(r => { let s = ""; req.on("data", c => s += c); req.on("end", () => { try { r(JSON.parse(s || "{}")); } catch { r({}); } }); });
const send = (res, code, obj, type = "application/json") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(type === "application/json" ? JSON.stringify(obj) : obj); };
http.createServer(async (req, res) => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || "")) return send(res, 403, { error: "solo local" });
  const u = new URL(req.url, "http://x");
  if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) return send(res, 200, fs.readFileSync(PANEL, "utf8"), "text/html; charset=utf-8");
  // Conectar Spotify: ida a su página y regreso con el permiso.
  if (req.method === "GET" && u.pathname === "/spotify") { const to = musica.entrar(`http://127.0.0.1:${PORT}/callback`); res.writeHead(302, { location: to || "/", "cache-control": "no-store" }); return res.end(); }
  if (req.method === "GET" && u.pathname === "/callback") { const err = await musica.volver(u.searchParams);
    return send(res, err ? 400 : 200, `<!doctype html><meta charset="utf-8"><title>Spotify</title><body style="background:#0b0e08;color:#e9eed9;font:20px system-ui;padding:60px;text-align:center"><p>${err || "✅ Spotify conectado. Ya puedes cerrar esta pestaña."}</p><a style="color:#c9dc8a" href="/">Ir al panel</a>`, "text/html; charset=utf-8"); }
  if (req.method !== "POST") return send(res, 404, {});
  if (req.headers["x-panel"] !== "1") return send(res, 403, {});
  const b = await body(req);
  if (u.pathname === "/api/obs") { if (BLOCKED.has(b.requestType)) return send(res, 403, { error: "bloqueado" }); return send(res, 200, await obsReq(b.requestType, b.requestData || {})); }
  if (u.pathname === "/api/privacy") return send(res, 200, b.on == null ? { on: !!privState() } : await privacy(!!b.on));
  if (u.pathname === "/api/tiktok/cam") return send(res, 200, await ttCam(b.off == null ? null : !!b.off));
  if (u.pathname === "/api/mic") return send(res, 200, b.mute == null ? (await micStatus()) || {} : (await micSet(!!b.mute)) || {});
  if (u.pathname === "/api/voz") {  // escuchar comentarios: leerlos en voz alta / aviso al llegar / por dónde suenan (lo usa sonido-chat.mjs)
    const f = `${HOME}/.stream/voz.json`; let st = { voz: true, sonido: true, salida: "" }; try { st = { ...st, ...JSON.parse(fs.readFileSync(f, "utf8")) }; } catch {}
    let ch = false;
    if (typeof b.voz === "boolean") { st.voz = b.voz; ch = true; } if (typeof b.sonido === "boolean") { st.sonido = b.sonido; ch = true; }
    if (typeof b.salida === "string") { st.salida = b.salida.replace(/[^\p{L}\p{N} ._()\-]/gu, "").slice(0, 60); ch = true; }
    if (ch) { fs.mkdirSync(`${HOME}/.stream`, { recursive: true }); fs.writeFileSync(f, JSON.stringify(st)); if (b.voz === false) execFile("pkill", ["-x", "say"], () => {}); }
    if (b.salidas) st.salidas = await salidasAudio();
    if (b.probar) probarVoz(st);
    return send(res, 200, st);
  }
  if (u.pathname === "/api/tiktok/embed/list") return send(res, 200, Object.values(embs).map(e => ({ key: e.key, size: e.sizeKey, vw: e.w, vh: e.h, open: !!e.targetId, url: e.url, seen: Date.now() - e.seenAt })));
  if (u.pathname.startsWith("/api/tiktok/embed")) {
    const which = b.which === "chat" ? "chat" : "live", cid = String(b.cid || "").replace(/[^a-z0-9]/gi, "").slice(0, 12), key = cid ? `${which}@${cid}` : which, e = embOf(key);
    if (u.pathname === "/api/tiktok/embed") return send(res, 200, b.close ? (await embClose(key), { ok: true }) : await embOpen(key, b.w, b.h));
    if (u.pathname === "/api/tiktok/embed/frame") { e.seenAt = Date.now(); return send(res, 200, e.frame ? { ok: true, img: e.frame, away: !/^about:/.test(e.url || "about:") && awayFromLive(e.url), off: (e.offN || 0) >= 3, key: e.sizeKey || "" } : { ok: false, closed: !e.targetId }); }
    if (u.pathname === "/api/tiktok/embed/input") return send(res, 200, await embInput(key, b));
  }
  if (u.pathname === "/api/tiktok/input") return send(res, 200, await ttInput(b));
  if (u.pathname === "/api/tiktok/scenes") return send(res, 200, (await ttRunning()) ? (await runJson("ttscene", ["list"])) || {} : {});
  if (u.pathname === "/api/tiktok/audio") return send(res, 200, { items: (await ttRunning()) ? ttAudio() : [] });
  if (u.pathname === "/api/musica") return send(res, 200, { ...(await musica.api(b)), mac: ttAudio().find(a => a.kind === "output") || null });  // mac = cuánto sonido de la Mac capta tu LIVE
  if (u.pathname === "/api/meters") return send(res, 200, Date.now() - metersAt < 1500 ? meters : {});
  if (u.pathname === "/api/viewers") return send(res, 200, await viewers());
  if (u.pathname === "/api/chat") { const since = Number(b.since) || 0; return send(res, 200, { last: chatId, items: chat.filter(c => c.id > since).slice(-80) }); }
  if (u.pathname === "/api/config/get") return send(res, 200, readCfg());
  if (u.pathname === "/api/config/set") {
    // Nombres de canal: solo letras, números, punto, guion y guion bajo (van dentro de URLs y del código de la página de TikTok).
    if (b.channels && typeof b.channels === "object") for (const k of Object.keys(b.channels)) b.channels[k] = String(b.channels[k] || "").trim().replace(/^@/, "").replace(/[^\w.\-]/g, "").slice(0, 40);
    if (b.ttWindow != null) b.ttWindow = b.ttWindow === "live" ? "live" : "button";
    if (b.tiktokCdpPort != null) b.tiktokCdpPort = Math.min(65535, Math.max(1024, Number(b.tiktokCdpPort) || 9333));
    fs.writeFileSync(CFG_FILE, JSON.stringify({ ...readCfg(), ...b, configured: true }, null, 2), { mode: 0o600 }); return send(res, 200, readCfg());
  }
  if (u.pathname === "/api/obs/profiles") return send(res, 200, profilesStatus());
  if (u.pathname === "/api/obs/state") return send(res, 200, { ready: obsReady, running: (await run("/usr/bin/pgrep", ["-x", "OBS"])).trim() !== "" });
  if (u.pathname === "/api/apps/quit") {
    // Cierra OBS y/o TikTok LIVE Studio de forma normal (como Cmd+Q). Nunca a la fuerza.
    const NAMES = { obs: "OBS", tiktok: "TikTok LIVE Studio" }, out = {};
    for (const k of [].concat(b.apps || [])) if (NAMES[k]) { await run("/usr/bin/osascript", ["-e", `tell application "${NAMES[k]}" to quit`]); out[k] = true; }
    ttCache.t = 0; return send(res, 200, { ok: true, quit: out });
  }
  if (u.pathname === "/api/obs/open") { await run("/usr/bin/open", ["-a", "OBS"]); return send(res, 200, { ok: true }); }
  if (u.pathname === "/api/obs/preview") return send(res, 200, await obsPreview());
  if (u.pathname === "/api/tiktok/preview") return send(res, 200, await ttPreview());
  if (u.pathname === "/api/tiktok/status") return send(res, 200, await ttStatus());
  if (u.pathname === "/api/tiktok/start") return send(res, 200, await ttStart());
  if (u.pathname === "/api/tiktok/stop") return send(res, 200, await ttStop());
  if (u.pathname === "/api/tiktok/window") return send(res, 200, await ttChatShow());
  if (u.pathname === "/api/tiktok/open") { await run("/usr/bin/open", ["-a", "TikTok LIVE Studio"]); ttCache.t = 0; return send(res, 200, { ok: true }); }
  send(res, 404, {});
}).listen(PORT, "127.0.0.1", () => console.log("Panel en http://127.0.0.1:" + PORT));

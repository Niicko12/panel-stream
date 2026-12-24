// Música pedida por el chat: "!musica nombre de la canción" -> se busca en Spotify y suena en la app de Spotify de esta Mac.
// Apagado por defecto. Con el interruptor apagado no se busca, no se abre ni se toca Spotify.
import fs from "node:fs";
import crypto from "node:crypto";
import { execFile } from "node:child_process";

const CMD = /^!\s*(?:m[uú]sica|canci[oó]n|pon|sr)(?:\s+(.*))?$/iu;
const MAX_COLA = 20, MAX_MS = 8 * 60000;

// Devuelve lo que se pidió ("" si solo escribió el comando) o null si el comentario no es un pedido.
export const leerPedido = t => { const m = String(t || "").trim().match(CMD); return m ? (m[1] || "").trim().slice(0, 120) : null; };
export const idDeEnlace = t => (String(t).match(/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/) || [])[1] || "";

const jxa = (code, ...args) => new Promise(r => execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", code, ...args], { timeout: 8000 },
  (e, so, se) => { if (e) return r({ error: /-1743|not authori[sz]ed|no autoriz/i.test(String(se)) ? "permiso" : "spotify" }); try { r(JSON.parse(so)); } catch { r({ error: "spotify" }); } }));
const ESTADO = `function run(){const s=Application("Spotify");if(!s.running())return JSON.stringify({open:false});
  const o={open:true,state:s.playerState(),vol:s.soundVolume()};
  try{const t=s.currentTrack;o.id=t.id();o.name=t.name();o.artist=t.artist();o.dur=t.duration();o.pos=s.playerPosition()*1000;}catch(e){}
  return JSON.stringify(o);}`;
const PONER = `function run(a){Application("Spotify").playTrack(a[0]);return "{}";}`;
const PAUSA = `function run(){const s=Application("Spotify");if(s.running())s.pause();return "{}";}`;
const VOLUMEN = `function run(a){const s=Application("Spotify");if(s.running())s.soundVolume=Number(a[0]);return "{}";}`;
export const spotifyMac = {
  estado: () => jxa(ESTADO),
  poner: async uri => { await new Promise(r => execFile("/usr/bin/open", ["-gj", "-a", "Spotify"], () => r())); return jxa(PONER, uri); },
  pausa: () => jxa(PAUSA),
  volumen: v => jxa(VOLUMEN, String(v))
};

export function crearMusica(dir, player = spotifyMac, pedir = fetch) {
  const F = `${dir}/musica.json`, FK = `${dir}/spotify.json`;  // spotify.json guarda el permiso de Spotify: nunca se manda al navegador
  const leer = (f, d) => { try { return { ...d, ...JSON.parse(fs.readFileSync(f, "utf8")) }; } catch { return { ...d }; } };
  const cfg = leer(F, { on: false, vol: 35 });
  let clave = leer(FK, { id: "", refresh: "" });
  const cola = []; let ahora = null, n = 0, aviso = "", ocupado = false, token = null, ultimo = {}, sonabaAntes = false, pendientes = 0;
  const guardar = () => fs.writeFileSync(F, JSON.stringify(cfg));

  // Entrada con PKCE: no hay clave secreta. Tú aceptas en la página de Spotify y aquí solo queda el permiso para buscar.
  const guardarClave = () => fs.writeFileSync(FK, JSON.stringify(clave), { mode: 0o600 });
  let entrada = null, renovando = null;
  async function canje(datos) {
    const r = await pedir("https://accounts.spotify.com/api/token", { method: "POST", signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: clave.id, ...datos }).toString() });
    if (!r.ok) {
      if (r.status === 400 && datos.refresh_token) { clave.refresh = ""; guardarClave(); throw new Error("El permiso de Spotify venció: vuelve a conectarlo"); }
      throw new Error(`Spotify respondió ${r.status}`);
    }
    const j = await r.json(); token = { v: j.access_token, hasta: Date.now() + (j.expires_in - 60) * 1000 };
    if (j.refresh_token) { clave.refresh = j.refresh_token; guardarClave(); }
    return token.v;
  }
  async function getToken() {
    if (token && Date.now() < token.hasta) return token.v;
    if (!clave.id || !clave.refresh) throw new Error("Falta conectar Spotify");
    return renovando ||= canje({ grant_type: "refresh_token", refresh_token: clave.refresh }).finally(() => { renovando = null; });
  }
  function entrar(redirect) {
    if (!clave.id) return "";
    const verifier = crypto.randomBytes(48).toString("base64url"), state = crypto.randomBytes(16).toString("hex");
    entrada = { verifier, state, redirect, t: Date.now() };
    return "https://accounts.spotify.com/authorize?" + new URLSearchParams({ client_id: clave.id, response_type: "code", redirect_uri: redirect, state,
      code_challenge_method: "S256", code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url") });
  }
  async function volver(q) {
    const e = entrada; entrada = null;
    if (!e || q.get("state") !== e.state || Date.now() - e.t > 600000) return "La entrada venció. Vuelve al panel y toca Conectar Spotify.";
    if (!q.get("code")) return "Spotify no dio permiso. Vuelve al panel e intenta otra vez.";
    try { await canje({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: e.redirect, code_verifier: e.verifier }); aviso = ""; return ""; }
    catch (x) { return "No se pudo conectar: " + x.message; }
  }
  async function buscar(q) {
    const id = idDeEnlace(q);
    if (id) {  // enlace directo: no necesita clave
      const r = await pedir("https://open.spotify.com/oembed?url=" + encodeURIComponent("https://open.spotify.com/track/" + id), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      return { uri: "spotify:track:" + id, name: String((await r.json()).title || "Canción"), artist: "", ms: 0 };
    }
    const r = await pedir("https://api.spotify.com/v1/search?type=track&limit=5&q=" + encodeURIComponent(q), { headers: { authorization: "Bearer " + await getToken() }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) token = null;
    if (!r.ok) throw new Error(r.status === 429 ? "Spotify pide esperar un momento" : `Spotify respondió ${r.status}`);
    const t = ((await r.json()).tracks?.items || []).find(x => x && x.uri && x.duration_ms <= MAX_MS);
    return t ? { uri: t.uri, name: t.name, artist: (t.artists || []).map(a => a.name).join(", "), ms: t.duration_ms } : null;
  }
  async function agregar(user, q) {
    if (!q) return;
    if (cola.length + pendientes >= MAX_COLA) { aviso = "La lista está llena"; return; }
    if (cola.some(c => c.user === user)) { aviso = `${user} ya tiene una canción en la lista`; return; }  // una en espera por persona
    pendientes++;
    try {
      const t = await buscar(q);
      if (!cfg.on) return;
      if (!t) aviso = `No encontré "${q}"`;
      else if (cola.some(c => c.uri === t.uri) || ahora?.uri === t.uri) aviso = `"${t.name}" ya está en la lista`;
      else if (!cola.some(c => c.user === user)) { cola.push({ n: ++n, user, ...t }); aviso = ""; }
    } catch (e) { aviso = e.name === "TimeoutError" || e.message === "fetch failed" ? "Sin conexión con Spotify" : e.message; }
    finally { pendientes--; }
  }
  function comentario(user, texto) { if (!cfg.on) return; const q = leerPedido(texto); if (q) return agregar(user, q); }

  const falla = r => { if (r?.error) aviso = r.error === "permiso" ? "macOS no deja controlar Spotify: Ajustes > Privacidad y seguridad > Automatización" : "Spotify no respondió"; return !!r?.error; };
  async function siguiente(st) {
    const c = cola[0];
    if (!c) { ahora = null; if (!sonabaAntes) await player.pausa(); return; }
    if (!ahora) sonabaAntes = st?.state === "playing";
    if (falla(await player.poner(c.uri))) return;
    cola.shift(); ahora = { ...c, t: Date.now(), id: "" };
    await player.volumen(cfg.vol);
  }
  async function paso() {
    if (!cfg.on || ocupado || (!ahora && !cola.length)) return;
    ocupado = true;
    try {
      const st = await player.estado(); if (falla(st)) return; ultimo = st;
      if (!ahora) {
        // Si ya sonaba música tuya, se espera a que termine esa canción.
        if (st.state !== "playing" || st.dur - st.pos < 2000) await siguiente(st);
        return;
      }
      if (Date.now() - ahora.t < 5000) return;             // Spotify tarda en cambiar de canción
      if (!ahora.id) { ahora.id = st.id || "-"; }          // puede no ser el mismo id que se pidió (versión por país)
      const acabo = !st.open || st.id !== ahora.id || (st.state === "playing" && st.dur - st.pos < 1500) || (st.state !== "playing" && st.pos < 1000);
      if (acabo) await siguiente(st);
    } finally { ocupado = false; }
  }
  const ver = () => ({ on: cfg.on, vol: cfg.vol, clave: !!(clave.id && clave.refresh), tieneId: !!clave.id, aviso, ahora: ahora && { name: ahora.name, artist: ahora.artist || (ahora.id && ultimo.artist) || "", user: ahora.user },
    cola: cola.map(c => ({ n: c.n, name: c.name, artist: c.artist, user: c.user })) });

  async function api(b) {
    if (typeof b.id === "string") {
      const id = b.id.trim(); if (!/^[a-z0-9]{32}$/i.test(id)) return { ...ver(), error: "Ese Client ID no es válido (son 32 letras y números)" };
      if (id !== clave.id) { clave = { id, refresh: "" }; token = null; guardarClave(); }
    }
    if (Number.isFinite(b.vol)) { cfg.vol = Math.min(100, Math.max(0, Math.round(b.vol))); guardar(); if (ahora) await player.volumen(cfg.vol); }
    if (typeof b.on === "boolean" && b.on !== cfg.on) {
      cfg.on = b.on; guardar(); aviso = "";
      if (!b.on) { cola.length = 0; if (ahora) { ahora = null; await player.pausa(); } }  // vuelve a quedar solo el juego
    }
    if (b.quitar) { const i = cola.findIndex(c => c.n === b.quitar); if (i >= 0) cola.splice(i, 1); }
    if (b.saltar && ahora && !ocupado) { ocupado = true; try { await siguiente(ultimo); } finally { ocupado = false; } }
    if (typeof b.pedir === "string" && cfg.on) await agregar("Tú", idDeEnlace(b.pedir) ? b.pedir : b.pedir.trim().slice(0, 120));
    return ver();
  }
  return { comentario, paso, api, ver, entrar, volver };
}

// Música pedida por el chat: "!musica nombre de la canción" -> se busca en Spotify y suena en la app de Spotify de esta Mac.
// Apagado por defecto. Con el interruptor apagado no se busca, no se abre ni se toca Spotify.
import fs from "node:fs";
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
  const F = `${dir}/musica.json`, FK = `${dir}/spotify.json`;  // spotify.json guarda la clave: nunca se manda al navegador
  const leer = (f, d) => { try { return { ...d, ...JSON.parse(fs.readFileSync(f, "utf8")) }; } catch { return { ...d }; } };
  const cfg = leer(F, { on: false, vol: 35 });
  let clave = leer(FK, { id: "", secret: "" });
  const cola = []; let ahora = null, n = 0, aviso = "", ocupado = false, token = null, ultimo = {}, sonabaAntes = false, pendientes = 0;
  const guardar = () => fs.writeFileSync(F, JSON.stringify(cfg));

  async function getToken() {
    if (token && Date.now() < token.hasta) return token.v;
    if (!clave.id || !clave.secret) throw new Error("Falta conectar Spotify");
    const r = await pedir("https://accounts.spotify.com/api/token", { method: "POST", signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: "Basic " + Buffer.from(`${clave.id}:${clave.secret}`).toString("base64") }, body: "grant_type=client_credentials" });
    if (!r.ok) throw new Error(r.status === 400 || r.status === 401 ? "Spotify rechazó el Client ID o el Client Secret" : `Spotify respondió ${r.status}`);
    const j = await r.json(); token = { v: j.access_token, hasta: Date.now() + (j.expires_in - 60) * 1000 }; return token.v;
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
  const ver = () => ({ on: cfg.on, vol: cfg.vol, clave: !!(clave.id && clave.secret), aviso, ahora: ahora && { name: ahora.name, artist: ahora.artist || (ahora.id && ultimo.artist) || "", user: ahora.user },
    cola: cola.map(c => ({ n: c.n, name: c.name, artist: c.artist, user: c.user })) });

  async function api(b) {
    if (typeof b.id === "string" && typeof b.secret === "string") {
      const antes = clave; clave = { id: b.id.trim(), secret: b.secret.trim() }; token = null;
      try { await getToken(); fs.writeFileSync(FK, JSON.stringify(clave), { mode: 0o600 }); aviso = ""; }
      catch (e) { clave = antes; token = null; return { ...ver(), error: e.message }; }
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
  return { comentario, paso, api, ver };
}

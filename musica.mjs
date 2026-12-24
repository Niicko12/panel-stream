// Música del LIVE: la eliges tú desde el panel y suena en la app de Spotify de esta Mac.
// Aparte, y apagado por defecto, el público puede pedir canciones con "!musica nombre de la canción".
import fs from "node:fs";
import crypto from "node:crypto";
import { execFile } from "node:child_process";

const CMD = /^!\s*(?:m[uú]sica|canci[oó]n|pon|sr)(?:\s+(.*))?$/iu;
const MAX_COLA = 20, MAX_MS = 8 * 60000;

// Devuelve lo que se pidió ("" si solo escribió el comando) o null si el comentario no es un pedido.
export const leerPedido = t => { const m = String(t || "").trim().match(CMD); return m ? (m[1] || "").trim().slice(0, 120) : null; };
// Enlace de canción, playlist o álbum -> spotify:tipo:id
export const uriDeEnlace = t => { const m = String(t).match(/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?|spotify:)(track|playlist|album)[/:]([A-Za-z0-9]{22})/); return m ? `spotify:${m[1]}:${m[2]}` : ""; };
// Portadas: solo imágenes de los servidores de Spotify.
const portada = u => /^https:\/\/[a-z0-9.-]+\.(scdn\.co|spotifycdn\.com)\//i.test(u || "") ? String(u) : "";
const URI = /^spotify:(track|playlist|album):[A-Za-z0-9]{22}$/;

const jxa = (code, ...args) => new Promise(r => execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", code, ...args], { timeout: 8000 },
  (e, so, se) => { if (e) return r({ error: /-1743|not authori[sz]ed|no autoriz/i.test(String(se)) ? "permiso" : "spotify" }); try { r(JSON.parse(so)); } catch { r({ error: "spotify" }); } }));
const ESTADO = `function run(){const s=Application("Spotify");if(!s.running())return JSON.stringify({open:false});
  const o={open:true,state:s.playerState(),vol:s.soundVolume()};
  try{const t=s.currentTrack;o.id=t.id();o.name=t.name();o.artist=t.artist();o.dur=t.duration();o.pos=s.playerPosition()*1000;o.img=t.artworkUrl();}catch(e){}
  return JSON.stringify(o);}`;
const PONER = `function run(a){Application("Spotify").playTrack(a[0]);return "{}";}`;
const PAUSA = `function run(){const s=Application("Spotify");if(s.running())s.pause();return "{}";}`;
const CONTROL = `function run(a){const s=Application("Spotify");if(a[0]==="play")s.playpause();else if(a[0]==="next")s.nextTrack();else s.previousTrack();return "{}";}`;
const VOLUMEN = `function run(a){const s=Application("Spotify");if(s.running())s.soundVolume=Number(a[0]);return "{}";}`;
const abrir = () => new Promise(r => execFile("/usr/bin/open", ["-gj", "-a", "Spotify"], () => r()));  // escondida, sin quitarte la pantalla
export const spotifyMac = {
  estado: () => jxa(ESTADO),
  poner: async uri => { await abrir(); return jxa(PONER, uri); },
  control: async c => { await abrir(); return jxa(CONTROL, c); },
  pausa: () => jxa(PAUSA),
  volumen: v => jxa(VOLUMEN, String(v))
};

export function crearMusica(dir, player = spotifyMac, pedir = fetch) {
  const F = `${dir}/musica.json`, FK = `${dir}/spotify.json`;  // spotify.json guarda el permiso de Spotify: nunca se manda al navegador
  const leer = (f, d) => { try { return { ...d, ...JSON.parse(fs.readFileSync(f, "utf8")) }; } catch { return { ...d }; } };
  const { vol, publico } = leer(F, { vol: 35, publico: false }), cfg = { vol, publico: publico === true };
  let clave = leer(FK, { id: "", refresh: "" });
  const cola = []; let ahora = null, n = 0, aviso = "", ocupado = false, token = null, ultimo = {}, ultimoT = 0, sonabaAntes = false, pendientes = 0;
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
  // Devuelve hasta 5 canciones y 3 playlists. Con un enlace de Spotify, solo eso.
  async function buscar(q, soloCanciones) {
    const uri = uriDeEnlace(q);
    if (uri) {
      const [, tipo, id] = uri.split(":"); if (soloCanciones && tipo !== "track") return [];
      const r = await pedir("https://open.spotify.com/oembed?url=" + encodeURIComponent(`https://open.spotify.com/${tipo}/${id}`), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return [];
      const j = await r.json(); return [{ uri, tipo, name: String(j.title || "Spotify"), artist: "", img: portada(j.thumbnail_url) }];
    }
    const r = await pedir(`https://api.spotify.com/v1/search?type=${soloCanciones ? "track" : "track,playlist"}&limit=5&q=` + encodeURIComponent(q), { headers: { authorization: "Bearer " + await getToken() }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) token = null;
    if (!r.ok) throw new Error(r.status === 429 ? "Spotify pide esperar un momento" : `Spotify respondió ${r.status}`);
    const j = await r.json();
    return [...(j.tracks?.items || []).filter(x => x?.uri && (!soloCanciones || x.duration_ms <= MAX_MS)).map(t => ({ uri: t.uri, tipo: "track", name: t.name, artist: (t.artists || []).map(a => a.name).join(", "), img: portada(t.album?.images?.at(-1)?.url) })),
      ...(j.playlists?.items || []).filter(x => x?.uri).slice(0, 3).map(p => ({ uri: p.uri, tipo: "playlist", name: p.name, artist: p.owner?.display_name || "", img: portada(p.images?.at(-1)?.url) }))];
  }
  const error = e => e.name === "TimeoutError" || e.message === "fetch failed" ? "Sin conexión con Spotify" : e.message;
  // Pedido del público (solo si tú lo permites): una canción en espera por persona.
  async function agregar(user, q) {
    if (cola.length + pendientes >= MAX_COLA || cola.some(c => c.user === user)) return;
    pendientes++;
    try {
      const [t] = await buscar(q, true);
      if (t && cfg.publico && !cola.some(c => c.uri === t.uri || c.user === user) && ahora?.uri !== t.uri) cola.push({ n: ++n, user, ...t });
    } catch (e) { aviso = error(e); }
    finally { pendientes--; }
  }
  function comentario(user, texto) { if (!cfg.publico) return; const q = leerPedido(texto); if (q) return agregar(user, q); }

  const falla = r => { if (r?.error) aviso = r.error === "permiso" ? "macOS no deja controlar Spotify: Ajustes > Privacidad y seguridad > Automatización" : "Spotify no respondió"; else aviso = ""; return !!r?.error; };
  const leerEstado = async () => { const st = await player.estado(); ultimoT = Date.now(); if (!st.error) ultimo = st; return st; };
  const turno = async fn => { while (ocupado) await new Promise(r => setTimeout(r, 50)); ocupado = true; try { return await fn(); } finally { ocupado = false; ultimoT = 0; } };
  async function poner(c, st) {
    if (!ahora) sonabaAntes = st?.state === "playing";
    if (falla(await player.poner(c.uri))) return false;
    await player.volumen(cfg.vol);
    ahora = c.tipo === "track" ? { ...c, t: Date.now(), id: "", pos: 0, dur: 0 } : null;  // playlist o álbum: la lleva Spotify
    return true;
  }
  async function siguiente(st) {
    if (!cola.length) { ahora = null; if (!sonabaAntes) await player.pausa(); return; }
    if (await poner(cola[0], st)) cola.shift();
  }
  async function paso() {
    if (ocupado || (!ahora && !cola.length)) return;
    ocupado = true;
    try {
      const st = await leerEstado(); if (falla(st)) return;
      if (!ahora) {
        // Lo que ya suena termina antes de pasar a la lista.
        if (st.state !== "playing" || st.dur - st.pos < 2000) await siguiente(st);
        return;
      }
      if (Date.now() - ahora.t < 5000) return;             // Spotify tarda en cambiar de canción
      if (!ahora.id) ahora.id = st.id || "-";              // puede no ser el mismo id que se pidió (versión por país)
      if (st.open && st.id !== ahora.id && ahora.dur - ahora.pos > 5000) { ahora = null; return; }  // la cambiaste tú en Spotify: no se toca
      const acabo = !st.open || st.id !== ahora.id || (st.state === "playing" && st.dur - st.pos < 1500) || (st.state !== "playing" && st.pos < 1000);
      ahora.pos = st.pos; ahora.dur = st.dur;
      if (acabo) await siguiente(st);
    } finally { ocupado = false; }
  }
  const ver = () => ({ vol: cfg.vol, publico: cfg.publico, clave: !!(clave.id && clave.refresh), tieneId: !!clave.id, aviso,
    suena: ultimo.open && ultimo.name ? { name: ultimo.name, artist: ultimo.artist || "", play: ultimo.state === "playing", img: portada(ultimo.img), user: ahora?.user || "" } : null,
    cola: cola.map(c => ({ n: c.n, name: c.name, artist: c.artist, img: c.img || "", user: c.user || "" })) });

  async function api(b) {
    if (typeof b.id === "string") {
      const id = b.id.trim(); if (!/^[a-z0-9]{32}$/i.test(id)) return { ...ver(), error: "Ese Client ID no es válido (son 32 letras y números)" };
      if (id !== clave.id) { clave = { id, refresh: "" }; token = null; guardarClave(); }
    }
    if (typeof b.buscar === "string" && b.buscar.trim()) {
      try { return { ...ver(), resultados: await buscar(b.buscar.trim().slice(0, 200)) }; } catch (e) { return { ...ver(), error: error(e) }; }
    }
    if (Number.isFinite(b.vol)) { cfg.vol = Math.min(100, Math.max(0, Math.round(b.vol))); guardar(); await player.volumen(cfg.vol); }
    if (typeof b.publico === "boolean") {
      cfg.publico = b.publico; guardar();
      if (!b.publico) for (let i = cola.length; i--;) if (cola[i].user) cola.splice(i, 1);  // se van los pedidos del público, no los tuyos
    }
    if (b.quitar) { const i = cola.findIndex(c => c.n === b.quitar); if (i >= 0) cola.splice(i, 1); }
    const p = b.tocar || b.encolar;
    if (p && URI.test(p.uri || "")) {
      const c = { n: ++n, user: "", uri: p.uri, tipo: p.uri.split(":")[1], name: String(p.name || "").slice(0, 200), artist: String(p.artist || "").slice(0, 200), img: portada(p.img) };
      if (b.encolar) { if (c.tipo === "track" && cola.length < MAX_COLA) cola.push(c); }
      else await turno(async () => poner(c, await player.estado()));
    }
    if (["play", "next", "prev"].includes(b.control)) await turno(async () => {
      if (b.control === "next" && cola.length) return siguiente(await player.estado());
      if (b.control !== "play") ahora = null;
      falla(await player.control(b.control));
    });
    if (Date.now() - ultimoT > 2500 && !ocupado) await leerEstado();
    return ver();
  }
  return { comentario, paso, api, ver, entrar, volver };
}

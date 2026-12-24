# Panel Stream

<img src="assets/icon-1024.png" width="120" alt="Ícono de Panel Stream">

**Todo tu directo en una sola pantalla.** Panel Stream es un centro de mando para streamers en macOS: controla **TikTok LIVE Studio** y **OBS** (Twitch o Kick), lee los comentarios en voz alta, vigila la salud de la transmisión y protege tu privacidad con un toque.

Corre en tu propia Mac (`127.0.0.1`), sin nube ni registro. Tu clave de transmisión nunca pasa por el panel. Solo la función opcional de música pide datos de Spotify, y se guardan en tu Mac.

## Qué hace

- **Destinos claros.** Marcas TikTok, Twitch o Kick y un solo botón dice exactamente qué va a iniciar ("Iniciar en TikTok + Kick").
- **Seguro contra accidentes.** Iniciar y terminar piden dos toques.
- **Vista previa en vivo** de TikTok (vertical) y OBS (horizontal): fotos cada segundo, o video fluido a 30 fps.
- **Barra de mando fija:** EN VIVO con tiempo, espectadores por plataforma, medidor del micrófono y botones grandes de MIC, CAM y Privacidad. Atajos: `M` micrófono, `C` cámara, `P` privacidad. El ícono de la pestaña se pone rojo cuando estás en vivo.
- **Salud del stream:** tiempo en vivo, kbps, caídas de cuadros, FPS y CPU con colores.
- **Controles rápidos:** cámara, juego, fondo, overlay, micrófono y audio del juego con volumen.
- **Comentarios:** "Todos" junta TikTok y Twitch en una lista de texto (gasta casi nada). Cada mensaje lleva inicial con color, nombre y etiqueta de plataforma. Twitch y Kick muestran su chat oficial; TikTok, su chat real (pestaña oculta dibujada a 1000 px y ampliada con zoom para que se lea grande), donde puedes tocar, deslizar y escribir.
- **🔊 Voz / 🔔 Sonido:** botones en Comentarios para leer en voz alta los comentarios de TikTok y para el aviso de sonido. Se guardan en `~/.stream/voz.json` (los usa el lector de voz).
- **🎵 Música pedida por el chat (apagada por defecto):** en Audio. Con ella encendida, `!musica nombre de la canción` (también `!cancion`, `!pon`, `!sr`, o un enlace de Spotify) en TikTok o Twitch la busca en Spotify y la pone en la app de Spotify de la Mac. Una canción en espera por persona, con volumen, saltar y quitar. Para buscar por nombre hace falta una app gratuita de developer.spotify.com (solo su Client ID, en la misma sección, con el Redirect URI `http://127.0.0.1:4466/callback`; requiere Spotify Premium). Entras con tu cuenta en la página de Spotify: no se usa ni se guarda ninguna clave secreta. Ojo: Spotify es para uso personal y TikTok puede silenciar o limitar un LIVE con música con derechos de autor.
- **Así te ve tu público:** el reproductor real de Twitch o Kick dentro del panel, con el mismo retraso que la gente. Carga solo cuando lo pides. TikTok también se ve dentro del panel: fotos del reproductor real de la ventana de chat de TikTok (puerto CDP 9333; si está cerrada, el panel la abre). Es la página real de tu LIVE (video + chat) en una pestaña oculta del tamaño del recuadro, transmitida en vivo al panel: puedes tocar, deslizar y escribir comentarios. Sin barra lateral ni recomendados; si sales de tu LIVE, regresa sola en 10 s. Las pestañas del panel llevan `?panel=1` y se cierran solas a los 20 s sin uso.
- **Privacidad en todas partes:** un toque oculta la cámara en OBS, cambia TikTok LIVE Studio a una escena sin cámara (por ejemplo "Vacía") y silencia tu micrófono a nivel de macOS, así deja de oírse en TikTok y en OBS. Otro toque lo regresa todo como estaba. Se configura en ⚙ Ajustes → Privacidad.
- **Pausa:** cambia a tu escena de "Ya vuelvo" y regresa.
- **Monitor vertical u horizontal:** el diseño se acomoda solo (Auto) o eliges Vertical / Horizontal arriba a la derecha.
- **Configurable:** el asistente de ⚙ Ajustes lee tus escenas, fuentes y perfiles de OBS. Nada está fijo en el código.
- **Tus claves no se exponen:** el servidor bloquea las peticiones que leen o cambian la clave de transmisión.

## Requisitos

- macOS con [OBS Studio](https://obsproject.com) 28 o más nuevo (trae obs-websocket).
- [Node.js](https://nodejs.org) 22 o más nuevo.
- Xcode Command Line Tools (`xcode-select --install`) para compilar dos ayudantes pequeños en Swift.
- Opcional: TikTok LIVE Studio.

## Instalación

```bash
git clone https://github.com/Niicko12/panel-stream.git
cd panel-stream
npm run build    # compila bin/ax y bin/wid
npm start        # abre http://127.0.0.1:4466
```

1. En OBS: **Herramientas → Ajustes del servidor WebSocket → Activar servidor WebSocket**. El panel lee la contraseña solo, desde la configuración de OBS.
2. Abre `http://127.0.0.1:4466` y entra a **⚙ Ajustes**. Elige el perfil y la escena de Twitch y Kick, tu cámara, juego, micrófono y demás.
3. Pon tus canales (TikTok, Twitch, Kick) en **⚙ Ajustes → Tus canales**.
4. Para los comentarios de TikTok, abre tu LIVE en Chrome con depuración remota (el panel lo lee en el puerto 9333 por defecto, cambiable en `panel-config.json` → `tiktokCdpPort`):
   ```bash
   open -na "Google Chrome" --args --user-data-dir="$HOME/Library/Application Support/ChatTikTok" --remote-debugging-port=9333 --app=https://www.tiktok.com/@TU_USUARIO/live
   ```
5. Para controlar TikTok LIVE Studio, macOS pedirá permiso de **Accesibilidad** para Terminal (o la app desde donde corras `npm start`). Para la vista previa de TikTok pedirá **Grabación de pantalla**.

## Cómo organizar OBS

OBS solo transmite a **un destino a la vez**. La forma más simple:

- Un **perfil** por plataforma (por ejemplo "Twitch" y "Kick"), cada uno con su clave en **Ajustes → Emisión**.
- Una **escena** por plataforma, si quieres diseños distintos.

El panel cambia de perfil y escena por ti. El botón de cada destino dice "Falta tu clave" si ese perfil no tiene clave.

Para Twitch y Kick **al mismo tiempo** necesitas un complemento de multistream como [obs-multi-rtmp](https://github.com/sorayuki/obs-multi-rtmp). En una laptop eso puede dar lag.

## Fondo virtual en OBS (opcional)

Para quitar el fondo detrás de ti solo en la cámara, usa [obs-backgroundremoval](https://github.com/royshil/obs-backgroundremoval). En OBS 30 o más nuevo, el complemento debe quedar en `~/Library/Application Support/obs-studio/plugins/`. Luego pon una imagen detrás de la cámara y elígela en ⚙ Ajustes como "Fondo detrás de ti".

## Cómo funciona

| Parte | Archivo |
| --- | --- |
| Servidor local (HTTP + puente a obs-websocket) | `server.mjs` |
| Página del panel | `public/panel.html` |
| Pulsar botones de TikTok LIVE Studio por accesibilidad | `helpers/ax.swift` |
| Ubicar la ventana de TikTok LIVE Studio para la vista previa | `helpers/wid.swift` |
| Cambiar la escena de TikTok LIVE Studio | `helpers/ttscene.swift` |
| Silenciar un micrófono para todas las apps | `helpers/mic.swift` |
| Tus ajustes (se crea solo, no se sube a git) | `panel-config.json` |

El servidor solo escucha en `127.0.0.1` y rechaza peticiones con otro `Host`, así que otras páginas web no pueden controlarlo.

## Limitaciones

- Solo macOS.
- TikTok LIVE Studio no tiene API pública. El panel pulsa su botón "Iniciar LIVE" por accesibilidad, y puede romperse si TikTok cambia su app.
- El recorte de la vista previa de TikTok asume el diseño vertical por defecto de LIVE Studio.

## Licencia

MIT

## Abrir con doble clic

```bash
npm run app        # crea "Panel Stream.app" en tu Escritorio
```

Doble clic en la app: arranca el servidor si hace falta y abre el panel en una pestaña de tu navegador. Puedes dejar la app en el Dock.

## Apagar programas

El botón **⏻ APAGAR** de la barra deja elegir cerrar OBS, TikTok LIVE Studio o los dos. Se cierran normal (como ⌘Q). Si uno está en vivo, no se deja cerrar.

#!/bin/zsh
# Abre Panel Stream con un doble clic: arranca el servidor si hace falta y abre el panel en su propia ventana.
# Uso: launch.sh [carpeta-del-proyecto]
ROOT="${1:-${0:A:h:h}}"
PORT="${PANEL_PORT:-4466}"
URL="http://127.0.0.1:$PORT/"
NODE="$(command -v node || ls /opt/homebrew/bin/node /usr/local/bin/node 2>/dev/null | head -1)"
[ -z "$NODE" ] && { osascript -e 'display alert "Panel Stream" message "Falta Node.js. Instálalo desde nodejs.org y vuelve a abrir."'; exit 1; }

# 1) Servidor del panel
if ! curl -s --max-time 1 -o /dev/null "$URL"; then
  [ -x "$ROOT/bin/ax" ] || (cd "$ROOT" && npm run -s build >/dev/null 2>&1)
  (cd "$ROOT" && nohup "$NODE" server.mjs > "$ROOT/panel.log" 2>&1 &)
  for i in {1..40}; do curl -s --max-time 1 -o /dev/null "$URL" && break; sleep 0.25; done
fi

# 2) Ventana de comentarios de TikTok (solo si pusiste tu usuario en Ajustes)
TT="$(/usr/bin/python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("channels",{}).get("tiktok",""))' "$ROOT/panel-config.json" 2>/dev/null)"
CDP="$(/usr/bin/python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("tiktokCdpPort",9333))' "$ROOT/panel-config.json" 2>/dev/null)"
if [ -n "$TT" ] && ! curl -s --max-time 1 "localhost:${CDP:-9333}/json" | grep -q '"type": "page"'; then
  open -na "Google Chrome" --args --user-data-dir="$HOME/Library/Application Support/PanelStream-TikTokChat" \
    --mute-audio --remote-debugging-port="${CDP:-9333}" --no-first-run --app="https://www.tiktok.com/@$TT/live"
fi

# 3) El panel, en una ventana limpia (perfil propio para recordar permisos de cámara)
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --user-data-dir="$HOME/Library/Application Support/PanelStream" --no-first-run --app="$URL"
else
  open "$URL"
fi

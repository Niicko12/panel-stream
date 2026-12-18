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

# 2) La ventana de comentarios de TikTok ya no se abre aquí: el panel la abre sola al empezar tu LIVE
#    (o con el botón "📱 TikTok"). Así no estorba al arrancar.

# 3) El panel, en una pestaña normal del navegador predeterminado
open "$URL"

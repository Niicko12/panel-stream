#!/bin/zsh
# Crea "Panel Stream.app" (doble clic para abrir el panel).
# Uso: scripts/make-app.sh [carpeta-destino] [script-de-arranque]
set -e
ROOT="${0:A:h:h}"
DEST="${1:-$HOME/Desktop}"
LAUNCH="${2:-$ROOT/scripts/launch.sh}"
APP="$DEST/Panel Stream.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Panel Stream</string>
  <key>CFBundleDisplayName</key><string>Panel Stream</string>
  <key>CFBundleIdentifier</key><string>io.github.panel-stream.launcher</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>PanelStream</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST
# Un ejecutable de shell normal: arranca a prioridad normal (un applet de AppleScript la baja).
cat > "$APP/Contents/MacOS/PanelStream" <<SH
#!/bin/zsh
/usr/bin/nohup /bin/zsh "$LAUNCH" > "\$HOME/.panel-stream-launch.log" 2>&1 &
SH
chmod +x "$APP/Contents/MacOS/PanelStream"
if [ -f "$ROOT/assets/icon-1024.png" ]; then
  T="$(mktemp -d)/icon.iconset"; mkdir -p "$T"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$ROOT/assets/icon-1024.png" --out "$T/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) "$ROOT/assets/icon-1024.png" --out "$T/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$T" -o "$APP/Contents/Resources/icon.icns"
fi
touch "$APP"
echo "Listo: $APP"

// ttscene current | list | set <nombre>
// Lee o cambia la escena ("secuencia") activa de TikTok LIVE Studio por accesibilidad.
import Cocoa

guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.tiktok.livestudio.desktop").first else {
  print("{\"ok\":false,\"error\":\"app cerrada\"}"); exit(1)
}
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
usleep(500000)

func a(_ e: AXUIElement, _ k: String) -> AnyObject? { var v: AnyObject?; AXUIElementCopyAttributeValue(e, k as CFString, &v); return v }
func cls(_ e: AXUIElement) -> String { (a(e, "AXDOMClassList") as? [String])?.joined(separator: ".") ?? "" }
func txt(_ e: AXUIElement) -> String { [a(e, "AXTitle") as? String, a(e, "AXDescription") as? String, a(e, "AXValue") as? String].compactMap { $0 }.filter { !$0.isEmpty }.joined() }
func kids(_ e: AXUIElement) -> [AXUIElement] { (a(e, "AXChildren") as? [AXUIElement]) ?? [] }
func all(_ e: AXUIElement, _ d: Int, _ out: inout [AXUIElement]) { if d > 50 { return }; out.append(e); for k in kids(e) { all(k, d + 1, &out) } }
func snapshot() -> [AXUIElement] { var l: [AXUIElement] = []; all(root, 0, &l); return l }
func texts(_ e: AXUIElement) -> String { var l: [AXUIElement] = []; all(e, 0, &l); return l.filter { (a($0, "AXRole") as? String) == "AXStaticText" }.map(txt).joined(separator: " ") }
func esc(_ s: String) -> String { s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") }

// ¿Está dentro de una fila de la lista desplegada? (si la lista está abierta, sus textos
// quedan antes de los "..." y se confundían con el selector: tocar "cerrar" elegía una escena).
func inItem(_ e: AXUIElement) -> Bool {
  var cur: AXUIElement? = e
  for _ in 0..<12 {
    guard let c = cur else { return false }
    if cls(c).contains("scene-item") { return true }
    guard let p = a(c, "AXParent") else { return false }
    cur = (p as! AXUIElement)
  }
  return false
}
// El texto de la escena actual está justo antes del botón "sceneMoreActionButton" (los "...").
func trigger() -> (AXUIElement, String)? {
  let l = snapshot()
  guard let more = l.firstIndex(where: { cls($0).contains("sceneMoreActionButton") }) else { return nil }
  var i = more - 1
  while i >= 0 {
    if (a(l[i], "AXRole") as? String) == "AXStaticText", !txt(l[i]).isEmpty, !inItem(l[i]) { return (l[i], txt(l[i])) }
    i -= 1
  }
  return nil
}
// En Electron el texto no reacciona al clic: se presiona su contenedor.
func press(_ e: AXUIElement) -> Bool {
  if (a(e, "AXRole") as? String) == "AXStaticText", let p = a(e, "AXParent") {
    return AXUIElementPerformAction(p as! AXUIElement, "AXPress" as CFString) == .success
  }
  return AXUIElementPerformAction(e, "AXPress" as CFString) == .success
}
// Filas de la lista abierta ("scene-item-content", sin sus partes internas).
func items() -> [(AXUIElement, String)] {
  snapshot().filter { let c = cls($0); return c.hasPrefix("scene-item-content") && !c.contains("-start") && !c.contains("icon") }.map { ($0, texts($0)) }
}
// Cierra la lista tocando otra vez el selector (Electron ignora Escape enviado de fondo).
func closeMenu() {
  for _ in 0..<2 {
    if items().isEmpty { return }
    if let t = trigger() { _ = press(t.0) }
    for _ in 0..<8 { usleep(120000); if items().isEmpty { return } }
  }
}

let cmd = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "current"
// "current" solo lee: nunca toca la app (el panel lo consulta cada pocos segundos).
if cmd != "current", items().count > 0 { closeMenu() }  // por si quedó abierta
guard let (trig, cur) = trigger() else { print("{\"ok\":false,\"error\":\"no encontré el selector de escenas\"}"); exit(1) }
if cmd == "current" { print("{\"ok\":true,\"current\":\"\(esc(cur))\"}"); exit(0) }

// Abre la lista; si no aparece, reintenta una vez.
var list: [(AXUIElement, String)] = []
for _ in 0..<2 {
  _ = press(trig)
  for _ in 0..<10 { usleep(150000); list = items(); if !list.isEmpty { break } }
  if !list.isEmpty { break }
}
if cmd == "list" {
  closeMenu()
  print("{\"ok\":true,\"current\":\"\(esc(cur))\",\"scenes\":[\(list.map { "\"\(esc($0.1))\"" }.joined(separator: ","))]}")
  exit(0)
}
if cmd == "set", CommandLine.arguments.count > 2 {
  let want = CommandLine.arguments[2]
  // Compara sin importar mayúsculas, acentos ni la forma Unicode (Vacía vs Vaci´a).
  let norm = { (s: String) in s.precomposedStringWithCanonicalMapping.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
  let w = norm(want)
  guard let it = list.first(where: { norm($0.1) == w }) ?? list.first(where: { norm($0.1).contains(w) }) else {
    closeMenu(); print("{\"ok\":false,\"error\":\"no existe la escena\"}"); exit(1)
  }
  _ = press(it.0)
  usleep(400000)
  if items().count > 0 { closeMenu() }
  // El árbol de accesibilidad de este proceso tarda en refrescarse: quien llama verifica con "current".
  print("{\"ok\":true,\"pressed\":\"\(esc(it.1))\"}")
  exit(0)
}
closeMenu()
print("{\"ok\":false,\"error\":\"uso: ttscene current|list|set <nombre>\"}")

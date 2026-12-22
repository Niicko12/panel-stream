import Cocoa
let apps = NSRunningApplication.runningApplications(withBundleIdentifier: CommandLine.arguments[1])
guard let app = apps.first else { print("no app"); exit(1) }
let el = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetAttributeValue(el, "AXManualAccessibility" as CFString, kCFBooleanTrue)
usleep(800000)
let want = CommandLine.arguments[2].lowercased()
let press = CommandLine.arguments.count > 3 && CommandLine.arguments[3] == "press"
func attr(_ e: AXUIElement, _ a: String) -> AnyObject? { var v: AnyObject?; AXUIElementCopyAttributeValue(e, a as CFString, &v); return v }
var found = false
// Modo exacto ("exact" solo lista, "press-exact" pulsa): botones cuyo texto es justo el pedido.
// Así "Go LIVE" no se confunde con el título "Lets Go LIVE!".
let mode = CommandLine.arguments.count > 3 ? CommandLine.arguments[3] : ""
if mode == "exact" || mode == "press-exact" {
  var hits: [(AXUIElement, CGFloat)] = []
  func scan(_ e: AXUIElement, _ d: Int) {
    if d > 40 { return }
    if attr(e, "AXRole") as? String == "AXButton" {
      let texts = ["AXTitle", "AXDescription", "AXValue"].compactMap { attr(e, $0) as? String }.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
      if texts.contains(want) {
        var p = CGPoint.zero
        if let v = attr(e, "AXPosition") { AXValueGetValue(v as! AXValue, .cgPoint, &p) }
        hits.append((e, p.y)); print("AXButton =>", want, "y=\(Int(p.y))")
      }
    }
    if let kids = attr(e, "AXChildren") as? [AXUIElement] { for k in kids { scan(k, d+1) } }
  }
  scan(el, 0)
  // Si hay varios (avisos, eventos), el principal está en la barra de controles, abajo.
  if mode == "press-exact", let b = hits.max(by: { $0.1 < $1.1 }) { print("press:", AXUIElementPerformAction(b.0, "AXPress" as CFString).rawValue) }
  exit(hits.isEmpty ? 1 : 0)
}
func walk(_ e: AXUIElement, _ d: Int) {
  if found || d > 40 { return }
  let role = attr(e, "AXRole") as? String ?? ""
  let t = [attr(e,"AXTitle") as? String, attr(e,"AXDescription") as? String, attr(e,"AXValue") as? String].compactMap{$0}.joined(separator:" | ")
  if t.lowercased().contains(want) {
    print(role, "=>", t)
    if press && (role == "AXButton" || role == "AXStaticText" || role == "AXGroup") {
      var target = e
      if role != "AXButton", let p = attr(e, "AXParent") { target = p as! AXUIElement }
      print("press:", AXUIElementPerformAction(target, "AXPress" as CFString).rawValue); found = true
    }
  }
  if let kids = attr(e, "AXChildren") as? [AXUIElement] { for k in kids { walk(k, d+1) } }
}
walk(el, 0)

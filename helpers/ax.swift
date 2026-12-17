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

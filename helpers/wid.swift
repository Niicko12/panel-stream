import Cocoa
// imprime: id x y w h de la ventana principal (más grande) de un dueño
let owner = CommandLine.arguments[1]
let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String:Any]]
var best: (Int, CGRect)? = nil
for w in l where (w["kCGWindowOwnerName"] as? String) == owner && (w["kCGWindowLayer"] as? Int) == 0 {
  let b = w["kCGWindowBounds"] as! [String:CGFloat]
  let r = CGRect(x: b["X"]!, y: b["Y"]!, width: b["Width"]!, height: b["Height"]!)
  if best == nil || r.width*r.height > best!.1.width*best!.1.height { best = (w["kCGWindowNumber"] as! Int, r) }
}
if let b = best { print(b.0, Int(b.1.minX), Int(b.1.minY), Int(b.1.width), Int(b.1.height)) }

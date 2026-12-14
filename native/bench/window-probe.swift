// Launch an app through LaunchServices and print, as JSON, how many
// milliseconds pass until its first large window is on screen.
// Usage: window-probe <timeout-s> <open args...>
// Window owner name must be "LearnHarness"; run with no other LearnHarness open.
import CoreGraphics
import Foundation

let args = CommandLine.arguments
guard args.count > 2, let timeout = Double(args[1]) else {
  FileHandle.standardError.write("usage: window-probe <timeout-s> <open args...>\n".data(using: .utf8)!)
  exit(2)
}
func appWindowOnScreen() -> Bool {
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return false }
  for w in list {
    guard (w[kCGWindowOwnerName as String] as? String) == "LearnHarness",
          (w[kCGWindowLayer as String] as? Int) == 0,
          let b = w[kCGWindowBounds as String] as? [String: Double], (b["Height"] ?? 0) > 300,
          (w[kCGWindowAlpha as String] as? Double ?? 1) > 0.9 else { continue }
    return true
  }
  return false
}
let open = Process()
open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
open.arguments = Array(args.dropFirst(2))
let t0 = DispatchTime.now()
try open.run()
var ms: Double? = nil
while Double(DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1e9 < timeout {
  if appWindowOnScreen() {
    ms = Double(DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1e6
    break
  }
  usleep(5_000)
}
print("{\"window_ms\": \(ms.map { String(Int($0.rounded())) } ?? "null")}")

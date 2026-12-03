import AppKit
import CoreGraphics
import Foundation

// Captures only the isolated test application's window, never the whole desktop.
let pid = pid_t(CommandLine.arguments[1])!
let destination = CommandLine.arguments[2]
let viewportWidth = Double(CommandLine.arguments[3])!
let app = NSRunningApplication(processIdentifier: pid)!
app.activate(options: [.activateAllWindows])
let deadline = Date().addingTimeInterval(3)
while !app.isActive && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
guard app.isActive else { fatalError("Cannot activate isolated alignment window") }
let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as! [[String: Any]]
let window = windows.first { ($0[kCGWindowOwnerPID as String] as? Int) == Int(pid) && ($0[kCGWindowLayer as String] as? Int) == 0 }!
let timeout = Date().addingTimeInterval(8)
var delta: Double?
repeat {
    let capture = Process()
    capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    capture.arguments = ["-x", "-o", "-l", "\(window[kCGWindowNumber as String]!)", destination]
    try capture.run()
    capture.waitUntilExit()
    guard capture.terminationStatus == 0 else { fputs("Own-window capture unavailable; alignment not verified\n", stderr); exit(1) }
    let bitmap = NSBitmapImageRep(data: try Data(contentsOf: URL(fileURLWithPath: destination)))!
    let scale = Double(bitmap.pixelsWide) / viewportWidth
    var redY = 0.0, markerY = 0.0, reds = 0.0, markers = 0.0
    for y in 0..<min(bitmap.pixelsHigh, Int(64 * scale)) {
      for x in 0..<min(bitmap.pixelsWide, Int(200 * scale)) {
        let color = bitmap.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!
        if Double(x) < 44 * scale && color.redComponent > 0.85 && color.greenComponent > 0.1 && color.greenComponent < 0.6 && color.blueComponent < 0.6 { redY += Double(y); reds += 1 }
        if Double(x) > 170 * scale && color.redComponent > 0.75 && color.greenComponent < 0.5 && color.blueComponent > 0.75 { markerY += Double(y); markers += 1 }
      }
    }
    if Date() >= timeout { print("Alignment probe counts: red=\(reds), reference=\(markers), scale=\(scale)") }
    if reds > 0 && markers > 0 { delta = (redY / reds - markerY / markers) / scale; break }
    RunLoop.current.run(until: Date().addingTimeInterval(0.1))
} while Date() < timeout
// Wait for an observable painted marker rather than trusting a not-yet-presented startup frame.
guard let measured = delta else { fputs("Native controls or painted toolbar marker not found\n",stderr);exit(1) }
print("Native titlebar vertical delta: \(measured) logical pixels")
guard abs(measured) <= 1.25 else { fputs("Native controls are not aligned with the toolbar\n",stderr);exit(1) }

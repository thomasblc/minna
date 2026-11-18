// Travel time and the user's position on the Mac, from Apple Maps (MapKit) and Location Services.
// No key: Apple's own servers, the same ones the Maps app uses (live traffic for cars).
//   route --to "Via Nassa 5, Lugano" [--from "46.00,8.95" | --from-address "Lugano"] [--mode driving|walking|transit]
//   route ... --snapshot /path/map.png  (also draws the route on an Apple Maps image, dark)
//   route --here                       (prints the current position)
// Prints one JSON line. Location permission is asked for the app that starts it (Jarvis).
import AppKit
import CoreLocation
import Foundation
import MapKit

let args = CommandLine.arguments
func arg(_ k: String) -> String? {
  guard let i = args.firstIndex(of: k), i + 1 < args.count else { return nil }
  return args[i + 1]
}
// Started through LaunchServices (`open`), the app has no stdout to answer on: --out names a file.
let outFile = arg("--out")
func line(_ d: [String: Any]) {
  let j = try! JSONSerialization.data(withJSONObject: d)
  let text = String(data: j, encoding: .utf8)! + "\n"
  if let f = outFile {
    if let h = FileHandle(forWritingAtPath: f) { h.seekToEndOfFile(); h.write(text.data(using: .utf8)!); h.closeFile() }
    else { FileManager.default.createFile(atPath: f, contents: text.data(using: .utf8)) }
  } else { print(text, terminator: ""); fflush(stdout) }
}
func out(_ d: [String: Any]) -> Never { line(d); exit(0) }

/** One fix from Location Services, or nil after `timeout` seconds. */
final class Here: NSObject, CLLocationManagerDelegate {
  let m = CLLocationManager()
  var done: ((CLLocation?) -> Void)?
  func get(timeout: TimeInterval, _ cb: @escaping (CLLocation?) -> Void) {
    done = cb
    m.delegate = self
    m.desiredAccuracy = kCLLocationAccuracyHundredMeters
    m.requestWhenInUseAuthorization()
    m.startUpdatingLocation()
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { self.finish(nil) }
  }
  func finish(_ l: CLLocation?) {
    guard let cb = done else { return }
    done = nil
    m.stopUpdatingLocation()
    cb(l)
  }
  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    if let l = locations.last, l.horizontalAccuracy >= 0, l.horizontalAccuracy < 2000 { finish(l) }
  }
  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    if (error as? CLError)?.code == .denied { finish(nil) }
  }
  // The user answered the macOS prompt: a refusal ends at once, an Allow starts the fix.
  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let st = manager.authorizationStatus
    if st == .denied || st == .restricted { finish(nil) } else if st != .notDetermined { manager.startUpdatingLocation() }
  }
}

/** The best match for a place, near `near` when given (so "Paradiso" is the one next door). */
func search(_ q: String, near: CLLocationCoordinate2D? = nil) async -> MKMapItem? {
  let r = MKLocalSearch.Request()
  r.naturalLanguageQuery = q
  if let c = near { r.region = MKCoordinateRegion(center: c, latitudinalMeters: 60_000, longitudinalMeters: 60_000) }
  return try? await MKLocalSearch(request: r).start().mapItems.first
}

func item(_ c: CLLocationCoordinate2D) -> MKMapItem {
  MKMapItem(placemark: MKPlacemark(coordinate: c))
}

/** An Apple Maps image of the trip, dark, the route in QVAC acqua, start and end marked. */
func snapshot(_ path_: [CLLocationCoordinate2D], from a: CLLocationCoordinate2D, to b: CLLocationCoordinate2D, path: String) async -> Bool {
  let o = MKMapSnapshotter.Options()
  let pa = MKMapPoint(a), pb = MKMapPoint(b)
  var rect = MKMapRect(x: min(pa.x, pb.x), y: min(pa.y, pb.y), width: abs(pa.x - pb.x), height: abs(pa.y - pb.y))
  for c in path_ { let p = MKMapPoint(c); rect = rect.union(MKMapRect(x: p.x, y: p.y, width: 0, height: 0)) }
  let size = NSSize(width: 640, height: 300)
  // Pad, then widen the shorter side so the trip fills the frame's 64:30 shape.
  rect = rect.insetBy(dx: -max(rect.width * 0.18, 600), dy: -max(rect.height * 0.25, 600))
  let want = size.width / size.height
  if rect.width / rect.height < want { rect = rect.insetBy(dx: -(rect.height * want - rect.width) / 2, dy: 0) }
  else { rect = rect.insetBy(dx: 0, dy: -(rect.width / want - rect.height) / 2) }
  o.mapRect = rect
  o.size = size
  o.appearance = NSAppearance(named: .darkAqua)
  guard let shot = try? await MKMapSnapshotter(options: o).start() else { return false }
  let scale: CGFloat = 2
  guard let bmp = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
                                   bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                   colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return false }
  bmp.size = size
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bmp)
  shot.image.draw(in: NSRect(origin: .zero, size: size))
  let acqua = NSColor(srgbRed: 0.086, green: 0.890, blue: 0.757, alpha: 1)
  let pt = { (c: CLLocationCoordinate2D) -> NSPoint in shot.point(for: c) }
  if !path_.isEmpty {
    let line = NSBezierPath()
    for (i, c) in path_.enumerated() {
      let p = pt(c)
      if i == 0 { line.move(to: p) } else { line.line(to: p) }
    }
    line.lineWidth = 5; line.lineJoinStyle = .round; line.lineCapStyle = .round
    acqua.setStroke(); line.stroke()
  }
  for (c, fill) in [(a, NSColor(white: 0.12, alpha: 1)), (b, acqua)] {
    let p = pt(c)
    let dot = NSBezierPath(ovalIn: NSRect(x: p.x - 8, y: p.y - 8, width: 16, height: 16))
    fill.setFill(); dot.fill()
    NSColor.white.setStroke(); dot.lineWidth = 3; dot.stroke()
  }
  NSGraphicsContext.restoreGraphicsState()
  guard let png = bmp.representation(using: .png, properties: [:]) else { return false }
  return (try? png.write(to: URL(fileURLWithPath: path))) != nil
}

/** Where Apple Maps has no directions (all of Cyprus, for one), OpenStreetMap's public routers:
 *  the OSRM demo for cars, FOSSGIS for walking. No key; they ask for a real User-Agent. No traffic. */
func osm(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D, walking: Bool) async -> (Double, Double, [CLLocationCoordinate2D])? {
  let base = walking ? "https://routing.openstreetmap.de/routed-foot/route/v1/driving" : "https://router.project-osrm.org/route/v1/driving"
  guard let u = URL(string: "\(base)/\(a.longitude),\(a.latitude);\(b.longitude),\(b.latitude)?overview=full&geometries=geojson") else { return nil }
  var req = URLRequest(url: u)
  req.setValue("qvac-jarvis-prototype/0.1 (local assistant)", forHTTPHeaderField: "User-Agent")
  req.timeoutInterval = 8
  guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
        let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let r = (j["routes"] as? [[String: Any]])?.first,
        let dur = r["duration"] as? Double, let dist = r["distance"] as? Double,
        let g = r["geometry"] as? [String: Any], let cs = g["coordinates"] as? [[Double]] else { return nil }
  return (dur, dist, cs.compactMap { $0.count >= 2 ? CLLocationCoordinate2D(latitude: $0[1], longitude: $0[0]) : nil })
}

let here = Here()
func position(timeout: TimeInterval) async -> CLLocation? {
  await withCheckedContinuation { k in
    DispatchQueue.main.async { here.get(timeout: timeout) { k.resume(returning: $0) } }
  }
}

Task {
  if args.contains("--status") {
    // No prompt: is Location Services on for the Mac, and what did the user decide for this app?
    let names: [CLAuthorizationStatus: String] = [.notDetermined: "not asked yet", .restricted: "restricted", .denied: "denied", .authorizedAlways: "allowed"]
    out(["servicesOn": CLLocationManager.locationServicesEnabled(), "status": names[here.m.authorizationStatus] ?? "\(here.m.authorizationStatus.rawValue)"])
  }
  if args.contains("--here") {
    let st = here.m.authorizationStatus
    if st == .denied || st == .restricted { out(["error": "location not allowed for Jarvis (System Settings, Privacy and Security, Location Services)"]) }
    // First time, macOS shows its prompt: wait for the person to answer it (an Allow clicked after
    // this process quit is not recorded), then 10 s for the fix.
    guard let l = await position(timeout: st == .notDetermined ? 60 : 10) else { out(["error": "location unavailable (Location Services off, or Jarvis not allowed)"]) }
    out(["lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "accuracy": l.horizontalAccuracy])
  }
  guard let to = arg("--to") else { out(["error": "missing --to"]) }
  // The start: a position (from Jarvis), else an address (the home city). Then the destination,
  // searched around the start.
  var source: MKMapItem? = nil
  var from = "given"
  if let f = arg("--from") {
    let p = f.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
    if p.count == 2 { source = item(CLLocationCoordinate2D(latitude: p[0], longitude: p[1])) }
  }
  if source == nil, let a = arg("--from-address"), let s = await search(a) { source = s; from = a }
  guard let src = source else { out(["error": "no starting point"]) }
  guard let dest = await search(to, near: src.placemark.coordinate) else { out(["error": "place not found: \(to)"]) }

  let req = MKDirections.Request()
  req.source = src
  req.destination = dest
  req.departureDate = Date()
  let mode = arg("--mode") ?? "driving"
  req.transportType = mode == "walking" ? .walking : mode == "transit" ? .transit : .automobile
  let place = [dest.name, dest.placemark.locality].compactMap { $0 }.joined(separator: ", ")
  let city = dest.placemark.locality ?? dest.name ?? ""
  let a = src.placemark.coordinate
  let b = dest.placemark.coordinate
  let ends: [String: Any] = ["fromLat": a.latitude, "fromLon": a.longitude, "toLat": b.latitude, "toLon": b.longitude]
  do {
    let shotPath = arg("--snapshot")
    // Apple Maps first; where it has no directions, OpenStreetMap (cars and walking only).
    var apple: MKRoute? = nil
    var transitEta: MKDirections.ETAResponse? = nil
    if mode == "transit" { transitEta = try? await MKDirections(request: req).calculateETA() }
    else { apple = try? await MKDirections(request: req).calculate().routes.first }
    if apple == nil && transitEta == nil && mode != "transit", let (sec, m, coords) = await osm(a, b, walking: mode == "walking") {
      line((["seconds": sec, "meters": m, "to": place, "city": city, "from": from, "mode": mode, "source": "OpenStreetMap"] as [String: Any]).merging(ends) { x, _ in x })
      if let p = shotPath { out(["map": await snapshot(coords, from: a, to: b, path: p) ? p : ""]) }
      exit(0)
    }
    if mode == "transit" {
      guard let eta = transitEta else { throw NSError(domain: "route", code: 1, userInfo: [NSLocalizedDescriptionKey: "Directions are not available"]) }
      // The time first (it is what gets said), the picture after, on its own line.
      line((["seconds": eta.expectedTravelTime, "meters": eta.distance, "to": place, "city": city, "from": from, "mode": mode, "source": "Apple Maps"] as [String: Any]).merging(ends) { x, _ in x })
      if let p = shotPath { out(["map": await snapshot([], from: a, to: b, path: p) ? p : ""]) }
      exit(0)
    }
    guard let best = apple else { throw NSError(domain: "route", code: 1, userInfo: [NSLocalizedDescriptionKey: "Directions Not Available"]) }
    line((["seconds": best.expectedTravelTime, "meters": best.distance, "via": best.name, "to": place, "city": city, "from": from, "mode": mode, "source": "Apple Maps"] as [String: Any]).merging(ends) { x, _ in x })
    let pts = best.polyline.points()
    let coords = (0..<best.polyline.pointCount).map { pts[$0].coordinate }
    if let p = shotPath { out(["map": await snapshot(coords, from: a, to: b, path: p) ? p : ""]) }
    exit(0)
  } catch {
    out(["error": "no route: \(error.localizedDescription)"])
  }
}
RunLoop.main.run()

import ExpoModulesCore
import MapKit
import UIKit
import os

public class JarvisNativeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JarvisNative")

    // Launch arguments, so the Mac can start a scripted probe: devicectl ... launch <id> --probe
    Function("launchArgs") { () -> [String] in ProcessInfo.processInfo.arguments }

    // One line to stdout and to Documents/jarvis.log, which the Mac copies with devicectl (so a
    // test never has to hold a console session, whose end kills the app).
    Function("log") { (line: String) in
      let stamped = "\(ISO8601DateFormatter().string(from: Date())) \(line)\n"
      FileHandle.standardOutput.write(stamped.data(using: .utf8)!)
      let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("jarvis.log")
      if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(stamped.data(using: .utf8)!); try? h.close() }
      else { try? stamped.data(using: .utf8)!.write(to: url) }
    }

    // phys_footprint is the number jetsam uses to kill the app; os_proc_available_memory is
    // how much more iOS will let it take before that happens.
    Function("memory") { () -> [String: Double] in
      var info = task_vm_info_data_t()
      var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
      let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
          task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
      }
      let footprint = kr == KERN_SUCCESS ? Double(info.phys_footprint) : -1
      return [
        "footprintMB": footprint / 1_048_576,
        "availableMB": Double(os_proc_available_memory()) / 1_048_576,
        "totalMB": Double(ProcessInfo.processInfo.physicalMemory) / 1_048_576
      ]
    }

    // Small persisted state (feature switches, crash markers). UserDefaults writes survive a
    // jetsam kill once synchronize() returns, which is the whole point of a crash marker.
    Function("getState") { (key: String) -> String? in UserDefaults.standard.string(forKey: "jarvis." + key) }
    Function("setState") { (key: String, value: String?) in
      if let v = value { UserDefaults.standard.set(v, forKey: "jarvis." + key) } else { UserDefaults.standard.removeObject(forKey: "jarvis." + key) }
      UserDefaults.standard.synchronize()
    }

    // SDXS images on the Neural Engine (JarvisImage.mm). Heavy: run off the JS thread.
    AsyncFunction("imageLoad") { (gguf: String, unet: String, decoder: String) -> String? in
      return JarvisImage.loadModel(gguf, unet: unet, decoder: decoder)
    }.runOnQueue(.global(qos: .userInitiated))
    AsyncFunction("imageUnload") { () in JarvisImage.unload() }.runOnQueue(.global(qos: .userInitiated))
    AsyncFunction("imageGenerate") { (prompt: String, seed: Int64, outPath: String) -> [String: Any] in
      return JarvisImage.generate(prompt, seed: seed, outPath: outPath) as? [String: Any] ?? ["error": "no result"]
    }.runOnQueue(.global(qos: .userInitiated))

    // Calendar and contacts (JarvisPim.swift): same functions and shapes as the Android adapter.
    AsyncFunction("calAccess") { (ask: Bool) async -> String in await JarvisPim.access(ask: ask) }
    AsyncFunction("calendars") { () -> [[String: Any]] in JarvisPim.calendars() }
    AsyncFunction("testCalendar") { () throws -> String in try JarvisPim.testCalendar() }
    AsyncFunction("calEvents") { (from: Double, to: Double, only: String?) -> [[String: Any]] in JarvisPim.events(from: from, to: to, only: only) }
    AsyncFunction("calEvent") { (id: String) -> [String: Any]? in JarvisPim.event(id) }
    AsyncFunction("calCreate") { (a: [String: Any]) throws -> String in
      try JarvisPim.create(calendarId: a["calendarId"] as? String ?? "", title: a["title"] as? String ?? "", start: a["start"] as? Double ?? 0, end: a["end"] as? Double ?? 0,
                           place: a["place"] as? String, notes: a["notes"] as? String)
    }
    AsyncFunction("calUpdate") { (a: [String: Any]) throws -> String in
      try JarvisPim.update(eventId: a["eventId"] as? String ?? "", instanceStart: a["instanceStart"] as? Double ?? 0, recurring: a["recurring"] as? Bool ?? false,
                           title: a["title"] as? String, start: a["start"] as? Double, end: a["end"] as? Double, place: a["place"] as? String)
    }
    AsyncFunction("calCancel") { (a: [String: Any]) throws in
      try JarvisPim.cancel(eventId: a["eventId"] as? String ?? "", instanceStart: a["instanceStart"] as? Double ?? 0, recurring: a["recurring"] as? Bool ?? false)
    }
    AsyncFunction("contactRead") { (id: String) -> [String: Any]? in JarvisPim.contact(id) }
    AsyncFunction("contactSave") { (a: [String: Any]) throws -> String in
      try JarvisPim.save(contactId: a["contactId"] as? String, name: a["name"] as? String, phone: a["phone"] as? String, email: a["email"] as? String,
                         address: a["address"] as? String, birthday: a["birthday"] as? String, nickname: a["nickname"] as? String,
                         company: a["company"] as? String, replace: a["replace"] as? Bool ?? false, local: a["local"] as? Bool ?? false,
                         old: a["old"] as? [String: Any] ?? [:])
    }
    AsyncFunction("contactDelete") { (id: String) throws in try JarvisPim.delete(id) }

    // A route with Apple Maps (live traffic, no key): find the places, compute the route, draw it on
    // a map picture saved as PNG. From the named place when given, else from the coordinates, else
    // from where the phone is.
    AsyncFunction("route") { (to: String, mode: String, fromQuery: String?, fromLat: Double?, fromLon: Double?, mapPath: String?, promise: Promise) in
      Task {
        let near: MKCoordinateRegion? = (fromLat != nil && fromLon != nil)
          ? MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: fromLat!, longitude: fromLon!), latitudinalMeters: 80_000, longitudinalMeters: 80_000)
          : nil
        // "The nearest pharmacy": Apple Maps returns places in its own order, not by distance, so
        // the one closest to the start wins (it once picked a pharmacy 85 km away).
        // fromLat/fromLon: where the phone is (when known). A named start is found near it first,
        // then the destination is found near the start.
        var origin: CLLocation? = (fromLat != nil && fromLon != nil) ? CLLocation(latitude: fromLat!, longitude: fromLon!) : nil
        func search(_ q: String, radius: Double?) async -> [MKMapItem] {
          let r = MKLocalSearch.Request()
          r.naturalLanguageQuery = q
          if let o = origin, let m = radius {
            r.region = MKCoordinateRegion(center: o.coordinate, latitudinalMeters: m * 2, longitudinalMeters: m * 2)
            if #available(iOS 18.0, *) { r.regionPriority = .required }
          } else if let n = near { r.region = n }
          return (try? await MKLocalSearch(request: r).start().mapItems) ?? []
        }
        // Candidates from near the start (required region, widening) and from anywhere; the one whose
        // name shares the most words with the request wins, then the closest. "Nearest pharmacy"
        // goes to the nearest pharmacy; "Lugano station" to Lugano even from Cyprus.
        func words(_ t: String) -> Set<String> {
          Set(t.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
            .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { $0.count >= 3 })
        }
        func find(_ q: String) async -> MKMapItem? {
          var items: [MKMapItem] = []
          if origin != nil { for m in [3_000.0, 15_000.0, 80_000.0] { let near = await search(q, radius: m); if !near.isEmpty { items += near; break } } }
          items += await search(q, radius: nil)
          guard !items.isEmpty else { return nil }
          let want = words(q)
          // A word naming the place's town or region ("Lugano", "Turin") says which place is meant
          // more than a word of its name ("station", "pharmacy"): it counts double.
          func score(_ it: MKMapItem) -> Int {
            let pm = it.placemark
            let named = want.intersection(words([it.name, pm.thoroughfare].compactMap { $0 }.joined(separator: " "))).count
            let town = want.intersection(words([pm.locality, pm.subAdministrativeArea, pm.administrativeArea, pm.country].compactMap { $0 }.joined(separator: " "))).count
            return named + 2 * town
          }
          func dist(_ it: MKMapItem) -> Double {
            guard let o = origin else { return 0 }
            return o.distance(from: CLLocation(latitude: it.placemark.coordinate.latitude, longitude: it.placemark.coordinate.longitude))
          }
          return items.max { a, b in score(a) != score(b) ? score(a) < score(b) : dist(a) > dist(b) }
        }
        var source: MKMapItem
        if let q = fromQuery, !q.isEmpty {
          guard let s = await find(q) else { promise.resolve(["error": "No place called \"\(q)\" was found."]); return }
          source = s
          origin = CLLocation(latitude: s.placemark.coordinate.latitude, longitude: s.placemark.coordinate.longitude)
        } else if let la = fromLat, let lo = fromLon {
          source = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: la, longitude: lo)))
        } else {
          source = MKMapItem.forCurrentLocation()
        }
        guard let dest = await find(to) else { promise.resolve(["error": "No place called \"\(to)\" was found."]); return }
        let req = MKDirections.Request()
        req.source = source
        req.destination = dest
        req.transportType = mode == "walking" ? .walking : mode == "transit" ? .transit : .automobile
        let pm = dest.placemark
        var out: [String: Any] = [
          "name": dest.name ?? to,
          "address": [pm.thoroughfare, pm.locality, pm.country].compactMap { $0 }.joined(separator: ", "),
          "city": pm.locality ?? "",
          "lat": pm.coordinate.latitude,
          "lon": pm.coordinate.longitude,
          "from": (fromQuery ?? "").isEmpty ? "" : (source.name ?? fromQuery ?? "")
        ]
        // Transit has no drawable route in MapKit: travel time only.
        if req.transportType == .transit {
          if let eta = try? await MKDirections(request: req).calculateETA() {
            out["minutes"] = Int((eta.expectedTravelTime / 60).rounded()); out["km"] = (eta.distance / 100).rounded() / 10
          } else { out["error"] = "No public transport route found." }
          promise.resolve(out); return
        }
        var line: MKPolyline
        if let route = try? await MKDirections(request: req).calculate().routes.first {
          out["minutes"] = Int((route.expectedTravelTime / 60).rounded())
          out["km"] = (route.distance / 100).rounded() / 10
          line = route.polyline
        } else {
          // Where Apple Maps has no directions (all of Cyprus, for one): OpenStreetMap, as on the Mac.
          guard let a = origin?.coordinate,
                let (sec, m, coords) = await JarvisNativeModule.osm(a, pm.coordinate, walking: req.transportType == .walking), coords.count > 1 else {
            out["error"] = "No route found."; promise.resolve(out); return
          }
          out["minutes"] = Int((sec / 60).rounded()); out["km"] = (m / 100).rounded() / 10; out["source"] = "OpenStreetMap"
          line = MKPolyline(coordinates: coords, count: coords.count)
        }
        if let path = mapPath, let png = await JarvisNativeModule.snapshot(line) {
          if (try? png.write(to: URL(fileURLWithPath: path))) != nil { out["map"] = path }
        }
        promise.resolve(out)
      }
    }
  }

  /// The route drawn on a dark map, 2:1, as PNG.
  static func snapshot(_ line: MKPolyline) async -> Data? {
    let o = MKMapSnapshotter.Options()
    var rect = line.boundingMapRect
    rect = rect.insetBy(dx: -rect.size.width * 0.15, dy: -rect.size.height * 0.25)
    o.mapRect = rect
    o.size = CGSize(width: 640, height: 320)
    o.scale = 2
    o.traitCollection = UITraitCollection(userInterfaceStyle: .dark)
    guard let shot = try? await MKMapSnapshotter(options: o).start() else { return nil }
    let img = UIGraphicsImageRenderer(size: o.size).image { ctx in
      shot.image.draw(at: .zero)
      let pts = (0..<line.pointCount).map { shot.point(for: line.points()[$0].coordinate) }
      guard let first = pts.first, let last = pts.last else { return }
      let path = UIBezierPath(); path.move(to: first); pts.dropFirst().forEach { path.addLine(to: $0) }
      path.lineWidth = 5; path.lineJoinStyle = .round; path.lineCapStyle = .round
      UIColor(red: 0.086, green: 0.890, blue: 0.757, alpha: 1).setStroke(); path.stroke()
      for (p, c) in [(first, UIColor.white), (last, UIColor(red: 0.086, green: 0.890, blue: 0.757, alpha: 1))] {
        let dot = UIBezierPath(ovalIn: CGRect(x: p.x - 7, y: p.y - 7, width: 14, height: 14)); c.setFill(); dot.fill()
        UIColor.black.setStroke(); dot.lineWidth = 2; dot.stroke()
      }
    }
    return img.pngData()
  }

  /// OpenStreetMap's public routers (OSRM demo for cars, FOSSGIS for walking). No key, no traffic.
  static func osm(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D, walking: Bool) async -> (Double, Double, [CLLocationCoordinate2D])? {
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
}

import CryptoKit
import ExpoModulesCore
import MapKit
import UIKit
import os
import Security

public class JarvisNativeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JarvisNative")

    // Launch arguments, so the Mac can start a scripted probe: devicectl ... launch <id> --probe
    Function("launchArgs") { () -> [String] in ProcessInfo.processInfo.arguments }

    // Documents holds the SDK's home (.qvac: models, the kv-cache of conversations), the P2P identity
    // and generated images. None of it may reach an iCloud or device backup: the folder itself is
    // excluded, which covers everything in it. Logs from before the move to Caches go at first launch.
    OnCreate {
      if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
        JarvisLog.noBackup(docs)
        // Read back, so a test sees the flag on the phone. A child reports only its own flag: false on
        // kv-cache still means not backed up, since its parent folder is excluded.
        let flag = { (u: URL) -> String in
          guard FileManager.default.fileExists(atPath: u.path) else { return "absent" }
          return (try? u.resourceValues(forKeys: [.isExcludedFromBackupKey]))?.isExcludedFromBackup.map { String($0) } ?? "unknown"
        }
        JarvisLog.write("BACKUP excluded: Documents \(flag(docs)), .qvac/kv-cache \(flag(docs.appendingPathComponent(".qvac/kv-cache")))")
        JarvisKeys.dropStale(docs)
        JarvisVault.dropStale()
        // --friends-rotate (a test launch from a paired Mac): a new friends identity at this start.
        if ProcessInfo.processInfo.arguments.contains("--friends-rotate") { JarvisKeys.rotate(docs) }
      }
      JarvisLog.dropOld()
    }

    // One line to stdout and to Library/Caches/jarvis.log, which the Mac copies with devicectl (so a
    // test never has to hold a console session, whose end kills the app). Caches is never backed up.
    // What goes in a line is decided in JS: no conversation content unless the debug switch is on.
    Function("log") { (line: String) in JarvisLog.write(line) }

    // Clears the log files (the debug switch turning off, or running out).
    Function("clearLog") { () in JarvisLog.clear() }

    // SHA-256 of a file, lowercase hex, nil on any error. models.js checks BotPsy with it before each
    // load and refuses a file that does not match. Streamed in 4 MB chunks: a 2 GB model never sits
    // in memory, which a 4 GB iPhone could not afford.
    AsyncFunction("fileSha256") { (path: String) -> String? in JarvisHash.sha256(path) }.runOnQueue(.global(qos: .userInitiated))

    // The friends identity (JSON of the P2P key pair) in the Keychain, readable after the first unlock
    // because friends' questions arrive in the background.
    // Load: the JSON; null only when none was ever kept; REJECTS when one is kept but cannot be read
    // (a read error must never lead to a new identity, which would end every pairing).
    // Save: null when saved, else a short reason, never throws. Without replace it refuses to
    // overwrite a kept identity; replace is only Settings > Reset key, after a warning.
    AsyncFunction("p2pIdentityLoad") { () throws -> String? in try JarvisKeys.load() }
    AsyncFunction("p2pIdentitySave") { (json: String, replace: Bool) -> String? in JarvisKeys.save(json, replace: replace) }

    // ---- The wallet vault (JarvisVault.swift): the seed opens only with Face ID, Touch ID or the
    // passcode, once per use. Same answers as Android: { ok } / { secret } / { error: 'cancelled' | reason }.
    Function("vaultStatus") { () -> [String: Any] in ["exists": JarvisVault.exists(), "auth": JarvisVault.canAuthenticate()] }
    AsyncFunction("vaultStore") { (secret: String, title: String, subtitle: String, promise: Promise) in
      JarvisVault.store(secret, title: title, subtitle: subtitle) { err in promise.resolve(err == nil ? ["ok": true] : ["error": err!]) }
    }
    AsyncFunction("vaultOpen") { (title: String, subtitle: String, promise: Promise) in
      JarvisVault.open(title: title, subtitle: subtitle) { secret, err in promise.resolve(secret != nil ? ["secret": secret!] : ["error": err ?? JarvisVault.cancelled]) }
    }
    Function("vaultDrop") { () -> Bool in JarvisVault.drop(); return true }
    // The recovery phrase on screen: hidden from the app switcher and from a recording (iOS cannot block a screenshot).
    Function("secureScreen") { (on: Bool) -> Bool in JarvisSecureScreen.set(on); return true }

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
        // Candidates from near a point (required region, widening) and from anywhere; the best match
        // with the request wins, then the closest. "Nearest pharmacy" goes to the nearest pharmacy;
        // "Lugano station" to Lugano even from Cyprus.
        // Words are compared in a canonical form: "macdonald" is McDonald's, "marinas" is marina, and
        // one letter apart still matches in a long word.
        func canon(_ w: String) -> String {
          var w = w
          if w.hasPrefix("mac") && w.count > 5 { w = "mc" + w.dropFirst(3) }
          if w.count > 5 && w.hasSuffix("s") { w.removeLast() }
          return w
        }
        let STOP: Set<String> = ["the", "nearest", "closest", "nearby", "near", "next", "close", "around", "best", "good", "cheap", "open", "some", "any", "one", "from", "with", "and"]
        func words(_ t: String) -> [String] {
          t.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
            .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { $0.count >= 3 }.map(canon)
        }
        func alike(_ a: String, _ b: String) -> Bool {
          if a == b { return true }
          guard a.count >= 6, b.count >= 6, abs(a.count - b.count) <= 1 else { return false }
          let x = Array(a), y = Array(b)
          var d = Array(0...y.count)
          for i in 1...x.count {
            var prev = d[0]; d[0] = i
            for j in 1...y.count { let t = d[j]; d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (x[i - 1] == y[j - 1] ? 0 : 1)); prev = t }
          }
          return d[y.count] <= 1
        }
        func hits(_ want: [String], _ text: String) -> Set<String> {
          let have = words(text)
          return Set(want.filter { w in have.contains { alike(w, $0) } })
        }
        // How a candidate answers the request, compared in this order:
        // 1. the towns asked ("Lugano station" is in Lugano, "Limassol Old Port" in Limassol): a word of
        //    the request is a town when some candidate lies there, and a candidate has it in its town,
        //    region, country or name;
        // 2. the other words: in its name (double), else in its street; a long word beats two short ones;
        // 3. within 3, 15, 80 km or further from the point (the search radii);
        // 4. unless the request says nearest: the fewest words of its name not asked, its own town aside
        //    ("Limassol Marina", not "Marina Al Merstani" for "the marina");
        // 5. unless the request says nearest: the shortest name (the station "Lugano", not "Lugano Paradiso");
        // 6. the closest.
        // At step 2 the kind Apple gives a place answers a word as its name does, never on top of it
        // (Limassol Marina has no kind, and a bonus once sent "the marina" to one 16 km away). A place
        // whose kind sits in its name unasked loses 6: "Limassol Marina Pharmacy" is not the marina.
        // Words whose Apple Maps kind has another name.
        let KINDS: [String: Set<String>] = ["supermarket": ["FoodMarket"], "grocery": ["FoodMarket"], "station": ["PublicTransport"],
                                            "metro": ["PublicTransport"], "subway": ["PublicTransport"], "doctor": ["Hospital"]]
        func townText(_ it: MKMapItem) -> String {
          let pm = it.placemark
          return [pm.locality, pm.subAdministrativeArea, pm.administrativeArea, pm.country].compactMap { $0 }.joined(separator: " ")
        }
        func judge(_ it: MKMapItem, _ want: [String], towns: Set<String>) -> (town: Int, score: Int, extra: Int, size: Int, covered: Set<String>) {
          let len = { (s: Set<String>) in s.reduce(0) { $0 + $1.count } }
          // The town in its name counts again: the station called "Lugano" before the one in Melide.
          let town = hits(Array(towns), townText(it) + " " + (it.name ?? ""))
          let townInName = hits(Array(towns), it.name ?? "")
          let rest = want.filter { !towns.contains($0) }
          var name = hits(rest, it.name ?? "")
          var kind = 0
          if let c = it.pointOfInterestCategory?.rawValue.replacingOccurrences(of: "MKPOICategory", with: "") {
            let k = c.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression)
            // Its kind answers a word as its name would: "the nearest pharmacy" is the Pharmacie
            // Centrale next door, not a place called "Pharmacy" 3,000 km away (seen in Paris, 2026-11-18).
            let kw = words(k)
            let asKind = Set(rest.filter { w in kw.contains { alike(w, $0) } || (KINDS[w]?.contains(c) ?? false) })
            if hits(want, k).isEmpty, asKind.isEmpty, !hits(kw, it.name ?? "").isEmpty { kind = -6 }
            name.formUnion(asKind)
          }
          let street = hits(rest, it.placemark.thoroughfare ?? "").subtracting(name)
          let own = words(townText(it))
          let extra = words(it.name ?? "").filter { w in !want.contains { alike($0, w) } && !own.contains(w) }.count
          return (len(town) + len(townInName), 2 * len(name) + len(street) + kind, extra, words(it.name ?? "").count, name.union(street).union(town))
        }
        func search(_ q: String, around: CLLocation?, radius: Double?) async -> [MKMapItem] {
          let r = MKLocalSearch.Request()
          r.naturalLanguageQuery = q
          if let o = around, let m = radius {
            r.region = MKCoordinateRegion(center: o.coordinate, latitudinalMeters: m * 2, longitudinalMeters: m * 2)
            if #available(iOS 18.0, *) { r.regionPriority = .required }
          } else if let n = near { r.region = n }
          return (try? await MKLocalSearch(request: r).start().mapItems) ?? []
        }
        func best(_ q: String, around: CLLocation?) async -> (item: MKMapItem, covered: Set<String>, want: [String], towns: Set<String>)? {
          var items: [MKMapItem] = []
          async let anywhere = search(q, around: around, radius: nil)
          if around != nil { for m in [3_000.0, 15_000.0, 80_000.0] { let n = await search(q, around: around, radius: m); if !n.isEmpty { items += n; break } } }
          items += await anywhere
          guard !items.isEmpty else { return nil }
          let all = words(q)
          let nearest = all.contains { ["nearest", "closest", "nearby"].contains($0) }
          let want = all.filter { !STOP.contains($0) }
          let towns = Set(want.filter { w in items.contains { !hits([w], townText($0)).isEmpty } })
          func dist(_ it: MKMapItem) -> Double {
            guard let o = around else { return 0 }
            return o.distance(from: CLLocation(latitude: it.placemark.coordinate.latitude, longitude: it.placemark.coordinate.longitude))
          }
          func band(_ d: Double) -> Int { [3_000.0, 15_000, 80_000].firstIndex { d < $0 } ?? 3 }
          let ranked = items.map { (it: $0, j: judge($0, want, towns: towns), d: dist($0)) }.sorted { a, b in
            if a.j.town != b.j.town { return a.j.town > b.j.town }
            if a.j.score != b.j.score { return a.j.score > b.j.score }
            if band(a.d) != band(b.d) { return band(a.d) < band(b.d) }
            if !nearest, a.j.extra != b.j.extra { return a.j.extra < b.j.extra }
            if !nearest, a.j.size != b.j.size { return a.j.size < b.j.size }
            return a.d < b.d
          }
          guard let top = ranked.first else { return nil }
          // The ranking, in Library/Caches/route-debug.txt: what Apple Maps gave and why one won.
          // It names the places asked for, so only with the debug switch on.
          if JarvisLog.debug {
            let dbg = "\(Date()) \"\(q)\" towns \(towns.sorted()) nearest \(nearest)\n" + ranked.prefix(8).map { "  \($0.it.name ?? "?") | \($0.it.pointOfInterestCategory?.rawValue ?? "-") | town \($0.j.town) score \($0.j.score) extra \($0.j.extra) | \(Int($0.d)) m" }.joined(separator: "\n") + "\n"
            let f = JarvisLog.dir.appendingPathComponent("route-debug.txt")
            let size = (try? FileManager.default.attributesOfItem(atPath: f.path)[.size] as? Int) ?? 0
            if size < 200_000, let h = try? FileHandle(forWritingTo: f) { h.seekToEndOfFile(); h.write(dbg.data(using: .utf8)!); try? h.close() } else { try? dbg.write(to: f, atomically: true, encoding: .utf8); JarvisLog.noBackup(f) }
          }
          return (top.it, top.j.covered, want, towns)
        }
        // "McDonald's at the old port", "McDonald's old port": the words the winner does not cover name
        // a landmark. Find the landmark, then the place nearest to it, not nearest to the user.
        let LINK = try! NSRegularExpression(pattern: "\\s+(?:at|near|by|next to|close to|around|in front of|behind)\\s+(?:the\\s+)?", options: .caseInsensitive)
        func find(_ q: String) async -> MKMapItem? {
          let ns = q as NSString
          if let m = LINK.firstMatch(in: q, range: NSRange(location: 0, length: ns.length)) {
            let what = ns.substring(to: m.range.location), mark = ns.substring(from: m.range.location + m.range.length)
            if !what.isEmpty, !mark.isEmpty, let lm = await best(mark, around: origin),
               let hit = await best(what, around: CLLocation(latitude: lm.item.placemark.coordinate.latitude, longitude: lm.item.placemark.coordinate.longitude)), !hit.covered.isEmpty {
              return hit.item
            }
          }
          guard let top = await best(q, around: origin) else { return nil }
          let rest = top.want.filter { !top.covered.contains($0) }
          // Only the town matched ("Limassol Old Port": Apple Maps names the port in Greek): look for
          // the other words alone, around the place found in that town, and keep it if close (15 km).
          if !rest.isEmpty, top.covered.isSubset(of: top.towns) {
            let there = CLLocation(latitude: top.item.placemark.coordinate.latitude, longitude: top.item.placemark.coordinate.longitude)
            if let alone = await best(rest.joined(separator: " "), around: there), !alone.covered.isEmpty,
               there.distance(from: CLLocation(latitude: alone.item.placemark.coordinate.latitude, longitude: alone.item.placemark.coordinate.longitude)) < 15_000 {
              return alone.item
            }
            return top.item
          }
          if !top.covered.isEmpty, !rest.isEmpty, let lm = await best(rest.joined(separator: " "), around: origin), lm.covered == Set(rest) {
            let what = top.want.filter { top.covered.contains($0) }.joined(separator: " ")
            if let hit = await best(what, around: CLLocation(latitude: lm.item.placemark.coordinate.latitude, longitude: lm.item.placemark.coordinate.longitude)), !hit.covered.isEmpty {
              return hit.item
            }
          }
          return top.item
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

// The app's log. Library/Caches: never in an iCloud or device backup, and iOS may empty it under
// storage pressure, which is fine for a log. The Mac reads it with devicectl (appDataContainer,
// Library/Caches/jarvis.log). Capped at 1 MB: the previous MB is kept as jarvis.log.1, as on Android.
enum JarvisLog {
  static let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
  static let file = dir.appendingPathComponent("jarvis.log")
  static let older = dir.appendingPathComponent("jarvis.log.1")
  static let lock = NSLock()
  // The debug switch, set by src/logcontent.js (--debug-log=on): state "log.content.until", the
  // epoch ms until which content may be logged (24 h). Content stays out of the files otherwise.
  static var debug: Bool {
    (Double(UserDefaults.standard.string(forKey: "jarvis.log.content.until") ?? "") ?? 0) > Date().timeIntervalSince1970 * 1000
  }

  static func write(_ line: String) {
    let data = "\(ISO8601DateFormatter().string(from: Date())) \(line)\n".data(using: .utf8)!
    FileHandle.standardOutput.write(data)
    lock.lock(); defer { lock.unlock() }
    let fm = FileManager.default
    if ((try? fm.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0) > 1_000_000 {
      try? fm.removeItem(at: older); try? fm.moveItem(at: file, to: older)
    }
    if let h = try? FileHandle(forWritingTo: file) { h.seekToEndOfFile(); h.write(data); try? h.close() }
    else { try? data.write(to: file); noBackup(file) }
  }

  // Caches is already left out of backups; the flag makes it explicit for each file we create.
  static func noBackup(_ url: URL) {
    var u = url; var v = URLResourceValues(); v.isExcludedFromBackup = true
    try? u.setResourceValues(v)
  }

  static func clear() {
    lock.lock(); defer { lock.unlock() }
    for f in [file, older, dir.appendingPathComponent("route-debug.txt")] { try? FileManager.default.removeItem(at: f) }
  }

  // The files the app wrote in Documents before 2026-11-25 (backed up, with conversation content).
  static func dropOld() {
    guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
    for n in ["jarvis.log", "route-debug.txt"] { try? FileManager.default.removeItem(at: docs.appendingPathComponent(n)) }
  }
}

enum JarvisHash {
  static func sha256(_ path: String) -> String? {
    let p = path.hasPrefix("file://") ? (URL(string: path)?.path ?? path) : path
    guard let h = FileHandle(forReadingAtPath: p) else { return nil }
    defer { try? h.close() }
    var hash = SHA256()
    while true {
      // read returns nil (or empty data) at the end of the file and throws on a read error.
      let ok: Bool? = autoreleasepool {
        do {
          guard let chunk = try h.read(upToCount: 4 << 20), !chunk.isEmpty else { return false }
          hash.update(data: chunk); return true
        } catch { return nil }
      }
      guard let more = ok else { return nil }
      if !more { break }
    }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }
}

// One Keychain generic password: this device only (never in iCloud Keychain or a backup restored to
// another phone), no biometric, readable after the first unlock. SecItemUpdate replaces the stored
// value in one step, so a crash never leaves half an identity.
struct JarvisKeysError: LocalizedError {
  let errorDescription: String?
  init(_ m: String) { errorDescription = m }
}

enum JarvisKeys {
  static let base: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "jarvis.p2p-identity",
    kSecAttrAccount as String: "identity"
  ]
  static let alreadyKept = "An identity is already kept on this phone."

  // nil only when nothing was ever kept; throws on a read error (locked before the first unlock,
  // any Keychain error) or on bytes that are not the {publicKey, secretKey} JSON.
  // The {publicKey, secretKey} JSON with two hex strings: what load accepts and save stores.
  static func valid(_ d: Data) -> Bool {
    guard let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
          let pk = obj["publicKey"] as? String, let sk = obj["secretKey"] as? String else { return false }
    let hex = { (s: String) in !s.isEmpty && s.count % 2 == 0 && s.allSatisfy(\.isHexDigit) }
    return hex(pk) && hex(sk)
  }

  static func load() throws -> String? {
    var q = base
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: CFTypeRef?
    let s = SecItemCopyMatching(q as CFDictionary, &out)
    if s == errSecItemNotFound { return nil }
    // Locked before the first unlock: the key is fine, only not readable yet (no reason to reset it).
    if s == errSecInteractionNotAllowed { throw JarvisKeysError("The friends identity cannot be read until the phone is unlocked once.") }
    guard s == errSecSuccess else { throw JarvisKeysError("The friends identity could not be read (keychain error \(s)).") }
    guard let d = out as? Data, let json = String(data: d, encoding: .utf8), valid(d)
    else { throw JarvisKeysError("The friends identity kept on this phone is damaged.") }
    return json
  }

  // Keychain items outlive an uninstall, the friends list (Documents/p2p) does not. A key from an
  // earlier install would let whoever has this phone next speak as it to the old friends, so it goes
  // at the first launch of a new install: no UserDefaults marker (wiped with the app) and no friends
  // file. An update keeps both, so its key stays.
  static func dropStale(_ docs: URL) {
    let mark = "jarvis.keys.install"
    guard !UserDefaults.standard.bool(forKey: mark) else { return }
    let p2p = docs.appendingPathComponent("p2p")
    let fm = FileManager.default
    if !fm.fileExists(atPath: p2p.appendingPathComponent("friends.json").path), !fm.fileExists(atPath: p2p.appendingPathComponent("identity.json").path) {
      let s = SecItemDelete(base as CFDictionary)
      if s == errSecSuccess { JarvisLog.write("KEYS friends identity from an earlier install removed") }
    }
    UserDefaults.standard.set(true, forKey: mark)
  }

  // Rotation: the kept identity and any plaintext copy go before JS starts, so friendsBox finds none
  // and keeps the one the worker makes (never written to a file). The friends list goes too: every
  // friend paired the old key, so each pairing is made again from scratch (re-pairing over a stale
  // entry skips saving the new topic). Friends still trust the old key until they remove it on their
  // side (core/friends.mjs has no remove yet): a leaked old key stays usable against them until then.
  // Logs the first 8 hex of the old public key only, never the secret.
  static func rotate(_ docs: URL) {
    let fm = FileManager.default
    let p2p = docs.appendingPathComponent("p2p")
    let file = p2p.appendingPathComponent("identity.json")
    let friendsFile = p2p.appendingPathComponent("friends.json")
    let pkOf = { (d: Data) -> String? in
      ((try? JSONSerialization.jsonObject(with: d)) as? [String: Any])?["publicKey"] as? String
    }
    var old = "none"
    do {
      if let json = try load(), let pk = pkOf(Data(json.utf8)) { old = String(pk.prefix(8)) }
      else if let d = fm.contents(atPath: file.path), let pk = pkOf(d) { old = String(pk.prefix(8)) + " (plaintext file)" }
    } catch { old = "unreadable" }
    let s = SecItemDelete(base as CFDictionary)
    let gone = { (u: URL) -> String in
      guard fm.fileExists(atPath: u.path) else { return "absent" }
      try? fm.removeItem(at: u)
      return fm.fileExists(atPath: u.path) ? "NOT removed" : "removed"
    }
    let plain = gone(file), list = gone(friendsFile)
    for k in ["friends.count", "friends.names"] { UserDefaults.standard.removeObject(forKey: "jarvis." + k) }
    JarvisLog.write("KEYS rotate: old \(old), keychain \(s == errSecSuccess ? "removed" : s == errSecItemNotFound ? "empty" : "error \(s)"), plaintext file \(plain), friends list \(list)")
  }

  static func save(_ json: String, replace: Bool) -> String? {
    guard let d = json.data(using: .utf8), !d.isEmpty else { return "empty identity" }
    guard valid(d) else { return "not an identity" }
    let attrs: [String: Any] = [
      kSecValueData as String: d,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    ]
    var add = base
    for (k, v) in attrs { add[k] = v }
    if !replace {
      // SecItemAdd refuses a duplicate itself: two saves at once cannot both win.
      let s = SecItemAdd(add as CFDictionary, nil)
      if s == errSecDuplicateItem { return alreadyKept }
      return s == errSecSuccess ? nil : "keychain error \(s)"
    }
    var s = SecItemUpdate(base as CFDictionary, attrs as CFDictionary)
    if s == errSecItemNotFound {
      s = SecItemAdd(add as CFDictionary, nil)
      if s == errSecDuplicateItem { s = SecItemUpdate(base as CFDictionary, attrs as CFDictionary) }
    }
    return s == errSecSuccess ? nil : "keychain error \(s)"
  }
}

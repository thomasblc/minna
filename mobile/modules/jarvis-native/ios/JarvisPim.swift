import Contacts
import EventKit
import Foundation

// Calendar (EventKit) and contacts (Contacts) for Jarvis on iOS. Same functions and shapes as the
// Android adapter (JarvisPim.kt), so mobile/src/toolbox.js runs unchanged on both:
//   event: { id, eventId, title, start, end (ms), allDay, place, calendar, calendarId, recurring, notes, instanceStart }
// iOS ids are strings (calendarIdentifier, eventIdentifier, CNContact.identifier).
// A moved or cancelled occurrence of a repeating event changes that occurrence only (.thisEvent).
enum JarvisPim {
  static let store = EKEventStore()
  static let people = CNContactStore()

  static func ms(_ d: Date) -> Double { (d.timeIntervalSince1970 * 1000).rounded() }
  static func date(_ v: Double) -> Date { Date(timeIntervalSince1970: v / 1000) }

  // ---- access -----------------------------------------------------------------------------------

  /** "granted", "denied" or "ask"; with ask = true, iOS shows its prompt the first time. */
  static func access(ask: Bool) async -> String {
    let s = EKEventStore.authorizationStatus(for: .event)
    if s == .fullAccess { return "granted" }
    if s == .denied || s == .restricted || s == .writeOnly { return "denied" }
    if !ask { return "ask" }
    let ok = (try? await store.requestFullAccessToEvents()) ?? false
    if ok { store.reset() }
    return ok ? "granted" : "denied"
  }

  static func sourceType(_ t: EKSourceType) -> String {
    switch t {
    case .local: return "local"
    case .calDAV: return "calDAV"
    case .exchange: return "exchange"
    case .subscribed: return "subscribed"
    case .birthdays: return "birthdays"
    default: return "other"
    }
  }

  static func calendars() -> [[String: Any]] {
    let primary = store.defaultCalendarForNewEvents?.calendarIdentifier
    return store.calendars(for: .event).map { c in
      [
        "id": c.calendarIdentifier, "name": c.title, "account": c.source?.title ?? "",
        "accountType": sourceType(c.source?.sourceType ?? .local), "writable": c.allowsContentModifications,
        "primary": c.calendarIdentifier == primary
      ]
    }
  }

  /**
   * The "Jarvis Test" calendar, made once: on the phone only (local source) when iOS offers one,
   * else in the account of the default calendar (iCloud), where it is a separate calendar that
   * holds nothing but test events.
   */
  static func testCalendar() throws -> String {
    if let c = store.calendars(for: .event).first(where: { $0.title == "Jarvis Test" }) { return c.calendarIdentifier }
    let cal = EKCalendar(for: .event, eventStore: store)
    cal.title = "Jarvis Test"
    cal.cgColor = CGColor(red: 0x16 / 255, green: 0xE3 / 255, blue: 0xC1 / 255, alpha: 1)
    guard let source = store.sources.first(where: { $0.sourceType == .local }) ?? store.defaultCalendarForNewEvents?.source else {
      throw NSError(domain: "JarvisPim", code: 1, userInfo: [NSLocalizedDescriptionKey: "No calendar account on this iPhone."])
    }
    cal.source = source
    try store.saveCalendar(cal, commit: true)
    return cal.calendarIdentifier
  }

  // ---- events -----------------------------------------------------------------------------------

  static func eventMap(_ e: EKEvent) -> [String: Any] {
    let start = ms(e.startDate); let id = e.eventIdentifier ?? ""
    return [
      "id": "\(id):\(Int64(start))", "eventId": id, "title": e.title ?? "", "start": start, "end": ms(e.endDate),
      "allDay": e.isAllDay, "place": e.location ?? "", "calendar": e.calendar?.title ?? "", "calendarId": e.calendar?.calendarIdentifier ?? "",
      "recurring": e.hasRecurrenceRules || e.isDetached, "notes": e.notes ?? "",
      "instanceStart": ms(e.occurrenceDate ?? e.startDate)
    ]
  }

  /** Occurrences between two times (repeating events expanded by EventKit), optionally one calendar. */
  static func events(from: Double, to: Double, only: String?) -> [[String: Any]] {
    var cals: [EKCalendar]? = nil
    if let only = only, !only.isEmpty {
      guard let c = store.calendar(withIdentifier: only) else { return [] }
      cals = [c]
    }
    let p = store.predicateForEvents(withStart: date(from), end: date(to), calendars: cals)
    return store.events(matching: p).sorted { $0.startDate < $1.startDate }.map(eventMap)
  }

  /**
   * One event, read back after a write; nil when it is gone. "<eventId>@<start ms>" names one
   * occurrence of a repeating event (what calUpdate returns for those).
   */
  static func occurrence(_ ref: String) -> EKEvent? {
    let parts = ref.components(separatedBy: "@")
    guard let first = store.event(withIdentifier: parts[0]) else { return nil }
    guard parts.count == 2, let at = Double(parts[1]) else { return first }
    let p = store.predicateForEvents(withStart: date(at - 1000), end: date(at + 1000), calendars: [first.calendar])
    return store.events(matching: p).first { $0.eventIdentifier == first.eventIdentifier && abs(ms($0.startDate) - at) < 1000 }
  }

  static func event(_ ref: String) -> [String: Any]? {
    store.refreshSourcesIfNecessary()
    guard let e = occurrence(ref) else { return nil }
    // mine: nobody else organises it; guests: the people on it other than the user.
    let guests = (e.attendees ?? []).filter { !$0.isCurrentUser }.count
    let organizer = e.organizer
    return ["eventId": ref, "title": e.title ?? "", "start": ms(e.startDate), "end": ms(e.endDate), "place": e.location ?? "", "calendarId": e.calendar?.calendarIdentifier ?? "",
            "mine": organizer.map { $0.isCurrentUser } ?? true, "guests": guests, "organizer": organizer?.name ?? organizer?.url.absoluteString ?? NSNull()]
  }

  static func fail(_ text: String) -> NSError { NSError(domain: "JarvisPim", code: 2, userInfo: [NSLocalizedDescriptionKey: text]) }

  static func create(calendarId: String, title: String, start: Double, end: Double, place: String?, notes: String?) throws -> String {
    guard let cal = store.calendar(withIdentifier: calendarId), cal.allowsContentModifications else { throw fail("That calendar cannot be written.") }
    let e = EKEvent(eventStore: store)
    e.calendar = cal; e.title = title; e.startDate = date(start); e.endDate = date(end); e.timeZone = TimeZone.current
    if let p = place, !p.isEmpty { e.location = p }
    if let n = notes, !n.isEmpty { e.notes = n }
    try store.save(e, span: .thisEvent, commit: true)
    guard let id = e.eventIdentifier else { throw fail("The event could not be saved.") }
    return id
  }

  /** The occurrence to change: the one that starts at instanceStart (repeating), else the event. */
  static func target(_ eventId: String, instanceStart: Double, recurring: Bool) throws -> EKEvent {
    guard let first = store.event(withIdentifier: eventId) else { throw fail("That event is gone.") }
    guard first.calendar.allowsContentModifications else { throw fail("That calendar cannot be written.") }
    // A meeting with other people, or one someone else organises, is changed in the calendar app
    // (which tells the others), never silently from here.
    if first.hasAttendees || (first.organizer.map { !$0.isCurrentUser } ?? false) {
      throw fail("That event has other people in it or someone else organises it: change it in the Calendar app.")
    }
    if !recurring { return first }
    guard let one = occurrence("\(eventId)@\(Int64(instanceStart))") else { throw fail("That occurrence is gone.") }
    return one
  }

  static func update(eventId: String, instanceStart: Double, recurring: Bool, title: String?, start: Double?, end: Double?, place: String?) throws -> String {
    if (start == nil) != (end == nil) { throw fail("A move needs the new start and end.") }
    let e = try target(eventId, instanceStart: instanceStart, recurring: recurring)
    if let t = title { e.title = t }
    if let s = start, let en = end { e.startDate = date(s); e.endDate = date(en) }
    if let p = place { e.location = p }
    try store.save(e, span: .thisEvent, commit: true)
    let id = e.eventIdentifier ?? eventId
    return recurring ? "\(id)@\(Int64(ms(e.startDate)))" : id
  }

  static func cancel(eventId: String, instanceStart: Double, recurring: Bool) throws {
    guard store.event(withIdentifier: eventId) != nil else { return }
    let e = try target(eventId, instanceStart: instanceStart, recurring: recurring)
    try store.remove(e, span: .thisEvent, commit: true)
  }

  // ---- contacts ---------------------------------------------------------------------------------

  static let keys: [CNKeyDescriptor] = [
    CNContactGivenNameKey, CNContactFamilyNameKey, CNContactNicknameKey, CNContactOrganizationNameKey,
    CNContactPhoneNumbersKey, CNContactEmailAddressesKey, CNContactPostalAddressesKey, CNContactBirthdayKey
  ].map { $0 as CNKeyDescriptor } + [CNContactFormatter.descriptorForRequiredKeys(for: .fullName)]

  static func birthdayText(_ b: DateComponents?) -> String? {
    guard let b = b, let m = b.month, let d = b.day else { return nil }
    let md = String(format: "%02d-%02d", m, d)
    if let y = b.year, y != NSDateComponentUndefined { return "\(y)-\(md)" }
    return "--\(md)"
  }

  static func addressText(_ a: CNPostalAddress) -> String {
    [a.street, [a.postalCode, a.city].filter { !$0.isEmpty }.joined(separator: " "), a.country].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  /** A contact's fields as stored (the "before" of a change, and the read-back after it). */
  static func contact(_ id: String) -> [String: Any]? {
    guard let c = try? people.unifiedContact(withIdentifier: id, keysToFetch: keys) else { return nil }
    return [
      "id": c.identifier, "name": CNContactFormatter.string(from: c, style: .fullName) ?? "",
      "phones": c.phoneNumbers.map { $0.value.stringValue }, "emails": c.emailAddresses.map { $0.value as String },
      "addresses": c.postalAddresses.map { addressText($0.value) }, "birthday": birthdayText(c.birthday) as Any,
      "nickname": c.nickname, "company": c.organizationName
    ]
  }

  /** "--03-04" or "1990-03-04" -> date components. */
  static func birthday(_ s: String) -> DateComponents? {
    let p = s.replacingOccurrences(of: "--", with: "").split(separator: "-").compactMap { Int($0) }
    var d = DateComponents()
    if p.count == 3 { d.year = p[0]; d.month = p[1]; d.day = p[2] } else if p.count == 2 { d.month = p[0]; d.day = p[1] } else { return nil }
    return d
  }

  /** "Street, 1003 City, Country": street, postal code and city, country, as far as given. */
  static func postal(_ s: String) -> CNMutablePostalAddress {
    let a = CNMutablePostalAddress()
    let parts = s.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    if parts.count >= 1 { a.street = parts[0] }
    if parts.count >= 2 {
      let words = parts[1].split(separator: " ", maxSplits: 1).map(String.init)
      if words.count == 2, words[0].rangeOfCharacter(from: .decimalDigits) != nil { a.postalCode = words[0]; a.city = words[1] } else { a.city = parts[1] }
    }
    if parts.count >= 3 { a.country = parts[2] }
    return a
  }

  /**
   * Adds or changes one contact. With replace, the first value of a kind is replaced, else added.
   * `local` (test runs) has no meaning on iOS: the contact goes to the default container; tests
   * use contacts named "Jarvis Test ..." and delete them afterwards.
   */
  // The contacts a test made (ids), the only ones `delete` may remove.
  static let madeKey = "jarvis.pim.testContacts"
  static func made() -> [String] { UserDefaults.standard.stringArray(forKey: madeKey) ?? [] }

  /** The "On My iPhone" contacts store when there is one (never synced), else nil. */
  static func localContainer() -> String? {
    (try? people.containers(matching: nil))?.first { $0.type == .local }?.identifier
  }

  static func save(contactId: String?, name: String?, phone: String?, email: String?, address: String?, birthday b: String?, nickname: String?, company: String?, replace: Bool, local: Bool = false, old: [String: Any] = [:]) throws -> String {
    let req = CNSaveRequest()
    let c: CNMutableContact
    if let id = contactId, !id.isEmpty {
      guard let found = try? people.unifiedContact(withIdentifier: id, keysToFetch: keys) else { throw fail("That contact is gone.") }
      c = found.mutableCopy() as! CNMutableContact
    } else {
      c = CNMutableContact()
      let words = (name ?? "New contact").split(separator: " ", maxSplits: 1).map(String.init)
      c.givenName = words.first ?? ""
      if words.count > 1 { c.familyName = words[1] }
    }
    // The value equal to `old` (same text without spaces, any case) is replaced; else one is added.
    let norm = { (x: String) in x.replacingOccurrences(of: " ", with: "").lowercased() }
    func put<T>(_ list: [CNLabeledValue<T>], _ value: T, _ label: String, _ was: String?, _ text: (T) -> String) -> [CNLabeledValue<T>] {
      if let w = was, !w.isEmpty, let i = list.firstIndex(where: { norm(text($0.value)) == norm(w) }) { var l = list; l[i] = l[i].settingValue(value); return l }
      return list + [CNLabeledValue(label: label, value: value)]
    }
    if let p = phone, !p.isEmpty { c.phoneNumbers = put(c.phoneNumbers, CNPhoneNumber(stringValue: p), CNLabelPhoneNumberMobile, old["phone"] as? String) { $0.stringValue } }
    if let e = email, !e.isEmpty { c.emailAddresses = put(c.emailAddresses, e as NSString, CNLabelHome, old["email"] as? String) { $0 as String } }
    if let a = address, !a.isEmpty { c.postalAddresses = put(c.postalAddresses, postal(a) as CNPostalAddress, CNLabelHome, old["address"] as? String) { addressText($0) } }
    if let n = nickname, !n.isEmpty { c.nickname = n }
    if let o = company, !o.isEmpty { c.organizationName = o }
    if let s = b, !s.isEmpty, let d = birthday(s) { c.birthday = d }
    let isNew = contactId == nil || contactId!.isEmpty
    // A test contact goes to "On My iPhone" when iOS has it; this iPhone keeps contacts in iCloud
    // only, so there it goes to the default store and is deleted at the end of the test.
    if isNew { req.add(c, toContainerWithIdentifier: local ? localContainer() : nil) } else { req.update(c) }
    try people.execute(req)
    if isNew && local {
      UserDefaults.standard.set(made() + [c.identifier], forKey: madeKey); UserDefaults.standard.synchronize()
    }
    return c.identifier
  }

  /**
   * Deletes a contact a test created, and nothing else: its id must be in the list `save` keeps, its
   * name must still start with "Jarvis Test", and it must not be linked to another card (deleting a
   * linked card would take the real person with it).
   */
  static func delete(_ id: String) throws {
    guard made().contains(id) else { throw fail("Only a contact made by a test can be deleted.") }
    guard let found = try? people.unifiedContact(withIdentifier: id, keysToFetch: keys) else {
      UserDefaults.standard.set(made().filter { $0 != id }, forKey: madeKey); return
    }
    let name = CNContactFormatter.string(from: found, style: .fullName) ?? ""
    guard name.hasPrefix("Jarvis Test") else { throw fail("That contact is not a test contact.") }
    // The cards behind the unified contact: more than one means it was linked to another person.
    let r = CNContactFetchRequest(keysToFetch: [CNContactIdentifierKey as CNKeyDescriptor])
    r.unifyResults = false
    var cards = 0
    try people.enumerateContacts(with: r) { c, _ in if found.isUnifiedWithContact(withIdentifier: c.identifier) { cards += 1 } }
    if cards > 1 { throw fail("That test contact is linked to another card: delete it in Contacts.") }
    let req = CNSaveRequest()
    req.delete(found.mutableCopy() as! CNMutableContact)
    try people.execute(req)
    UserDefaults.standard.set(made().filter { $0 != id }, forKey: madeKey)
  }
}

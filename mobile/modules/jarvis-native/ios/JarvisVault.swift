import Foundation
import LocalAuthentication
import Security
import UIKit

// The wallet's secret (its seed phrase), kept so that only the user's Face ID, Touch ID or passcode
// can open it: a Keychain item bound to this device and to the passcode (removing the passcode
// deletes it, iOS's rule), whose every read asks the user (.userPresence, a fresh context each time,
// no reuse). Same contract as JarvisVault.kt on Android: every read and every write shows the
// system prompt, and Jarvis cannot read the secret without the user.
//
// The plaintext is never written anywhere, never logged, and only handed back to the caller of
// open() (which signs and forgets it). The item never reaches a backup or another device.
enum JarvisVault {
  static let base: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "jarvis.wallet-vault",
    kSecAttrAccount as String: "seed"
  ]
  static let cancelled = "cancelled"
  static let noVault = "There is no wallet on this phone yet."
  // One system prompt at a time: a second one would answer for the first.
  private static let lock = NSLock()
  private static var prompting = false

  /** Is a wallet kept here? Asks nothing: an item that needs the user to open counts as kept. */
  static func exists() -> Bool {
    let ctx = LAContext()
    ctx.interactionNotAllowed = true
    var q = base
    q[kSecUseAuthenticationContext as String] = ctx
    q[kSecReturnAttributes as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    let s = SecItemCopyMatching(q as CFDictionary, nil)
    return s == errSecSuccess || s == errSecInteractionNotAllowed
  }

  /** Can this phone ask for Face ID, Touch ID or the passcode? "ok" or the reason it cannot. */
  static func canAuthenticate() -> String {
    var err: NSError?
    if LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) { return "ok" }
    switch LAError.Code(rawValue: err?.code ?? 0) {
    case .passcodeNotSet: return "No passcode is set up on this iPhone."
    case .biometryLockout: return "Face ID is locked: unlock the iPhone with its passcode first."
    default: return "Authentication is not available on this iPhone."
    }
  }

  // The prompt only shows with Jarvis on screen: behind, the user could not answer it.
  private static func onScreen() -> Bool {
    if Thread.isMainThread { return UIApplication.shared.applicationState == .active }
    return DispatchQueue.main.sync { UIApplication.shared.applicationState == .active }
  }

  private static func begin() -> String? {
    guard onScreen() else { return "Jarvis must be on screen to ask for Face ID." }
    lock.lock(); defer { lock.unlock() }
    if prompting { return "A Face ID request is already open." }
    prompting = true
    return nil
  }

  private static func end() { lock.lock(); prompting = false; lock.unlock() }

  private static func reason(_ title: String, _ subtitle: String) -> String {
    subtitle.isEmpty ? title : "\(title). \(subtitle)"
  }

  /** Keeps a new secret, after the user authenticates. Never replaces one already kept (remove it first). */
  static func store(_ secret: String, title: String, subtitle: String, done: @escaping (String?) -> Void) {
    if exists() { return done("A wallet is already on this phone. Remove it first.") }
    if let e = begin() { return done(e) }
    let ctx = LAContext()
    ctx.touchIDAuthenticationAllowableReuseDuration = 0
    ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason(title, subtitle)) { ok, err in
      defer { end() }
      guard ok else { return done(message(err)) }
      var acErr: Unmanaged<CFError>?
      guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, &acErr) else {
        return done("The vault could not start.")
      }
      var q = base
      q[kSecValueData as String] = Data(secret.utf8)
      q[kSecAttrAccessControl as String] = ac
      q[kSecUseAuthenticationContext as String] = ctx
      let s = SecItemAdd(q as CFDictionary, nil)
      if s == errSecSuccess { return done(nil) }
      if s == errSecDuplicateItem { return done("A wallet is already on this phone. Remove it first.") }
      done("The wallet could not be saved on this phone (keychain error \(s)).")
    }
  }

  /** The secret, after the user authenticates for this one use: (secret, nil) or (nil, reason). */
  static func open(title: String, subtitle: String, done: @escaping (String?, String?) -> Void) {
    if !exists() { return done(nil, noVault) }
    if let e = begin() { return done(nil, e) }
    // Off the main thread: the Keychain read waits on the system prompt.
    DispatchQueue.global(qos: .userInitiated).async {
      defer { end() }
      let ctx = LAContext()
      ctx.touchIDAuthenticationAllowableReuseDuration = 0
      ctx.localizedReason = reason(title, subtitle)
      var q = base
      q[kSecReturnData as String] = true
      q[kSecMatchLimit as String] = kSecMatchLimitOne
      q[kSecUseAuthenticationContext as String] = ctx
      var out: CFTypeRef?
      let s = SecItemCopyMatching(q as CFDictionary, &out)
      switch s {
      case errSecSuccess:
        guard let d = out as? Data, let secret = String(data: d, encoding: .utf8) else { return done(nil, "The wallet kept on this phone is damaged.") }
        done(secret, nil)
      case errSecUserCanceled: done(nil, cancelled)
      case errSecItemNotFound: done(nil, noVault)
      case errSecAuthFailed: done(nil, "Face ID or the passcode did not match.")
      default: done(nil, "The wallet could not be opened (keychain error \(s)).")
      }
    }
  }

  /** Forgets the wallet on this phone (the recovery phrase is the only way back). */
  static func drop() { SecItemDelete(base as CFDictionary) }

  // Keychain items outlive an uninstall, the app's state does not: a wallet left by an earlier install
  // would open for whoever reinstalls Jarvis on this phone with its passcode, with no address shown.
  // So at the first launch of a new install (no marker, no wallet address in the app's state) it goes.
  static func dropStale() {
    let mark = "jarvis.vault.install"
    let d = UserDefaults.standard
    guard !d.bool(forKey: mark) else { return }
    if d.string(forKey: "jarvis.wallet.address") == nil, exists() {
      drop()
      JarvisLog.write("VAULT wallet from an earlier install removed")
    }
    d.set(true, forKey: mark)
  }

  private static func message(_ err: Error?) -> String {
    guard let e = err as? LAError else { return err?.localizedDescription ?? cancelled }
    switch e.code {
    case .userCancel, .appCancel, .systemCancel, .userFallback: return cancelled
    case .passcodeNotSet: return "No passcode is set up on this iPhone."
    case .biometryLockout: return "Face ID is locked: unlock the iPhone with its passcode first."
    case .authenticationFailed: return "Face ID or the passcode did not match."
    default: return e.localizedDescription
    }
  }
}

// What the recovery phrase screen shows must not leak through the app switcher or a recording. iOS
// cannot block a screenshot (Android's FLAG_SECURE has no equivalent), so while it is on: a cover
// over the window when Jarvis leaves the screen (the app switcher snapshot), and while the screen is
// being recorded or mirrored.
enum JarvisSecureScreen {
  private static var on = false
  private static var cover: UIView?
  private static var observers: [NSObjectProtocol] = []

  static func set(_ value: Bool) {
    DispatchQueue.main.async {
      on = value
      if observers.isEmpty { watch() }
      update(hidden: UIScreen.main.isCaptured)
    }
  }

  private static func watch() {
    let nc = NotificationCenter.default
    observers.append(nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in update(hidden: true) })
    observers.append(nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in update(hidden: UIScreen.main.isCaptured) })
    observers.append(nc.addObserver(forName: UIScreen.capturedDidChangeNotification, object: nil, queue: .main) { _ in update(hidden: UIScreen.main.isCaptured) })
  }

  private static func update(hidden: Bool) {
    guard on, hidden else { cover?.removeFromSuperview(); cover = nil; return }
    guard cover == nil, let w = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return }
    let v = UIView(frame: w.bounds)
    v.backgroundColor = .black
    v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    w.addSubview(v)
    cover = v
  }
}

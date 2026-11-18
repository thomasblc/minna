package expo.modules.jarvisnative

import android.accessibilityservice.AccessibilityService
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

// Presses WhatsApp's Send button for a message the user has already confirmed in Jarvis, so a
// WhatsApp goes out without the user touching WhatsApp (the Mac does the same with AppleScript).
// It acts only inside WhatsApp (packageNames in jarvis_sender.xml), only while Jarvis has a send
// pending (armed for 12 s by sendWhatsApp), and only once per request. It reads nothing else.
class JarvisSender : AccessibilityService() {
  companion object {
    @Volatile var instance: JarvisSender? = null
    @Volatile private var pending: ((String) -> Unit)? = null
    @Volatile private var expected: String = ""
    @Volatile private var deadline = 0L
    private val main = Handler(Looper.getMainLooper())

    fun connected() = instance != null

    /** Arms one press; done("sent" | "timeout" | ...) is called exactly once. */
    /** On the main thread, like finish(), so the two never race. */
    fun arm(text: String, done: (String) -> Unit) = main.post {
      pending?.invoke("replaced")
      expected = text.trim()
      pending = done
      deadline = android.os.SystemClock.uptimeMillis() + 12_000
      main.postDelayed({ finish("timeout") }, 12_500)
    }

    private fun finish(result: String) {
      val d = pending ?: return
      if (result == "timeout" && android.os.SystemClock.uptimeMillis() < deadline) return
      pending = null
      d(result)
    }
  }

  override fun onServiceConnected() { instance = this }
  override fun onUnbind(intent: android.content.Intent?): Boolean { instance = null; return super.onUnbind(intent) }
  override fun onInterrupt() {}

  override fun onAccessibilityEvent(event: AccessibilityEvent) {
    if (pending == null || android.os.SystemClock.uptimeMillis() > deadline) return
    if (event.packageName?.toString()?.startsWith("com.whatsapp") != true) return
    val root = rootInActiveWindow ?: return
    val send = listOf("com.whatsapp:id/send", "com.whatsapp.w4b:id/send")
      .firstNotNullOfOrNull { id -> root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull { it.isVisibleToUser && it.isEnabled } }
      ?: return
    // The box must hold exactly the text the user confirmed (never press Send on a draft or on
    // another chat that shows up first).
    val entry = listOf("com.whatsapp:id/entry", "com.whatsapp.w4b:id/entry")
      .firstNotNullOfOrNull { id -> root.findAccessibilityNodeInfosByViewId(id)?.firstOrNull() }
    if (entry?.text?.toString()?.trim() != expected || expected.isEmpty()) return
    if (send.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
      finish("sent") // the module brings Jarvis back to the front
    }
  }
}

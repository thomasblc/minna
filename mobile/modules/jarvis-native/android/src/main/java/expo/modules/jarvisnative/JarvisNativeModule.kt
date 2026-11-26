package expo.modules.jarvisnative

import android.app.ActivityManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.location.Address
import android.location.Geocoder
import android.location.Location
import android.net.Uri
import android.os.Build
import android.os.Debug
import android.provider.Telephony
import android.telephony.SmsManager
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.Normalizer
import java.time.Instant
import java.util.Locale
import kotlin.concurrent.thread
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.tan

// Jarvis's Android side. Same names and result shapes as JarvisNativeModule.swift, so the JS
// (features.js, toolbox.js) runs unchanged; Android-only extras (SMS) are added at the end.
class JarvisNativeModule : Module() {
  companion object {
    /** Set by MainActivity.onCreate (plugins/withAndroidJarvis.js): the activity was restored, not launched. */
    @JvmStatic var restored = false

    // Who may start hands-free listening: the system's assistant gesture (android, systemui) and adb
    // for tests. Any app can send ACTION_ASSIST to an exported activity.
    private val ASSIST_FROM = setOf("android", "com.android.systemui", "com.android.shell")

    /** The launching package, unless the caller tried to name one (EXTRA_REFERRER can be forged). */
    fun trustedAssist(a: android.app.Activity?, i: Intent?): Boolean {
      if (a == null || i?.action != Intent.ACTION_ASSIST) return false
      if (i.hasExtra(Intent.EXTRA_REFERRER) || i.hasExtra(Intent.EXTRA_REFERRER_NAME)) return false
      val from = a.referrer?.host
      // Our own assistant session (JarvisVoice) opens Jarvis too: Android reports this package then.
      if (from !in ASSIST_FROM && from != a.packageName) { Log.w("Jarvis", "ASSIST ignored from $from"); return false }
      return true
    }
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var assistTaken = false

  /** A random secret, made once, kept where only this app and adb can read it. */
  private fun probeToken(): String? = try {
    val f = File(context.getExternalFilesDir(null) ?: return null, "probe-token")
    if (!f.exists()) f.writeText(java.util.UUID.randomUUID().toString().replace("-", ""))
    f.readText().trim().ifBlank { null }
  } catch (_: Exception) { null }

  private fun newProbeToken() { try { File(context.getExternalFilesDir(null) ?: return, "probe-token").writeText(java.util.UUID.randomUUID().toString().replace("-", "")) } catch (_: Exception) {} }

  private val prefs get() = context.getSharedPreferences("jarvis", Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("JarvisNative")

    // Assistant launches (long press on power, assistant gesture): "onAssist" when Jarvis is
    // already open, takeAssist() once for the launch that started it.
    Events("onAssist")
    OnNewIntent { intent ->
      // getReferrer() reads the activity's current intent first, and React Native does not replace it
      // on a new intent: an app could leave a forged EXTRA_REFERRER there with one launch and pass
      // every later check. The new intent becomes the activity's intent, then it is judged.
      val a = appContext.currentActivity
      if (intent.action == Intent.ACTION_ASSIST) {
        a?.intent = intent
        if (trustedAssist(a, intent)) sendEvent("onAssist", mapOf<String, Any>())
        a?.intent = Intent(Intent.ACTION_MAIN)
      }
    }
    Function("takeAssist") {
      val a = appContext.currentActivity
      val i = a?.intent
      // A task started by an assistant launch keeps that intent: reopening it from Recents (or after
      // Android killed the process) must not start listening again.
      // A restore after Android killed the process keeps the old intent and no history flag: the
      // saved state tells it apart (MainActivity sets `restored`).
      val fromHistory = (i?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
      val assist = !fromHistory && !restored && trustedAssist(a, i)
      // Whatever it was, the launch intent is used once: a forged referrer must not stay behind.
      if (i?.action == Intent.ACTION_ASSIST) a?.intent = Intent(Intent.ACTION_MAIN)
      if (assist && !assistTaken) {
        assistTaken = true
        true
      } else false
    }

    // Launch arguments, so the Mac can start a scripted probe. The activity is exported (launcher,
    // assistant), so any app could add an `args` extra: they count only with --token=<the secret in
    // Android/data/com.thomasblc.jarvis/files/probe-token>, a folder adb reads and other apps cannot.
    //   T=$(adb shell cat /sdcard/Android/data/com.thomasblc.jarvis/files/probe-token)
    //   adb shell am start -n com.thomasblc.jarvis/.MainActivity --es args "'--token=$T --probe'"
    Function("launchArgs") {
      val intent = appContext.currentActivity?.intent
      val given = intent?.getStringExtra("args")?.split(Regex("\\s+"))?.filter { it.isNotBlank() } ?: emptyList()
      // Android 10 lets old apps with storage access read Android/data: no launch args there.
      val token = if (Build.VERSION.SDK_INT >= 30) probeToken() else null
      // Android recreates a killed activity from its first intent: the probe it carried must not run
      // again (seen 2026-11-18: a probe replayed in the middle of a test). So a token works once, and
      // never for a restored or Recents launch.
      val fromHistory = (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
      if (token != null && !restored && !fromHistory && given.contains("--token=$token")) {
        newProbeToken()
        given.filter { !it.startsWith("--token=") }
      } else emptyList()
    }

    // One line to logcat (tag Jarvis) and to files/jarvis.log, which the Mac reads with
    // `adb exec-out run-as com.thomasblc.jarvis cat files/jarvis.log`.
    Function("log") { line: String ->
      Log.i("Jarvis", line)
      try {
        val f = File(context.filesDir, "jarvis.log")
        // Capped at 1 MB: the previous MB is kept as jarvis.log.1, older lines are dropped.
        if (f.length() > 1_000_000) f.renameTo(File(context.filesDir, "jarvis.log.1"))
        File(context.filesDir, "jarvis.log").appendText("${Instant.now()} $line\n")
      } catch (_: Exception) {}
    }
    // SHA-256 of a file in hex, for the model check before every load (core/model-manifest.mjs).
    // Null when the file cannot be read.
    AsyncFunction("fileSha256") { path: String ->
      try {
        val md = java.security.MessageDigest.getInstance("SHA-256")
        java.io.FileInputStream(path).use { inp ->
          val buf = ByteArray(4 shl 20)
          while (true) { val n = inp.read(buf); if (n < 0) break; md.update(buf, 0, n) }
        }
        md.digest().joinToString("") { "%02x".format(it) }
      } catch (_: Exception) { null }
    }
    // Deletes jarvis.log and jarvis.log.1 (the content written while the debug switch was on).
    Function("clearLog") {
      for (n in listOf("jarvis.log", "jarvis.log.1")) try { File(context.filesDir, n).delete() } catch (_: Exception) {}
    }

    // footprintMB: the app's proportional set size (what the low-memory killer weighs).
    // availableMB: what the system still has before it starts killing apps (availMem - threshold).
    Function("memory") {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val mi = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
      mapOf(
        "footprintMB" to Debug.getPss() / 1024.0,
        "availableMB" to (mi.availMem - mi.threshold).coerceAtLeast(0L) / 1_048_576.0,
        "totalMB" to mi.totalMem / 1_048_576.0
      )
    }

    // Android: the app's folder that adb can write to (tests push pictures there). iOS: none.
    // ---- calendar and contacts (JarvisPim): reads straight away, writes after the user's yes ----
    AsyncFunction("calendars") { JarvisPim.calendars(context) }
    AsyncFunction("testCalendar") { JarvisPim.testCalendar(context) }
    AsyncFunction("calEvents") { from: Double, to: Double, only: Double? -> JarvisPim.events(context, from.toLong(), to.toLong(), only?.toLong()) }
    AsyncFunction("calEvent") { id: Double -> JarvisPim.event(context, id.toLong()) }
    AsyncFunction("calCreate") { a: Map<String, Any?> ->
      JarvisPim.create(context, (a["calendarId"] as Number).toLong(), a["title"] as String, (a["start"] as Number).toLong(), (a["end"] as Number).toLong(), a["place"] as String?, a["notes"] as String?).toDouble()
    }
    AsyncFunction("calUpdate") { a: Map<String, Any?> ->
      JarvisPim.update(context, (a["eventId"] as Number).toLong(), (a["instanceStart"] as Number).toLong(), a["recurring"] == true, a["title"] as String?,
        (a["start"] as Number?)?.toLong(), (a["end"] as Number?)?.toLong(), a["place"] as String?).toDouble()
    }
    AsyncFunction("calCancel") { a: Map<String, Any?> -> JarvisPim.cancel(context, (a["eventId"] as Number).toLong(), (a["instanceStart"] as Number).toLong(), a["recurring"] == true) }
    AsyncFunction("contactRead") { id: Double -> JarvisPim.contact(context, id.toLong()) }
    AsyncFunction("contactSave") { a: Map<String, Any?> ->
      JarvisPim.saveContact(context, (a["contactId"] as Number?)?.toLong(), a["name"] as String?, a["phone"] as String?, a["email"] as String?, a["address"] as String?,
        a["birthday"] as String?, a["nickname"] as String?, a["company"] as String?, a["replace"] == true, a["local"] == true,
        ((a["old"] as? Map<*, *>) ?: emptyMap<String, Any?>()).entries.associate { (k, v) -> k.toString() to (v as? String) }).toDouble()
    }
    AsyncFunction("contactDelete") { id: Double -> JarvisPim.deleteContact(context, id.toLong()) }

    Function("lastExit") {
      if (Build.VERSION.SDK_INT < 30) return@Function null
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
      val e = am.getHistoricalProcessExitReasons(context.packageName, 0, 1).firstOrNull() ?: return@Function null
      mapOf("reason" to e.reason, "importance" to e.importance, "at" to e.timestamp, "crash" to (e.reason == android.app.ApplicationExitInfo.REASON_CRASH || e.reason == android.app.ApplicationExitInfo.REASON_CRASH_NATIVE || e.reason == android.app.ApplicationExitInfo.REASON_ANR))
    }
    Function("externalDir") { context.getExternalFilesDir(null)?.absolutePath }

    // The screen the user was on when they called the assistant (JarvisVoice), if it is recent.
    Function("screenshot") {
      val f = JarvisVoiceSession.file(context)
      if (f.exists() && System.currentTimeMillis() - f.lastModified() < JarvisVoiceSession.FRESH_MS) f.absolutePath else { f.delete(); null }
    }
    Function("dropScreenshot") { JarvisVoiceSession.file(context).delete() }

    // The chip: Qualcomm phones have an Adreno GPU (fast OpenCL in llama.cpp); others (MediaTek,
    // Exynos, Tensor) have a Mali GPU, where Vulkan measured 5x slower than the CPU for BotPsy.
    Function("soc") {
      mapOf("maker" to (if (Build.VERSION.SDK_INT >= 31) Build.SOC_MANUFACTURER else Build.HARDWARE), "model" to (if (Build.VERSION.SDK_INT >= 31) Build.SOC_MODEL else Build.BOARD), "cores" to Runtime.getRuntime().availableProcessors())
    }

    // System bars, in dp. Android draws the app edge to edge (RN's SafeAreaView does nothing here),
    // so the screen pads itself by these.
    Function("insets") {
      val root = appContext.currentActivity?.window?.decorView?.rootWindowInsets
      val d = context.resources.displayMetrics.density
      var top = 0; var bottom = 0
      if (root != null) {
        if (Build.VERSION.SDK_INT >= 30) {
          val i = root.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
          top = i.top; bottom = i.bottom
        } else { @Suppress("DEPRECATION") run { top = root.systemWindowInsetTop; bottom = root.systemWindowInsetBottom } }
      }
      mapOf("top" to top / d, "bottom" to bottom / d)
    }

    // Small persisted state. commit() writes before it returns, so a crash marker survives a kill.
    Function("getState") { key: String -> prefs.getString("jarvis.$key", null) }
    Function("setState") { key: String, value: String? ->
      val e = prefs.edit()
      if (value != null) e.putString("jarvis.$key", value) else e.remove("jarvis.$key")
      e.commit()
    }

    // SDXS runs on Apple's Neural Engine only: not on Android (yet).
    AsyncFunction("imageLoad") { _: String, _: String, _: String -> "Pictures are not available on Android yet." }
    AsyncFunction("imageUnload") { -> }
    AsyncFunction("imageGenerate") { _: String, _: Long, _: String -> mapOf("error" to "Pictures are not available on Android yet.") }

    // A route without Apple Maps: places from the phone's geocoder (OpenStreetMap's Photon when it
    // has nothing), the route from OpenStreetMap's public routers, the map picture drawn here.
    AsyncFunction("route") { to: String, mode: String, fromQuery: String?, fromLat: Double?, fromLon: Double?, mapPath: String?, promise: Promise ->
      thread(name = "jarvis-route") {
        try { promise.resolve(route(to, mode, fromQuery, fromLat, fromLon, mapPath)) }
        catch (e: Exception) { promise.resolve(mapOf("error" to (e.message ?: "No route found."))) }
      }
    }

    // ---- The wallet vault (JarvisVault): the seed opens only with the user's fingerprint, face or
    // screen lock, once per use. The secret never goes to the log.
    Function("vaultStatus") { mapOf("exists" to JarvisVault.exists(context), "auth" to JarvisVault.canAuthenticate(context)) }
    AsyncFunction("vaultStore") { secret: String, title: String, subtitle: String, promise: Promise ->
      val a = appContext.currentActivity as? androidx.fragment.app.FragmentActivity ?: return@AsyncFunction promise.resolve(mapOf("error" to "Jarvis is not on screen."))
      JarvisVault.store(context, a, secret, title, subtitle) { err -> promise.resolve(if (err == null) mapOf("ok" to true) else mapOf("error" to err)) }
    }
    AsyncFunction("vaultOpen") { title: String, subtitle: String, promise: Promise ->
      val a = appContext.currentActivity as? androidx.fragment.app.FragmentActivity ?: return@AsyncFunction promise.resolve(mapOf("error" to "Jarvis is not on screen."))
      JarvisVault.open(context, a, title, subtitle) { secret, err -> promise.resolve(if (secret != null) mapOf("secret" to secret) else mapOf("error" to (err ?: "cancelled"))) }
    }
    Function("vaultDrop") { JarvisVault.drop(context); true }
    // Tests only: a small file adb can read in the app's external files folder (the P2P test's invite
    // code), and its removal. expo-file-system refuses to write there. Names are plain words only.
    Function("writeTestFile") { name: String, text: String ->
      val dir = context.getExternalFilesDir(null)
      if (dir == null || !Regex("^[a-z-]{1,40}$").matches(name)) false
      else try { File(dir, name).writeText(text); true } catch (_: Exception) { false }
    }
    Function("deleteTestFile") { name: String ->
      val dir = context.getExternalFilesDir(null)
      if (dir == null || !Regex("^[a-z-]{1,40}$").matches(name)) false else File(dir, name).let { !it.exists() || it.delete() }
    }
    // The P2P identity, encrypted with an Android Keystore key (JarvisKeys).
    AsyncFunction("p2pIdentityLoad") { JarvisKeys.load(context) }
    AsyncFunction("p2pIdentitySave") { secret: String, replace: Boolean -> JarvisKeys.save(context, secret, replace) }
    // While the recovery phrase is on screen: no screenshot, no screen recording, blank in Recents.
    Function("secureScreen") { on: Boolean ->
      appContext.currentActivity?.let { a -> a.runOnUiThread { if (on) a.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE) else a.window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE) } }
      true
    }

    // ---- Android only -------------------------------------------------------------------------

    // Sends an SMS from this phone (after the user's yes in Jarvis). Resolves "sent" or an error.
    AsyncFunction("sendSms") { phone: String, text: String, promise: Promise ->
      sendSms(phone, text, promise)
    }

    // The latest SMS, newest first: [{ from, address, text, at, read, outgoing }].
    AsyncFunction("readSms") { limit: Int, unreadOnly: Boolean ->
      readSms(limit, unreadOnly)
    }

    // Messages of other apps, kept from their notifications (JarvisNotifications), oldest first:
    // [{ app, chat, group, sender, text, at }]. Needs notification access (one switch).
    Function("notificationAccess") {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as android.app.NotificationManager
      nm.isNotificationListenerAccessGranted(android.content.ComponentName(context, JarvisNotifications::class.java))
    }
    Function("openNotificationAccess") {
      val cn = android.content.ComponentName(context, JarvisNotifications::class.java)
      val i = if (Build.VERSION.SDK_INT >= 30)
        Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(android.provider.Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, cn.flattenToString())
      else Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
      // Some makers drop the per-app screen: the list of apps then.
      try { context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
      catch (_: Exception) { context.startActivity(Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }
    AsyncFunction("readNotifications") { limit: Int ->
      val all = JarvisNotifications.read(context)
      (maxOf(0, all.length() - limit.coerceIn(1, 300)) until all.length()).map { i ->
        val o = all.getJSONObject(i)
        mapOf("app" to o.optString("app"), "chat" to o.optString("chat"), "group" to o.optBoolean("group"),
          "sender" to o.optString("sender"), "text" to o.optString("text"), "at" to o.optLong("at").toDouble(), "mine" to o.optBoolean("mine"), "read" to o.optBoolean("read"))
      }
    }

    // WhatsApp without touching WhatsApp: the chat opens with the text written and JarvisSender presses
    // Send, then Jarvis comes back. Resolves "sent"; "opened" when the sender switch is off (one tap left).
    Function("senderReady") { JarvisSender.connected() }
    Function("openSenderSettings") {
      context.startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    AsyncFunction("sendWhatsApp") { phone: String, text: String, promise: Promise ->
      // WhatsApp wants the international number: an address-book number in national form
      // ("(415) 555-1234") would otherwise reach a stranger in another country.
      val e164 = international(phone) ?: run { promise.resolve("error: the number $phone has no country code and the phone's country is unknown"); return@AsyncFunction }
      val open = Intent(Intent.ACTION_VIEW, Uri.parse("whatsapp://send?phone=${e164.drop(1)}&text=${Uri.encode(text)}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      // Only WhatsApp itself: another app registering whatsapp:// must not receive the text and number.
      val wa = listOf("com.whatsapp", "com.whatsapp.w4b").firstOrNull { p -> try { context.packageManager.getPackageInfo(p, 0); true } catch (_: Exception) { false } }
        ?: run { promise.resolve("error: WhatsApp is not installed"); return@AsyncFunction }
      open.setPackage(wa)
      if (!JarvisSender.connected()) {
        try { context.startActivity(open); promise.resolve("opened") } catch (e: Exception) { promise.resolve("error ${e.message}") }
        return@AsyncFunction
      }
      try { context.startActivity(open) } catch (e: Exception) { promise.resolve("error ${e.message}"); return@AsyncFunction }
      // Armed only once the chat is opening, and only for exactly this text.
      JarvisSender.arm(text) { result ->
        if (result == "sent") {
          android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
              context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            }
          }, 700)
        }
        promise.resolve(result)
      }
    }
  }

  /** "+<country><number>", from an international number or a national one plus the SIM's country. */
  private fun international(phone: String): String? {
    val p = phone.trim()
    if (p.startsWith("+")) return "+" + p.filter { it.isDigit() }
    if (p.startsWith("00")) return "+" + p.filter { it.isDigit() }.drop(2)
    val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as android.telephony.TelephonyManager
    val iso = (tm.simCountryIso?.ifBlank { null } ?: tm.networkCountryIso?.ifBlank { null })?.uppercase(Locale.ROOT) ?: return null
    return android.telephony.PhoneNumberUtils.formatNumberToE164(p, iso)
  }

  // ---- SMS --------------------------------------------------------------------------------------

  private fun sendSms(phone: String, text: String, promise: Promise) {
    val sms = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else @Suppress("DEPRECATION") SmsManager.getDefault()
    val parts = sms.divideMessage(text)
    val action = "com.thomasblc.jarvis.SMS_SENT.${System.nanoTime()}"
    var left = parts.size
    var failed: Int? = null
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(c: Context, i: Intent) {
        if (resultCode != android.app.Activity.RESULT_OK) failed = resultCode
        left -= 1
        if (left == 0) {
          try { context.unregisterReceiver(this) } catch (_: Exception) {}
          if (failed == null) promise.resolve("sent") else promise.resolve("error $failed")
        }
      }
    }
    val filter = IntentFilter(action)
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    else context.registerReceiver(receiver, filter)
    val sent = ArrayList((0 until parts.size).map {
      PendingIntent.getBroadcast(context, it, Intent(action).setPackage(context.packageName), PendingIntent.FLAG_IMMUTABLE)
    })
    try {
      sms.sendMultipartTextMessage(phone, null, parts, sent, null)
    } catch (e: Exception) {
      try { context.unregisterReceiver(receiver) } catch (_: Exception) {}
      promise.resolve("error ${e.message}")
    }
  }

  private fun readSms(limit: Int, unreadOnly: Boolean): List<Map<String, Any?>> {
    val out = mutableListOf<Map<String, Any?>>()
    // Received and sent only: drafts, outbox, failed and queued rows are not messages anyone read.
    val where = if (unreadOnly) "${Telephony.Sms.READ} = 0 AND ${Telephony.Sms.TYPE} = ${Telephony.Sms.MESSAGE_TYPE_INBOX}"
      else "${Telephony.Sms.TYPE} IN (${Telephony.Sms.MESSAGE_TYPE_INBOX}, ${Telephony.Sms.MESSAGE_TYPE_SENT})"
    context.contentResolver.query(
      Telephony.Sms.CONTENT_URI,
      arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE, Telephony.Sms.READ, Telephony.Sms.TYPE),
      where, null, "${Telephony.Sms.DATE} DESC"
    )?.use { c ->
      while (c.moveToNext() && out.size < limit.coerceIn(1, 200)) {
        out += mapOf(
          "address" to c.getString(0),
          "text" to c.getString(1),
          "at" to c.getLong(2).toDouble(),
          "read" to (c.getInt(3) == 1),
          "outgoing" to (c.getInt(4) == Telephony.Sms.MESSAGE_TYPE_SENT)
        )
      }
    }
    return out
  }

  // ---- routes -----------------------------------------------------------------------------------

  private data class Place(val name: String, val street: String?, val town: String?, val region: String?, val country: String?, val lat: Double, val lon: Double, val kind: String? = null, val rank: Int = 0)

  private fun words(t: String): Set<String> =
    Normalizer.normalize(t, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase(Locale.ROOT)
      .split(Regex("[^\\p{L}\\p{N}]+")).filter { it.length >= 3 && it !in FILLER }.toSet()

  // Words that say "near me", not what to look for.
  private val FILLER = setOf("the", "nearest", "closest", "near", "nearby", "around", "here", "from", "and", "with", "for", "plus", "proche", "pres", "les", "des", "une", "aux", "ici", "moi", "autour")
  private fun nearby(q: String) = Regex("\\b(nearest|closest|near me|nearby|around here|plus proche|pres d|autour)", RegexOption.IGNORE_CASE).containsMatchIn(Normalizer.normalize(q, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), ""))

  private fun dist(aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double {
    val r = FloatArray(1); Location.distanceBetween(aLat, aLon, bLat, bLon, r); return r[0].toDouble()
  }

  // An address with no place name ("21") is named by its street, never by the request: named by the
  // request, it matched every word asked for and won over every real place.
  private fun fromAddress(a: Address, q: String) = Place(
    name = a.featureName?.takeIf { it.isNotBlank() && !it.all { ch -> ch.isDigit() } } ?: a.thoroughfare ?: q,
    street = listOfNotNull(a.thoroughfare, a.subThoroughfare).joinToString(" ").ifBlank { null },
    town = a.locality ?: a.subAdminArea, region = a.adminArea, country = a.countryName,
    lat = a.latitude, lon = a.longitude
  )

  @Suppress("DEPRECATION")
  private fun geocoder(q: String, near: Pair<Double, Double>?, radiusM: Double?): List<Place> {
    if (!Geocoder.isPresent()) return emptyList()
    val g = Geocoder(context, Locale.getDefault())
    return try {
      val found = if (near != null && radiusM != null) {
        val dLat = radiusM / 111_000.0
        val dLon = radiusM / (111_000.0 * kotlin.math.cos(Math.toRadians(near.first)))
        g.getFromLocationName(q, 8, near.first - dLat, near.second - dLon, near.first + dLat, near.second + dLon)
      } else g.getFromLocationName(q, 8)
      (found ?: emptyList()).map { fromAddress(it, q) }
    } catch (_: Exception) { emptyList() }
  }

  // OpenStreetMap's Photon (komoot): free, no key. With a radius, only places inside that box (the
  // only way "nearest pharmacy" finds one in town: a position bias alone returned Toronto first).
  // With a type ("marina"), only places of that type: "the marina" is Limassol Marina, not one of the
  // apartment buildings named "Marina Court" that a name search returns first.
  // null: the service did not answer (down 2026-11-18 afternoon); the caller then asks Nominatim.
  // After a failure Photon is left alone for 10 minutes: each try would cost the 6 s connect timeout.
  @Volatile private var photonDownUntil = 0L
  @Volatile private var photonFails = 0
  private fun photon(q: String, near: Pair<Double, Double>?, radiusM: Double? = null, type: String? = null): List<Place>? {
    if (System.currentTimeMillis() < photonDownUntil) return null
    var bias = near?.let { "&lat=${it.first}&lon=${it.second}" } ?: ""
    if (type != null) bias += "&osm_tag=:${URLEncoder.encode(type, "UTF-8")}"
    if (near != null && radiusM != null) {
      val dLat = radiusM / 111_000.0
      val dLon = radiusM / (111_000.0 * kotlin.math.cos(Math.toRadians(near.first)))
      bias += "&bbox=${near.second - dLon},${near.first - dLat},${near.second + dLon},${near.first + dLat}"
    }
    // English names where OpenStreetMap has them ("Eiffel Tower", not only "Tour Eiffel"; Latin
    // letters for Greek streets).
    // A type of place ("the nearest pharmacy"): more answers, since Photon orders them by renown, not distance.
    val url = "https://photon.komoot.io/api/?limit=${if (type != null) 15 else 8}&lang=en&q=${URLEncoder.encode(q, "UTF-8")}$bias"
    // One failure is retried at once (the first request after a while sometimes fails); two in a row
    // and Photon is left alone for 10 minutes.
    val j = getJson(url) ?: getJson(url) ?: run {
      if (++photonFails >= 2) { photonDownUntil = System.currentTimeMillis() + 10 * 60_000; photonFails = 0; Log.w("Jarvis", "ROUTE Photon did not answer twice: Nominatim for 10 min") }
      return null
    }
    photonFails = 0
    val fs = j.optJSONArray("features") ?: return emptyList()
    return (0 until fs.length()).mapNotNull { i ->
      val f = fs.getJSONObject(i)
      val p = f.optJSONObject("properties") ?: return@mapNotNull null
      val c = f.optJSONObject("geometry")?.optJSONArray("coordinates") ?: return@mapNotNull null
      Place(
        name = p.optString("name").ifBlank { q },
        street = listOf(p.optString("street"), p.optString("housenumber")).filter { it.isNotBlank() }.joinToString(" ").ifBlank { null },
        town = p.optString("city").ifBlank { p.optString("county") }.ifBlank { null },
        region = p.optString("state").ifBlank { null },
        country = p.optString("country").ifBlank { null },
        lat = c.getDouble(1), lon = c.getDouble(0),
        // What OpenStreetMap says it is ("amenity pharmacy"): a pharmacy named after its owner, in
        // Greek, still answers "the nearest pharmacy".
        kind = listOf(p.optString("osm_key"), p.optString("osm_value")).filter { it.isNotBlank() }.joinToString(" ").ifBlank { null },
        rank = i
      )
    }
  }

  // OpenStreetMap's Nominatim, when Photon is down: same data, one request a second at most (its
  // usage policy), so only the request itself and its main word are asked.
  private fun nominatim(q: String, near: Pair<Double, Double>?, radiusM: Double? = null): List<Place> {
    var box = ""
    if (near != null && radiusM != null) {
      val dLat = radiusM / 111_000.0
      val dLon = radiusM / (111_000.0 * kotlin.math.cos(Math.toRadians(near.first)))
      box = "&viewbox=${near.second - dLon},${near.first + dLat},${near.second + dLon},${near.first - dLat}&bounded=1"
    }
    val raw = getBytes("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&addressdetails=1&accept-language=en&q=${URLEncoder.encode(q, "UTF-8")}$box") ?: return emptyList()
    val arr = try { org.json.JSONArray(String(raw)) } catch (_: Exception) { return emptyList() }
    return (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i); val a = o.optJSONObject("address") ?: JSONObject()
      Place(
        name = o.optString("name").ifBlank { o.optString("display_name").substringBefore(',') },
        street = listOf(a.optString("road"), a.optString("house_number")).filter { it.isNotBlank() }.joinToString(" ").ifBlank { null },
        town = a.optString("city").ifBlank { a.optString("town") }.ifBlank { a.optString("village") }.ifBlank { null },
        region = a.optString("state").ifBlank { null }, country = a.optString("country").ifBlank { null },
        lat = o.optString("lat").toDouble(), lon = o.optString("lon").toDouble(),
        kind = listOf(o.optString("category"), o.optString("type")).filter { it.isNotBlank() }.joinToString(" ").ifBlank { null },
        rank = i
      )
    }
  }

  // "macdonald" is "McDonald's", "mcdonalds" is "mcdonald": Mac/Mc, a plural or possessive s, and
  // one wrong letter in a long word (a spoken name is often spelled loosely) count as the same word.
  private fun canon(w: String): String {
    var x = w
    if (x.startsWith("mac") && x.length > 5) x = "mc" + x.drop(3)
    if (x.length > 5 && x.endsWith("s")) x = x.dropLast(1)
    return x
  }
  private fun oneEdit(a: String, b: String): Boolean {
    if (kotlin.math.abs(a.length - b.length) > 1) return false
    var i = 0; var j = 0; var edits = 0
    while (i < a.length && j < b.length) {
      if (a[i] == b[j]) { i++; j++; continue }
      if (++edits > 1) return false
      when { a.length > b.length -> i++; a.length < b.length -> j++; else -> { i++; j++ } }
    }
    return edits + (a.length - i) + (b.length - j) <= 1
  }
  private fun same(a: String, b: String): Boolean {
    val x = canon(a); val y = canon(b)
    return x == y || (minOf(x.length, y.length) >= 6 && oneEdit(x, y))
  }

  // "Starbucks near the Louvre", "un café à côté de la gare": what to find, then where.
  private val AROUND = Regex("\\s+(?:near|at|by|next to|close to|opposite|behind|in front of|pres d[eu]s?|pres de la|a cote d[eu]s?|a cote de la|devant|derriere|en face d[eu]s?)\\s+", RegexOption.IGNORE_CASE)

  // "Starbucks near the Louvre": the Louvre is found from where the user is, then the Starbucks
  // around it. Otherwise the whole request. Same rule as iOS.
  private fun find(q: String, origin: Pair<Double, Double>?): Place? {
    val folded = Normalizer.normalize(q, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "")
    val parts = AROUND.split(folded, 2)
    if (parts.size == 2 && words(parts[0]).isNotEmpty() && words(parts[1]).isNotEmpty()) {
      val landmark = findOne(parts[1], origin, false)
      if (landmark != null) findOne(parts[0], landmark.lat to landmark.lon, true)?.let { return it }
    }
    return findOne(q, origin, false)
  }

  // Candidates near the start (widening), then from anywhere. Measured on 43 requests in five cities
  // that were not used to write it (eval in the 2026-11-18 Android test notes): right for 15 of 20
  // new ones against 8 for the rule before.
  //  - The place whose name has the most of the request wins; a long word counts more than "old" or
  //    "port", a town word double.
  //  - Same words: a place that IS what was asked (an OpenStreetMap "marina", "pharmacy") before one
  //    only named so (the "Marina Court" apartments).
  //  - Then, for "the nearest X" or around a landmark, the closest; for branches of one chain, the
  //    closest; for different places with the same words, the best known (Photon's order).
  //  - The words the winner leaves out name where it is ("macdonald old port"): the place that best
  //    matches them is where to measure from.
  private fun findOne(q: String, origin: Pair<Double, Double>?, around: Boolean): Place? {
    val items = mutableListOf<Place>()
    val want = words(q)
    fun hits(text: String) = words(text).let { have -> want.filter { w -> have.any { same(it, w) } }.toSet() }
    fun named(p: Place) = hits(listOfNotNull(p.name, p.street, p.kind).joinToString(" "))
    fun townHits(p: Place) = hits(listOfNotNull(p.town, p.region, p.country).joinToString(" "))
    fun score(p: Place) = named(p).sumOf { it.length } + 2 * townHits(p).sumOf { it.length }
    fun typed(p: Place) = hits(p.kind?.substringAfter(' ') ?: "").size
    // A request in words ("nearest pharmacy", "la gare la plus proche") rarely matches a place name
    // whole: each word is tried too, longest first, with its Mc spelling, and as a type of place.
    // At most 6 requests a ring (Photon is a free public service): the request, its Mc spelling, the
    // main word as a name and as a type of place, then the other words.
    val byLength = want.sortedByDescending { it.length }
    val key = byLength.firstOrNull()
    val respelled = words(q).joinToString(" ") { canon(it) }
    val nearFirstTry = origin != null && nearby(q)
    // "The nearest X": places of type X first (a name search returns the best known, not the closest).
    val tries = ((if (nearFirstTry && key != null) listOf(key to key) else emptyList()) + listOf(q to null, respelled to null) + (key?.let { listOf(it to null, it to it) } ?: emptyList()) + byLength.drop(1).map { it to null as String? })
      .distinct().filter { it.first.isNotBlank() }.take(6)
    val nearOnly = origin != null && nearby(q)
    // "The nearest X": any X will do. A name: a place that has every word (the optician called
    // Eiffel is not the tower).
    fun enough() = want.isEmpty() || (if (nearOnly) items.any { score(it) > 0 } else items.any { named(it) == want })
    if (origin != null) ring@ for (m in listOf(3_000.0, 15_000.0, 80_000.0)) {
      fun keep(found: List<Place>) { items += found.filter { dist(origin.first, origin.second, it.lat, it.lon) <= m * 1.5 && (!nearOnly || score(it) > 0) } }
      keep(geocoder(q, origin, m))
      // One request at a time, stopping as soon as one is enough: Photon is a free public service
      // (six at once were refused on 2026-11-18). Usually one or two requests.
      var down = false
      for ((t, type) in tries) {
        val found = photon(t, origin, m, type)
        if (found == null) { down = true; break }
        keep(found)
        if (enough()) break@ring
      }
      // Photon down: Nominatim for the request, its Mc spelling and its words, a second apart.
      if (down) {
        val asks = listOf(respelled, key?.let { canon(it) } ?: q).distinct().filter { it.isNotBlank() }
        for ((i, a) in asks.withIndex()) {
          if (i > 0) Thread.sleep(1100)
          keep(nominatim(a, origin, m))
          if (enough()) break@ring
        }
      }
    }
    if (nearOnly) {
      if (items.isEmpty()) return null
    } else if (!around) {
      items += geocoder(q, null, null)
      items += photon(q, origin) ?: nominatim(q, null)
    }
    if (items.isEmpty()) return null
    // A far place with the same words loses to a near one with the main word (a replica of the tower
    // 1,700 km away): beyond 80 km only when nothing near has it.
    if (origin != null && key != null && items.any { key in named(it) && dist(origin.first, origin.second, it.lat, it.lon) <= 80_000 }) {
      items.retainAll { dist(origin.first, origin.second, it.lat, it.lon) <= 80_000 }
    }
    val top = items.maxOf { score(it) }
    val best = items.filter { score(it) == top }
    val first = best.first()
    val rest = want - named(first) - townHits(first)
    val anchor = if (rest.isEmpty()) null else items.filter { named(it).isNotEmpty() && rest.containsAll(named(it)) }.maxByOrNull { score(it) }
    val from = anchor?.let { it.lat to it.lon } ?: origin
    fun d(p: Place) = from?.let { dist(it.first, it.second, p.lat, p.lon) } ?: 0.0
    val chain = best.map { it.name.lowercase(Locale.ROOT) }.distinct().size == 1
    val nearFirst = nearOnly || around || anchor != null || chain
    return best.sortedWith(compareByDescending<Place> { typed(it) }.thenBy { if (nearFirst) d(it) else it.rank.toDouble() }.thenBy { if (nearFirst) it.rank.toDouble() else d(it) }).first()
  }

  private fun route(to: String, mode: String, fromQuery: String?, fromLat: Double?, fromLon: Double?, mapPath: String?): Map<String, Any?> {
    var origin: Pair<Double, Double>? = if (fromLat != null && fromLon != null) fromLat to fromLon else null
    var fromName = ""
    if (!fromQuery.isNullOrBlank()) {
      val s = find(fromQuery, origin) ?: return mapOf("error" to "No place called \"$fromQuery\" was found.")
      origin = s.lat to s.lon
      fromName = s.name
    }
    val start = origin ?: return mapOf("error" to "Where the phone is is not known.")
    val dest = find(to, start) ?: return mapOf("error" to if (nearby(to)) "Nothing like \"$to\" was found within 80 km. Tell the user." else "No place called \"$to\" was found.")
    // A place with no name of its own in OpenStreetMap is "pharmacy on Makariou III", not the street.
    val kindWord = dest.kind?.substringAfter(' ')?.replace('_', ' ') ?: ""
    val label = if (dest.kind != null && !dest.name.contains(kindWord, true) && (dest.name == dest.street || dest.name.equals(to, true)))
      "${dest.kind.substringAfter(' ').replace('_', ' ')}${dest.street?.let { " on $it" } ?: ""}" else dest.name
    val out = mutableMapOf<String, Any?>(
      "name" to label,
      "address" to listOfNotNull(dest.street, dest.town, dest.country).joinToString(", "),
      "city" to (dest.town ?: ""),
      "lat" to dest.lat, "lon" to dest.lon,
      "from" to fromName,
      "source" to "OpenStreetMap"
    )
    if (mode == "transit") {
      // No free public transport router: the card opens Google Maps for times.
      out["error"] = "Public transport times are not available in Jarvis on Android."
      return out
    }
    val walking = mode == "walking"
    val base = if (walking) "https://routing.openstreetmap.de/routed-foot/route/v1/driving" else "https://router.project-osrm.org/route/v1/driving"
    val j = getJson("$base/${start.second},${start.first};${dest.lon},${dest.lat}?overview=full&geometries=geojson")
    val r = j?.optJSONArray("routes")?.optJSONObject(0)
    if (r == null) { out["error"] = "No route found."; return out }
    out["minutes"] = (r.getDouble("duration") / 60).roundToInt()
    out["km"] = (r.getDouble("distance") / 100).roundToInt() / 10.0
    val cs = r.optJSONObject("geometry")?.optJSONArray("coordinates")
    val line = if (cs == null) emptyList() else (0 until cs.length()).map { cs.getJSONArray(it).let { p -> p.getDouble(1) to p.getDouble(0) } }
    if (mapPath != null && line.size > 1) {
      try { snapshot(line, mapPath); out["map"] = mapPath } catch (e: Exception) { Log.w("Jarvis", "map failed: ${e.message}") }
    }
    return out
  }

  // ---- map picture: OpenStreetMap tiles darkened to the app, route in QVAC acqua, 2:1 ------------
  // CARTO's free dark tiles answer "API KEY REQUIRED" since 2026-11. tile.openstreetmap.org needs a
  // real User-Agent and the attribution on the picture; one route is about 15 tiles.

  private fun snapshot(line: List<Pair<Double, Double>>, path: String) {
    val w = 1280; val h = 640
    fun x(lon: Double, z: Int) = (lon + 180) / 360 * 256 * (1 shl z)
    fun y(lat: Double, z: Int): Double { val r = Math.toRadians(lat); return (1 - ln(tan(r) + 1 / kotlin.math.cos(r)) / PI) / 2 * 256 * (1 shl z) }
    val minLat = line.minOf { it.first }; val maxLat = line.maxOf { it.first }
    val minLon = line.minOf { it.second }; val maxLon = line.maxOf { it.second }
    // The largest zoom where the route plus margins fits.
    var z = 17
    while (z > 2) {
      val bw = x(maxLon, z) - x(minLon, z); val bh = y(minLat, z) - y(maxLat, z)
      if (bw * 1.3 <= w && bh * 1.5 <= h) break
      z--
    }
    val cx = (x(minLon, z) + x(maxLon, z)) / 2; val cy = (y(minLat, z) + y(maxLat, z)) / 2
    val left = cx - w / 2; val top = cy - h / 2
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val cv = Canvas(bmp)
    cv.drawColor(Color.rgb(0x0d, 0x11, 0x0f))
    val n = 1 shl z
    // Light map to dark: grey from the luminance, inverted and dimmed, a touch of green like the app.
    val lum = floatArrayOf(-0.33f, -0.64f, -0.13f)
    val dark = Paint(Paint.FILTER_BITMAP_FLAG).apply { colorFilter = android.graphics.ColorMatrixColorFilter(android.graphics.ColorMatrix(floatArrayOf(
      lum[0], lum[1], lum[2], 0f, 275f,
      lum[0], lum[1], lum[2], 0f, 282f,
      lum[0], lum[1], lum[2], 0f, 278f,
      0f, 0f, 0f, 1f, 0f))) }
    for (tx in floor(left / 256).toInt()..floor((left + w) / 256).toInt()) for (ty in floor(top / 256).toInt()..floor((top + h) / 256).toInt()) {
      if (ty < 0 || ty >= n) continue
      val wx = ((tx % n) + n) % n
      val bytes = getBytes("https://tile.openstreetmap.org/$z/$wx/$ty.png") ?: continue
      val tile = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: continue
      val dst = android.graphics.RectF((tx * 256 - left).toFloat(), (ty * 256 - top).toFloat(), (tx * 256 - left + 256).toFloat(), (ty * 256 - top + 256).toFloat())
      cv.drawBitmap(tile, null, dst, dark)
    }
    // Required by OpenStreetMap's tile policy.
    cv.drawText("© OpenStreetMap contributors", w - 12f, h - 12f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(0x9a, 0xa5, 0x9d); textSize = 20f; textAlign = Paint.Align.RIGHT })
    val acqua = Color.rgb(0x16, 0xE3, 0xC1)
    val p = Path()
    line.forEachIndexed { i, (la, lo) -> val px = (x(lo, z) - left).toFloat(); val py = (y(la, z) - top).toFloat(); if (i == 0) p.moveTo(px, py) else p.lineTo(px, py) }
    cv.drawPath(p, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 10f; color = acqua; strokeJoin = Paint.Join.ROUND; strokeCap = Paint.Cap.ROUND })
    for ((pt, c) in listOf(line.first() to Color.WHITE, line.last() to acqua)) {
      val px = (x(pt.second, z) - left).toFloat(); val py = (y(pt.first, z) - top).toFloat()
      cv.drawCircle(px, py, 14f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = c })
      cv.drawCircle(px, py, 14f, Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 4f; color = Color.BLACK })
    }
    File(path).parentFile?.mkdirs()
    FileOutputStream(path).use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    bmp.recycle()
  }

  // ---- HTTP -------------------------------------------------------------------------------------

  private fun getBytes(url: String): ByteArray? = try {
    val c = URL(url).openConnection() as HttpURLConnection
    c.setRequestProperty("User-Agent", "qvac-jarvis-prototype/0.1 (local assistant)")
    c.connectTimeout = 6000; c.readTimeout = 8000
    if (c.responseCode == 200) c.inputStream.use { it.readBytes() } else null
  } catch (_: Exception) { null }

  private fun getJson(url: String): JSONObject? = getBytes(url)?.let { try { JSONObject(String(it)) } catch (_: Exception) { null } }
}

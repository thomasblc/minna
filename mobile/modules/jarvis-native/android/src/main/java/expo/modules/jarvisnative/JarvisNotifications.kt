package expo.modules.jarvisnative

import android.app.Notification
import android.content.Context
import android.os.Bundle
import android.os.Parcelable
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

// Messages from other apps (WhatsApp, Telegram, Signal, Google Messages...), read from their
// notifications, so read_messages works on Android as it does on the Mac. Kept on the phone, in
// files/messages.json (the last 300). The user turns this on once: Settings > Notification access.
class JarvisNotifications : NotificationListenerService() {
  companion object {
    val APPS = mapOf(
      "com.whatsapp" to "WhatsApp",
      "com.whatsapp.w4b" to "WhatsApp",
      "org.telegram.messenger" to "Telegram",
      "org.thoughtcrime.securesms" to "Signal",
      "com.google.android.apps.messaging" to "Messages",
      "com.facebook.orca" to "Messenger",
      "com.instagram.android" to "Instagram"
    )
    private const val MAX = 300
    private val lock = Any()

    fun file(c: Context) = File(c.filesDir, "messages.json")

    fun read(c: Context): JSONArray = synchronized(lock) {
      try { JSONArray(file(c).readText()) } catch (_: Exception) { JSONArray() }
    }

    private fun save(c: Context, all: JSONArray) = synchronized(lock) {
      val tmp = File(c.filesDir, "messages.json.tmp")
      tmp.writeText(all.toString())
      tmp.renameTo(file(c))
    }

    /** Adds the messages of one notification, skipping ones already kept (same app, chat, sender, text, time). */
    fun keep(c: Context, sbn: StatusBarNotification) {
      val app = APPS[sbn.packageName] ?: return
      val n = sbn.notification ?: return
      if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
      // Calls in progress, "checking for new messages", backups: not messages.
      if (n.flags and (Notification.FLAG_ONGOING_EVENT or Notification.FLAG_FOREGROUND_SERVICE) != 0) return
      val x = n.extras ?: return
      val messaging = x.getString(Notification.EXTRA_TEMPLATE)?.contains("MessagingStyle") == true
      if (!messaging && n.category != Notification.CATEGORY_MESSAGE) return
      val chat = (x.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: x.getCharSequence(Notification.EXTRA_TITLE))?.toString() ?: return
      val group = x.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false)
      val found = mutableListOf<JSONObject>()
      @Suppress("DEPRECATION")
      val msgs: Array<Parcelable>? = x.getParcelableArray(Notification.EXTRA_MESSAGES)
      if (msgs != null && msgs.isNotEmpty()) {
        for (m in msgs) {
          val b = m as? Bundle ?: continue
          val text = b.getCharSequence("text")?.toString() ?: continue
          @Suppress("DEPRECATION")
          val sender = (b.getCharSequence("sender") ?: (b.get("sender_person") as? android.app.Person)?.name)?.toString()
          // In MessagingStyle no sender means the phone's owner wrote it.
          found += JSONObject().put("app", app).put("chat", chat).put("group", group).put("sender", sender ?: "You")
            .put("mine", sender == null).put("text", text).put("at", b.getLong("time", sbn.postTime))
        }
      } else {
        val text = x.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: return
        // "3 new messages" style summaries carry no message.
        if (Regex("^\\d+ (new )?messages?").containsMatchIn(text)) return
        found += JSONObject().put("app", app).put("chat", chat).put("group", group).put("sender", chat).put("text", text).put("at", sbn.postTime)
      }
      if (found.isEmpty()) return
      val all = read(c)
      val seen = HashSet<String>()
      for (i in 0 until all.length()) all.optJSONObject(i)?.let { seen += key(it) }
      var added = false
      for (f in found) if (seen.add(key(f))) { all.put(f); added = true }
      if (!added) return
      android.util.Log.i("Jarvis", "NOTIF kept ${found.size} from $app")
      val trimmed = JSONArray()
      for (i in maxOf(0, all.length() - MAX) until all.length()) trimmed.put(all.get(i))
      save(c, trimmed)
    }

    /** A chat's notification went away (opened or dismissed): its kept messages count as read. */
    fun markRead(c: Context, sbn: StatusBarNotification) {
      val app = APPS[sbn.packageName] ?: return
      val x = sbn.notification?.extras ?: return
      val chat = (x.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE) ?: x.getCharSequence(Notification.EXTRA_TITLE))?.toString() ?: return
      val all = read(c)
      var changed = false
      for (i in 0 until all.length()) { val o = all.optJSONObject(i) ?: continue; if (o.optString("app") == app && o.optString("chat") == chat && !o.optBoolean("read")) { o.put("read", true); changed = true } }
      if (changed) save(c, all)
    }

    private fun key(o: JSONObject) = "${o.optString("app")}|${o.optString("chat")}|${o.optString("sender")}|${o.optString("text")}|${o.optLong("at") / 1000}"
  }

  // Off the main thread: each update rewrites the JSON file.
  private val worker = java.util.concurrent.Executors.newSingleThreadExecutor()

  override fun onListenerConnected() {
    val all = try { activeNotifications?.toList() ?: emptyList() } catch (_: Exception) { emptyList() }
    android.util.Log.i("Jarvis", "NOTIF listener connected, ${all.size} active")
    worker.execute { all.forEach { try { keep(this, it) } catch (_: Exception) {} } }
  }

  override fun onNotificationPosted(sbn: StatusBarNotification) {
    worker.execute { try { keep(this, sbn) } catch (_: Exception) {} }
  }

  override fun onNotificationRemoved(sbn: StatusBarNotification) {
    worker.execute { try { markRead(this, sbn) } catch (_: Exception) {} }
  }
}

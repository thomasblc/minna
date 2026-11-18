package expo.modules.jarvisnative

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.util.Log
import java.io.File

// Jarvis as the phone's assistant, the way Android means it: a long press on power (or the assistant
// gesture) opens a session, and Android hands the assistant a screenshot of the app the user was in,
// if the user left "Use screenshot" on in the assistant settings. That screenshot is what
// look_at_screen reads, as the Mac reads its own screen. Jarvis itself opens already listening.

class JarvisVoiceService : VoiceInteractionService()

class JarvisVoiceSessionService : VoiceInteractionSessionService() {
  override fun onNewSession(args: Bundle?): VoiceInteractionSession = JarvisVoiceSession(this)
}

class JarvisVoiceSession(context: Context) : VoiceInteractionSession(context) {
  companion object {
    /** Where the last screenshot is kept (app-private), and for how long it counts as "the screen". */
    fun file(c: Context) = File(c.filesDir, "screen.jpg")
    const val FRESH_MS = 3 * 60_000L
  }

  private val main = Handler(Looper.getMainLooper())
  private var opened = false

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    opened = false
    file(context).delete() // only this call's screen may be read
    // The screenshot comes a moment after the session shows; Jarvis opens once it is saved, or after
    // a second without one (screenshots off, a secure app, the lock screen).
    main.postDelayed({ openJarvis() }, 1000)
  }

  override fun onHandleScreenshot(screenshot: Bitmap?) {
    val f = file(context)
    if (screenshot == null) {
      f.delete() // never answer about an older screen
      Log.i("Jarvis", "SCREEN none (screenshots off or a secure window)")
    } else {
      try {
        val max = 1280f
        val scale = minOf(1f, max / maxOf(screenshot.width, screenshot.height))
        val b = if (scale < 1f) Bitmap.createScaledBitmap(screenshot, (screenshot.width * scale).toInt(), (screenshot.height * scale).toInt(), true) else screenshot
        val tmp = File(context.filesDir, "screen.jpg.tmp")
        tmp.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 85, it) }
        tmp.renameTo(f)
        Log.i("Jarvis", "SCREEN captured ${b.width}x${b.height}")
      } catch (e: Exception) {
        f.delete()
        Log.w("Jarvis", "SCREEN save failed: ${e.message}")
      }
    }
    main.post { openJarvis() }
  }

  private fun openJarvis() {
    if (opened) return
    opened = true
    main.removeCallbacksAndMessages(null)
    val i = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return hide()
    i.action = Intent.ACTION_ASSIST
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // The Jarvis already open, brought to the front (it then gets the assistant intent). Started as
    // an "assistant activity", Android made a second Jarvis in its own task (seen 2026-11-18): the
    // app mounted twice and replayed its launch probe.
    try { context.startActivity(i) } catch (e: Exception) {
      Log.w("Jarvis", "SCREEN open as app refused (${e.message}), as assistant activity")
      try { startAssistantActivity(i) } catch (e2: Exception) { Log.w("Jarvis", "SCREEN open failed: ${e2.message}") }
    }
    hide()
  }
}

// Android requires a recognition service next to an assistant service. Jarvis does its own
// listening (TranscribePsy), so this one only says it is not available.
class JarvisRecognitionService : RecognitionService() {
  override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) { listener?.error(SpeechRecognizer.ERROR_CLIENT) }
  override fun onCancel(listener: Callback?) {}
  override fun onStopListening(listener: Callback?) {}
}

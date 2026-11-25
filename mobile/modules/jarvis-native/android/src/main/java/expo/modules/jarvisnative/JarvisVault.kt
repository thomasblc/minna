package expo.modules.jarvisnative

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import java.io.FileOutputStream
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// The wallet's secret (its seed phrase), kept so that only the user's fingerprint, face or screen
// lock can open it: AES-GCM with a key that lives in the Android Keystore (hardware-backed where the
// phone has it) and can only be used right after the user authenticates, once per use. Jarvis itself
// cannot read the secret without the user: every read and every write shows the system prompt.
//
// The ciphertext sits in the app's private files; the plaintext is never written anywhere, never
// logged, and only handed back to the caller of open() (which signs and forgets it).
object JarvisVault {
  private const val ALIAS = "jarvis-wallet-vault"
  private const val FILE = "wallet.vault"
  // Fingerprint, face or the screen lock. Android 10 cannot combine the screen lock with a Keystore
  // key in the prompt: a strong fingerprint or face only there.
  private val AUTH = if (Build.VERSION.SDK_INT >= 30) BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL
    else BiometricManager.Authenticators.BIOMETRIC_STRONG
  // One system prompt at a time: a second one would orphan the first one's answer.
  @Volatile private var prompting = false

  private fun file(ctx: Context) = File(ctx.filesDir, FILE)
  fun exists(ctx: Context) = file(ctx).exists()

  /** Can this phone ask for a fingerprint, face or screen lock? "ok" or the reason it cannot. */
  fun canAuthenticate(ctx: Context): String = when (BiometricManager.from(ctx).canAuthenticate(AUTH)) {
    BiometricManager.BIOMETRIC_SUCCESS -> "ok"
    BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "No fingerprint, face or screen lock is set up on this phone."
    BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE, BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "This phone cannot check a fingerprint or face right now."
    else -> "Authentication is not available on this phone."
  }

  private fun key(create: Boolean): SecretKey? {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    if (!create) return null
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setUserAuthenticationRequired(true)
      // The key is bound to the screen lock (fingerprint, face or PIN all open it), so a new
      // fingerprint must not make it unusable: that only lost wallets. Removing the screen lock
      // does make it unusable (Android's rule): the recovery phrase shown at creation restores it.
      .setInvalidatedByBiometricEnrollment(false)
      .apply {
        // Authenticate for every single use (timeout 0), with a fingerprint, a face or the screen lock.
        if (Build.VERSION.SDK_INT >= 30) setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        else @Suppress("DEPRECATION") setUserAuthenticationValidityDurationSeconds(-1)
      }
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
  }

  private fun prompt(activity: FragmentActivity, title: String, subtitle: String, cipher: Cipher, done: (Cipher?, String?) -> Unit) {
    // The prompt only shows on a screen in front: behind (screen off, another app) it would never
    // answer, and the caller would wait forever.
    if (!activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return done(null, "Jarvis must be on screen to ask for your fingerprint.")
    if (prompting) return done(null, "A fingerprint request is already open.")
    // Android 10 has no screen-lock option with a Keystore key: the prompt then needs a Cancel button.
    val info = try {
      BiometricPrompt.PromptInfo.Builder()
        .setTitle(title)
        .setSubtitle(subtitle)
        .setAllowedAuthenticators(AUTH)
        .setConfirmationRequired(true)
        .apply { if (Build.VERSION.SDK_INT < 30) setNegativeButtonText("Cancel") }
        .build()
    } catch (e: Exception) { return done(null, e.message ?: "The fingerprint prompt could not be made.") }
    prompting = true
    var answered = false
    val finish: (Cipher?, String?) -> Unit = { c, e -> if (!answered) { answered = true; prompting = false; done(c, e) } }
    activity.runOnUiThread {
      // The screen may have gone (locked, Home) since the check above: the prompt would then never
      // answer (BiometricPrompt ignores a request after onSaveInstanceState).
      if (activity.supportFragmentManager.isStateSaved || !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return@runOnUiThread finish(null, "Jarvis must be on screen to ask for your fingerprint.")
      try {
        val p = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { finish(result.cryptoObject?.cipher, null) }
          override fun onAuthenticationError(code: Int, msg: CharSequence) { finish(null, if (code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED) "cancelled" else msg.toString()) }
          // A finger that does not match: the system prompt says so and lets the user try again.
          override fun onAuthenticationFailed() {}
        })
        p.authenticate(info, BiometricPrompt.CryptoObject(cipher))
      } catch (e: Exception) { finish(null, e.message ?: "The fingerprint prompt could not open.") }
    }
    // Last guard: a prompt left with no answer for 3 minutes frees the vault for the next request.
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ finish(null, "No answer from the fingerprint prompt.") }, 180_000)
  }

  /** Keeps a new secret, after the user authenticates. Never replaces one already kept (remove it first). */
  fun store(ctx: Context, activity: FragmentActivity, secret: String, title: String, subtitle: String, done: (String?) -> Unit) {
    if (exists(ctx)) return done("A wallet is already on this phone. Remove it first.")
    val cipher = try {
      Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key(true)) }
    } catch (e: KeyPermanentlyInvalidatedException) {
      // No wallet file here (checked above): only the unused key is reset.
      try { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) } catch (_: Exception) {}
      return done("The vault key was reset because the screen lock changed. Try again.")
    } catch (e: Exception) { return done(e.message ?: "The vault could not start.") }
    prompt(activity, title, subtitle, cipher) { c, err ->
      if (c == null) return@prompt done(err ?: "cancelled")
      try {
        val ct = c.doFinal(secret.toByteArray(Charsets.UTF_8))
        val blob = Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
        val tmp = File(ctx.filesDir, "$FILE.tmp")
        FileOutputStream(tmp).use { out -> out.write(blob.toByteArray(Charsets.UTF_8)); out.fd.sync() }
        if (!tmp.renameTo(file(ctx))) { tmp.delete(); return@prompt done("The wallet could not be saved on this phone.") }
        done(null)
      } catch (e: Exception) { done(e.message ?: "The secret could not be kept.") }
    }
  }

  /** The secret, after the user authenticates for this one use: (secret, null) or (null, reason). */
  fun open(ctx: Context, activity: FragmentActivity, title: String, subtitle: String, done: (String?, String?) -> Unit) {
    val f = file(ctx)
    if (!f.exists()) return done(null, "There is no wallet on this phone yet.")
    val parts = f.readText().split(":")
    if (parts.size != 2) return done(null, "The wallet file is damaged.")
    val cipher = try {
      val k = key(false) ?: return done(null, "The wallet key is missing.")
      Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP))) }
    } catch (e: KeyPermanentlyInvalidatedException) {
      return done(null, "The screen lock changed since the wallet was made, so its key no longer opens. Remove the wallet and restore it from the 12 words you wrote down.")
    } catch (e: Exception) { return done(null, e.message ?: "The vault could not start.") }
    prompt(activity, title, subtitle, cipher) { c, err ->
      if (c == null) return@prompt done(null, err ?: "cancelled")
      try { done(String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8), null) }
      catch (e: Exception) { done(null, e.message ?: "The secret could not be opened.") }
    }
  }

  /** Forgets the wallet on this phone (the recovery phrase is the only way back). */
  fun drop(ctx: Context) {
    file(ctx).delete()
    try { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS) } catch (_: Exception) {}
  }
}

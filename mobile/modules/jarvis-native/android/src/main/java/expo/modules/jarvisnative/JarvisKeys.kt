package expo.modules.jarvisnative

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.File
import java.io.FileOutputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Jarvis's P2P identity (its Ed25519 secret key, which proves to friends' Jarvis who it is), kept
// encrypted: AES-256-GCM with a key that lives in the Android Keystore (hardware-backed where the phone
// has it) and never leaves it. Unlike the wallet, no fingerprint: friends answer in the background.
// What this protects against: a copy of the app's files (a backup, a forensic dump) gives the
// ciphertext only. The plaintext is never written to disk and never logged.
object JarvisKeys {
  private const val ALIAS = "jarvis-p2p-identity"
  private const val FILE = "p2p-identity.sealed"

  private fun file(ctx: Context) = File(ctx.filesDir, FILE)

  // Expo runs async functions in parallel: two saves at once could make two keys for one alias.
  @Synchronized private fun key(create: Boolean): SecretKey? {
    val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    if (!create) return null
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
  }

  /**
   * The identity kept on this phone, or null when none was ever kept. Throws when one is kept but
   * cannot be opened (missing key, damaged file): the app must then not make a new one, or every
   * friend pairing would be lost for good.
   */
  @Synchronized fun load(ctx: Context): String? {
    val f = file(ctx)
    if (!f.exists()) return null
    val parts = f.readText().split(":")
    if (parts.size != 2) throw IllegalStateException("The friends identity file is damaged.")
    val k = key(false) ?: throw IllegalStateException("The friends identity key is missing.")
    val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP))) }
    return String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8)
  }

  /** Keeps the identity: null when saved, else the reason. One already kept is replaced only with `replace`. */
  @Synchronized fun save(ctx: Context, secret: String, replace: Boolean): String? {
    if (file(ctx).exists() && !replace) return "An identity is already kept on this phone."
    return try {
      val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key(true)) }
      val ct = c.doFinal(secret.toByteArray(Charsets.UTF_8))
      val blob = Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
      val tmp = File(ctx.filesDir, "$FILE.${System.nanoTime()}.tmp")
      FileOutputStream(tmp).use { out -> out.write(blob.toByteArray(Charsets.UTF_8)); out.fd.sync() }
      if (!tmp.renameTo(file(ctx))) { tmp.delete(); return "The identity could not be saved." }
      null
    } catch (e: Exception) { e.message ?: "The identity could not be saved." }
  }
}

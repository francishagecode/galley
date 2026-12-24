package com.francishage.galley

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts the access tokens for Git servers. The key is in the Android Keystore,
 * which does the work itself and never gives it out.
 */
object Vault {
    private const val NAME = "accounts"
    private const val STORE = "AndroidKeyStore"
    private const val IV = 12
    private const val TAG_BITS = 128

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        (store.getKey(NAME, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(
            NAME,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
            .apply { init(spec) }
            .generateKey()
    }

    private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")

    fun encrypt(text: String): String {
        val cipher = cipher().apply { init(Cipher.ENCRYPT_MODE, key()) }
        return Base64.encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()), Base64.NO_WRAP)
    }

    fun decrypt(text: String): String {
        val bytes = Base64.decode(text, Base64.NO_WRAP)
        val iv = GCMParameterSpec(TAG_BITS, bytes, 0, IV)
        val cipher = cipher().apply { init(Cipher.DECRYPT_MODE, key(), iv) }
        return String(cipher.doFinal(bytes, IV, bytes.size - IV))
    }
}

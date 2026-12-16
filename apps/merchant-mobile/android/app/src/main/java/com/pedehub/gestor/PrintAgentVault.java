package com.pedehub.gestor;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * Isolated AES-GCM vault exclusively for the native print agent credential and operational journal.
 * Never exposed to WebView/JavaScript via PedeHubSecurePlugin.
 */
final class PrintAgentVault {
    private static final String ALIAS = "pedehub.gestor.printagent.v1";
    private static final String PREFS_NAME = "pedehub_print_agent_secure_v1";

    private static final String KEY_CREDENTIAL = "credential_v1";
    private static final String KEY_JOURNAL = "journal_v1";
    private static final String KEY_GENERATION = "context_generation_v1";

    private final SharedPreferences preferences;

    PrintAgentVault(Context context) {
        this.preferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static synchronized SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(
                new KeyGenParameterSpec.Builder(
                    ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            );
            generator.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }

    private synchronized String getEncrypted(String name) throws Exception {
        String stored = preferences.getString(name, null);
        if (stored == null) return null;
        String[] parts = stored.split(":", -1);
        if (parts.length != 2) throw new SecurityException("Invalid encrypted print vault value");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        cipher.updateAAD((ALIAS + ":" + name).getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private synchronized void putEncrypted(String name, String value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD((ALIAS + ":" + name).getBytes(StandardCharsets.UTF_8));
        String stored = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)
            + ":"
            + Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!preferences.edit().putString(name, stored).commit()) {
            throw new IllegalStateException("Print vault write failed");
        }
    }

    synchronized long getGeneration() {
        return preferences.getLong(KEY_GENERATION, 1L);
    }

    synchronized long bumpGenerationAndClearCredentials() {
        long next = getGeneration() + 1L;
        preferences.edit()
            .putLong(KEY_GENERATION, next)
            .remove(KEY_CREDENTIAL)
            .commit();
        return next;
    }

    synchronized void saveCredential(JSONObject credential) throws Exception {
        putEncrypted(KEY_CREDENTIAL, credential.toString());
    }

    synchronized JSONObject loadCredential() {
        try {
            String raw = getEncrypted(KEY_CREDENTIAL);
            return raw == null ? null : new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    synchronized void saveJournal(JSONObject journal) throws Exception {
        if (journal == null) {
            preferences.edit().remove(KEY_JOURNAL).commit();
        } else {
            putEncrypted(KEY_JOURNAL, journal.toString());
        }
    }

    synchronized JSONObject loadJournal() {
        try {
            String raw = getEncrypted(KEY_JOURNAL);
            return raw == null ? null : new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    synchronized void clearJournal() {
        preferences.edit().remove(KEY_JOURNAL).commit();
    }
}

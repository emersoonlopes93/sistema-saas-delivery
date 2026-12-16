package com.pedehub.gestor;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * Isolated AES-GCM vault exclusively for the native print agent credential and per-agent operational journals.
 * Process-wide VAULT_LOCK coordinates all instances; writes are conditional on context generation.
 */
final class PrintAgentVault {
    private static final String ALIAS = "pedehub.gestor.printagent.v1";
    private static final String PREFS_NAME = "pedehub_print_agent_secure_v1";

    private static final String KEY_CREDENTIAL = "credential_v1";
    private static final String KEY_JOURNALS_BY_AGENT = "journals_by_agent_v1";
    private static final String KEY_GENERATION = "context_generation_v1";
    private static final String KEY_INSTALLATION_ID = "installation_id_v1";

    private static final Object VAULT_LOCK = new Object();
    private final SharedPreferences preferences;

    PrintAgentVault(Context context) {
        this.preferences = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static SecretKey key() throws Exception {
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

    private String getEncrypted(String name) throws Exception {
        String stored = preferences.getString(name, null);
        if (stored == null) return null;
        String[] parts = stored.split(":", -1);
        if (parts.length != 2) throw new SecurityException("Invalid encrypted print vault value");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        cipher.updateAAD((ALIAS + ":" + name).getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private void putEncrypted(String name, String value) throws Exception {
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

    String getOrCreateInstallationId() {
        synchronized (VAULT_LOCK) {
            String existing = preferences.getString(KEY_INSTALLATION_ID, null);
            if (existing != null && !existing.isEmpty()) return existing;
            String created = "phdi_" + UUID.randomUUID().toString().replace("-", "");
            if (!preferences.edit().putString(KEY_INSTALLATION_ID, created).commit()) {
                throw new IllegalStateException("Installation ID write failed");
            }
            return created;
        }
    }

    long getGeneration() {
        synchronized (VAULT_LOCK) {
            return preferences.getLong(KEY_GENERATION, 1L);
        }
    }

    long bumpGenerationAndClearCredentials() {
        synchronized (VAULT_LOCK) {
            long next = preferences.getLong(KEY_GENERATION, 1L) + 1L;
            // R06: Preserve historical journals keyed by agentId; clear only active credential.
            if (!preferences.edit()
                .putLong(KEY_GENERATION, next)
                .remove(KEY_CREDENTIAL)
                .commit()) {
                throw new IllegalStateException("Print vault invalidation commit failed");
            }
            return next;
        }
    }

    boolean bumpGenerationAndClearCredentialsIfGenerationMatches(long expectedGeneration) {
        synchronized (VAULT_LOCK) {
            long current = preferences.getLong(KEY_GENERATION, 1L);
            if (current != expectedGeneration) {
                return false;
            }
            long next = current + 1L;
            if (!preferences.edit()
                .putLong(KEY_GENERATION, next)
                .remove(KEY_CREDENTIAL)
                .commit()) {
                throw new IllegalStateException("Print vault conditional invalidation commit failed");
            }
            return true;
        }
    }

    boolean saveCredentialIfGenerationMatches(long expectedGeneration, JSONObject credential) throws Exception {
        synchronized (VAULT_LOCK) {
            long current = preferences.getLong(KEY_GENERATION, 1L);
            if (current != expectedGeneration) {
                return false;
            }
            putEncrypted(KEY_CREDENTIAL, credential.toString());
            return true;
        }
    }

    JSONObject loadCredential() {
        synchronized (VAULT_LOCK) {
            try {
                String raw = getEncrypted(KEY_CREDENTIAL);
                return raw == null ? null : new JSONObject(raw);
            } catch (Exception e) {
                return null;
            }
        }
    }

    boolean saveJournalIfGenerationMatches(long expectedGeneration, String agentId, JSONObject journal) throws Exception {
        synchronized (VAULT_LOCK) {
            long current = preferences.getLong(KEY_GENERATION, 1L);
            if (current != expectedGeneration) {
                return false;
            }
            String raw = getEncrypted(KEY_JOURNALS_BY_AGENT);
            JSONObject map = raw == null ? new JSONObject() : new JSONObject(raw);
            if (journal == null) {
                map.remove(agentId);
            } else {
                map.put(agentId, journal);
            }
            putEncrypted(KEY_JOURNALS_BY_AGENT, map.toString());
            return true;
        }
    }

    JSONObject loadJournalForAgent(String agentId) {
        synchronized (VAULT_LOCK) {
            try {
                String raw = getEncrypted(KEY_JOURNALS_BY_AGENT);
                if (raw == null) return null;
                JSONObject map = new JSONObject(raw);
                return map.optJSONObject(agentId);
            } catch (Exception e) {
                return null;
            }
        }
    }

    void clearJournalIfGenerationMatches(long expectedGeneration, String agentId) {
        synchronized (VAULT_LOCK) {
            long current = preferences.getLong(KEY_GENERATION, 1L);
            if (current == expectedGeneration) {
                try {
                    String raw = getEncrypted(KEY_JOURNALS_BY_AGENT);
                    if (raw == null) return;
                    JSONObject map = new JSONObject(raw);
                    map.remove(agentId);
                    putEncrypted(KEY_JOURNALS_BY_AGENT, map.toString());
                } catch (Exception ignored) {
                }
            }
        }
    }
}

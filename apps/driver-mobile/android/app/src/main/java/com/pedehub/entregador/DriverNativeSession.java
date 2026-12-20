package com.pedehub.entregador;

import android.content.Context;
import java.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Reads and refreshes the same encrypted session as auth-js, never a separate copy of the refresh token. */
final class DriverNativeSession {
    static final class Ended extends Exception { Ended() { super("Sessão encerrada"); } }

    private static JSONObject claims(String accessToken) throws Exception {
        String[] parts = accessToken.split("\\.");
        if (parts.length != 3) throw new Ended();
        return new JSONObject(new String(Base64.getUrlDecoder().decode(parts[1]), StandardCharsets.UTF_8));
    }
    static void requireSameSession(String original, String current) throws Exception {
        JSONObject a = claims(original), b = claims(current);
        String session = a.optString("session_id");
        if (session.isEmpty() || !session.equals(b.optString("session_id")) ||
                a.optString("sub").isEmpty() || !a.optString("sub").equals(b.optString("sub"))) throw new Ended();
    }

    static String token(Context context, String original, String storageKey, String authBase, String publishableKey) throws Exception {
        if (storageKey == null || authBase == null || publishableKey == null || !authBase.startsWith("https://")) throw new Ended();
        SecureVault vault = new SecureVault(context);
        String currentRaw = vault.get(storageKey);
        if (currentRaw == null) throw new Ended();
        String current = new JSONObject(currentRaw).getString("access_token");
        requireSameSession(original, current);
        // Reading an unexpired token is safe without blocking the SDK; only refresh needs serialization.
        if (claims(current).optLong("exp",0) > System.currentTimeMillis()/1000L + 60) return current;
        if (!DriverAuthSessionLock.acquire(10000)) throw new IllegalStateException("Auth busy");
        try {
            String raw = vault.get(storageKey);
            if (raw == null) throw new Ended();
            JSONObject session = new JSONObject(raw);
            String access = session.getString("access_token");
            requireSameSession(original, access);
            long now = System.currentTimeMillis() / 1000L;
            if (claims(access).optLong("exp", 0) > now + 60) return access;
            HttpURLConnection conn = (HttpURLConnection) new URL(authBase + "/auth/v1/token?grant_type=refresh_token").openConnection();
            try {
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setInstanceFollowRedirects(false);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("apikey", publishableKey);
                conn.setRequestProperty("Authorization", "Bearer " + publishableKey);
                byte[] bytes = new JSONObject().put("refresh_token", session.getString("refresh_token")).toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = conn.getOutputStream()) { out.write(bytes); }
                int code = conn.getResponseCode();
                if (code == 400 || code == 401 || code == 403) throw new Ended();
                if (code < 200 || code >= 300) throw new IllegalStateException("Auth temporariamente indisponível");
                ByteArrayOutputStream data = new ByteArrayOutputStream();
                try (InputStream in = conn.getInputStream()) {
                    byte[] buffer = new byte[4096]; int n;
                    while ((n = in.read(buffer)) != -1) {
                        if (data.size() + n > 262144) throw new IllegalStateException("Auth response too large");
                        data.write(buffer,0,n);
                    }
                }
                JSONObject updated = new JSONObject(data.toString("UTF-8"));
                String next = updated.getString("access_token");
                requireSameSession(original, next);
                updated.getString("refresh_token");
                updated.put("expires_at", claims(next).getLong("exp"));
                if (!updated.has("user") && session.has("user")) updated.put("user", session.getJSONObject("user"));
                vault.put(storageKey, updated.toString());
                return next;
            } finally { conn.disconnect(); }
        } finally { DriverAuthSessionLock.release(); }
    }
}

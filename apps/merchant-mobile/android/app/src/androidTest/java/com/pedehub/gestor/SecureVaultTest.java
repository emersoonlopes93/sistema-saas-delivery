package com.pedehub.gestor;

import static org.junit.Assert.*;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class SecureVaultTest {
    @Test public void credentialsAreEncryptedAndSurviveVaultRecreation() throws Exception {
        Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        SecureVault vault=new SecureVault(context);
        String key="instrumentation_session",token="synthetic-auth-token-for-local-test";
        try {
            vault.put(key,token);
            String envelope=context.getSharedPreferences("pedehub_secure_v1",Context.MODE_PRIVATE).getString(key,"");
            assertFalse(envelope.contains(token));
            assertEquals(token,new SecureVault(context).get(key));
            vault.put(key,token);String next=context.getSharedPreferences("pedehub_secure_v1",Context.MODE_PRIVATE).getString(key,"");
            assertNotEquals(envelope,next);
        }finally{vault.remove(key);}
        assertNull(vault.get(key));
    }
    @Test public void aadPreventsMovingCiphertextBetweenKeys() throws Exception {
        Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();SecureVault vault=new SecureVault(context);
        try {
            vault.put("instrumentation_one","secret");
            String envelope=context.getSharedPreferences("pedehub_secure_v1",Context.MODE_PRIVATE).getString("instrumentation_one","");
            context.getSharedPreferences("pedehub_secure_v1",Context.MODE_PRIVATE).edit().putString("instrumentation_two",envelope).commit();
            try{vault.get("instrumentation_two");fail("AAD mismatch accepted");}catch(javax.crypto.AEADBadTagException expected){}
        }finally{vault.remove("instrumentation_one");vault.remove("instrumentation_two");}
    }
    @Test public void androidBackupsAreDisabled() {
        Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals(0,context.getApplicationInfo().flags & ApplicationInfo.FLAG_ALLOW_BACKUP);
    }
}

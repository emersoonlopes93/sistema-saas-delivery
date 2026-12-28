package com.pedehub.gestor;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    static volatile boolean resumed;
    @Override public void onResume() { super.onResume(); resumed=true; }
    @Override public void onPause() { resumed=false; super.onPause(); }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PedeHubSecurePlugin.class);
        registerPlugin(PedeHubBluetoothPrintPlugin.class);
        super.onCreate(savedInstanceState);
        // Allow screenshots strictly in devDebug homologation builds (synthetic data).
        // Enforce FLAG_SECURE in all release and production builds.
        if (!BuildConfig.DEBUG || !"dev".equals(BuildConfig.FLAVOR)) {
            getWindow().setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE);
        }
        EdgeToEdge.enable(this);
    }
}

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
        getWindow().setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE);
        EdgeToEdge.enable(this);
    }
}

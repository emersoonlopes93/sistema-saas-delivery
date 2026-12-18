package com.pedehub.entregador;

import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PedeHubDriverSecurePlugin.class);
        registerPlugin(PedeHubDriverLocationPlugin.class);
        super.onCreate(savedInstanceState);
        captureRoute(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        captureRoute(intent);
    }

    private void captureRoute(Intent intent) {
        if (intent != null && intent.hasExtra("pedehub_route")) {
            PedeHubDriverSecurePlugin.setPendingRoute(intent.getStringExtra("pedehub_route"));
        }
    }
}

package com.pedehub.gestor;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "PedeHubBluetoothPrint",
    permissions = {
        @Permission(alias = "btConnect", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
        @Permission(alias = "btScan", strings = { Manifest.permission.BLUETOOTH_SCAN }),
        @Permission(alias = "btLegacyLocation", strings = { Manifest.permission.ACCESS_FINE_LOCATION })
    }
)
public class PedeHubBluetoothPrintPlugin extends Plugin {
    private PrintAgentVault vault;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private BroadcastReceiver discoveryReceiver;

    @Override
    public void load() {
        vault = new PrintAgentVault(getContext());
    }

    @Override
    protected void handleOnDestroy() {
        unregisterDiscoveryReceiver();
        executor.shutdownNow();
    }

    private static boolean isTrustedApiOrigin(String rawUrl) {
        try {
            URL url = new URL(rawUrl);
            if (!"https".equalsIgnoreCase(url.getProtocol())) return false;
            if (url.getUserInfo() != null || url.getQuery() != null || url.getRef() != null) return false;
            String host = url.getHost() != null ? url.getHost().toLowerCase() : "";
            return "api.pedehub.com".equals(host)
                || "api2.pedehub.com".equals(host)
                || "api2.kigula.dpdns.org".equals(host)
                || host.endsWith(".kigula.dpdns.org");
        } catch (Exception e) {
            return false;
        }
    }

    private BluetoothAdapter getAdapter() {
        BluetoothManager mgr = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return mgr != null ? mgr.getAdapter() : BluetoothAdapter.getDefaultAdapter();
    }

    private boolean hasConnectPermission() {
        if (Build.VERSION.SDK_INT < 31) return true;
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.BLUETOOTH_CONNECT)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasScanPermission() {
        if (Build.VERSION.SDK_INT >= 31) {
            return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.BLUETOOTH_SCAN)
                == PackageManager.PERMISSION_GRANTED;
        }
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void getInstallationId(PluginCall call) {
        try {
            JSObject res = new JSObject();
            res.put("installationId", vault.getOrCreateInstallationId());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Falha ao obter identificador seguro da instalação.");
        }
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        JSObject res = new JSObject();
        res.put("bluetoothAvailable", adapter != null);
        res.put("bluetoothEnabled", adapter != null && adapter.isEnabled());
        res.put("connectPermissionGranted", hasConnectPermission());
        res.put("scanPermissionGranted", hasScanPermission());
        res.put("androidSdk", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31) {
            if (!hasConnectPermission()) {
                requestPermissionForAlias("btConnect", call, "onConnectPermResult");
                return;
            }
            if (!hasScanPermission()) {
                requestPermissionForAlias("btScan", call, "onScanPermResult");
                return;
            }
            getCapabilities(call);
            return;
        }
        if (!hasScanPermission()) {
            requestPermissionForAlias("btLegacyLocation", call, "onLegacyPermResult");
            return;
        }
        getCapabilities(call);
    }

    @PermissionCallback
    private void onConnectPermResult(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31 && !hasScanPermission() && getPermissionState("btConnect") == PermissionState.GRANTED) {
            requestPermissionForAlias("btScan", call, "onScanPermResult");
            return;
        }
        getCapabilities(call);
    }

    @PermissionCallback
    private void onScanPermResult(PluginCall call) {
        getCapabilities(call);
    }

    @PermissionCallback
    private void onLegacyPermResult(PluginCall call) {
        getCapabilities(call);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void listPairedDevices(PluginCall call) {
        if (!hasConnectPermission()) {
            call.reject("Permissão BLUETOOTH_CONNECT necessária.");
            return;
        }
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Bluetooth indisponível ou desativado.");
            return;
        }
        JSArray devices = new JSArray();
        Set<BluetoothDevice> bonded = adapter.getBondedDevices();
        if (bonded != null) {
            for (BluetoothDevice d : bonded) {
                JSObject item = new JSObject();
                item.put("name", d.getName() != null ? d.getName() : "Dispositivo Bluetooth");
                item.put("address", d.getAddress());
                item.put("bonded", true);
                devices.put(item);
            }
        }
        JSObject res = new JSObject();
        res.put("devices", devices);
        call.resolve(res);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void discoverDevices(PluginCall call) {
        if (!hasConnectPermission() || !hasScanPermission()) {
            call.reject("Permissões Bluetooth de busca/conexão necessárias.");
            return;
        }
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Bluetooth indisponível ou desativado.");
            return;
        }
        unregisterDiscoveryReceiver();

        discoveryReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (BluetoothDevice.ACTION_FOUND.equals(intent.getAction())) {
                    BluetoothDevice device = Build.VERSION.SDK_INT >= 33
                        ? intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice.class)
                        : intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                    if (device != null && device.getAddress() != null) {
                        JSObject item = new JSObject();
                        item.put("name", device.getName() != null ? device.getName() : "Impressora Bluetooth");
                        item.put("address", device.getAddress());
                        item.put("bonded", device.getBondState() == BluetoothDevice.BOND_BONDED);
                        notifyListeners("btDeviceFound", item, true);
                    }
                }
            }
        };

        IntentFilter filter = new IntentFilter(BluetoothDevice.ACTION_FOUND);
        ContextCompat.registerReceiver(getContext(), discoveryReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        if (adapter.isDiscovering()) adapter.cancelDiscovery();
        boolean started = adapter.startDiscovery();
        JSObject res = new JSObject();
        res.put("started", started);
        call.resolve(res);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void stopDiscovery(PluginCall call) {
        unregisterDiscoveryReceiver();
        BluetoothAdapter adapter = getAdapter();
        if (adapter != null && hasScanPermission() && adapter.isDiscovering()) {
            adapter.cancelDiscovery();
        }
        call.resolve();
    }

    private void unregisterDiscoveryReceiver() {
        if (discoveryReceiver != null) {
            try {
                getContext().unregisterReceiver(discoveryReceiver);
            } catch (Exception ignored) {
            }
            discoveryReceiver = null;
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void pairDevice(PluginCall call) {
        if (!hasConnectPermission()) {
            call.reject("Permissão BLUETOOTH_CONNECT necessária.");
            return;
        }
        String address = call.getString("address");
        if (address == null || !BluetoothAdapter.checkBluetoothAddress(address.toUpperCase())) {
            call.reject("Endereço MAC Bluetooth inválido.");
            return;
        }
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Bluetooth desativado.");
            return;
        }
        BluetoothDevice device = adapter.getRemoteDevice(address.toUpperCase());
        boolean initiated = device.getBondState() == BluetoothDevice.BOND_BONDED || device.createBond();
        JSObject res = new JSObject();
        res.put("initiated", initiated);
        res.put("bonded", device.getBondState() == BluetoothDevice.BOND_BONDED);
        call.resolve(res);
    }

    @PluginMethod
    public void exchangePairing(PluginCall call) {
        String apiBaseUrl = call.getString("apiBaseUrl", "").replaceAll("/+$", "");
        String pairingCode = call.getString("pairingCode", "");
        String printerId = call.getString("printerId", "");
        String printerName = call.getString("printerName", "");
        String printerMac = call.getString("printerMac", "");

        if (!isTrustedApiOrigin(apiBaseUrl)) {
            call.reject("Origem da API não autorizada para pareamento nativo.");
            return;
        }
        if (pairingCode.isEmpty()) {
            call.reject("Código de pareamento obrigatório.");
            return;
        }

        final long capturedGeneration = vault.getGeneration();
        final String installationId = vault.getOrCreateInstallationId();

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(apiBaseUrl + "/api/print-agent/pairing/exchange");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(10000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                JSONObject reqBody = new JSONObject();
                reqBody.put("pairingCode", pairingCode);
                reqBody.put("deviceInstallationId", installationId);
                reqBody.put("platform", "android");
                reqBody.put("agentVersion", "0.1.0");
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(reqBody.toString().getBytes(StandardCharsets.UTF_8));
                }

                int code = conn.getResponseCode();
                InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (is != null) {
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) sb.append(line);
                    }
                }
                if (code < 200 || code >= 300) {
                    call.reject("Falha ao parear agente Android (HTTP " + code + ").");
                    return;
                }

                JSONObject resp = new JSONObject(sb.toString());
                String tokenOnce = resp.getString("tokenOnce");
                JSONObject agent = resp.getJSONObject("agent");
                JSONObject authCtx = resp.getJSONObject("authoritativeContext");
                String authoritativeContextKey = authCtx.getString("contextKey");

                JSONObject cred = new JSONObject();
                cred.put("token", tokenOnce);
                cred.put("apiBaseUrl", apiBaseUrl);
                cred.put("contextKey", authoritativeContextKey);
                cred.put("agentId", agent.getString("id"));
                cred.put("printerId", printerId);
                cred.put("printerName", printerName);
                cred.put("printerMac", printerMac);

                if (!vault.saveCredentialIfGenerationMatches(capturedGeneration, cred)) {
                    call.reject("Contexto alterado durante o pareamento; repita a operação.");
                    return;
                }

                // Never return tokenOnce to JavaScript!
                JSObject result = new JSObject();
                result.put("paired", true);
                result.put("agentId", agent.getString("id"));
                result.put("tokenPrefix", agent.optString("tokenPrefix", ""));
                result.put("contextKey", authoritativeContextKey);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Erro ao parear agente Android.");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void selectPrinter(PluginCall call) {
        try {
            long gen = vault.getGeneration();
            JSONObject cred = vault.loadCredential();
            if (cred == null) {
                call.reject("Agente Android não pareado neste aparelho.");
                return;
            }
            cred.put("printerId", call.getString("printerId", ""));
            cred.put("printerName", call.getString("printerName", ""));
            cred.put("printerMac", call.getString("printerMac", ""));
            if (!vault.saveCredentialIfGenerationMatches(gen, cred)) {
                call.reject("Contexto alterado ao selecionar impressora.");
                return;
            }
            if (PrintForegroundService.getStatusSnapshot(getContext()).optBoolean("running", false)) {
                Intent wake = new Intent(getContext(), PrintForegroundService.class)
                    .setAction(PrintForegroundService.ACTION_WAKE);
                getContext().startService(wake);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Falha ao salvar impressora selecionada.");
        }
    }

    @PluginMethod
    public void startService(PluginCall call) {
        if (!hasConnectPermission()) {
            call.reject("Permissão Bluetooth necessária para iniciar o serviço de impressão.");
            return;
        }
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Ative o Bluetooth antes de iniciar o modo de impressão.");
            return;
        }
        String contextKey = call.getString("contextKey", "");
        JSONObject cred = vault.loadCredential();
        if (cred == null || cred.optString("token", "").isEmpty()) {
            call.reject("Pareie este aparelho antes de iniciar a impressão.");
            return;
        }
        if (!contextKey.isEmpty() && !contextKey.equals(cred.optString("contextKey", ""))) {
            call.reject("Credencial pertence a outra unidade; faça novo pareamento.");
            return;
        }
        Intent intent = new Intent(getContext(), PrintForegroundService.class)
            .setAction(PrintForegroundService.ACTION_START);
        ContextCompat.startForegroundService(getContext(), intent);
        call.resolve();
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        Intent intent = new Intent(getContext(), PrintForegroundService.class)
            .setAction(PrintForegroundService.ACTION_STOP);
        getContext().startService(intent);
        call.resolve();
    }

    @PluginMethod
    public void invalidateContext(PluginCall call) {
        try {
            PrintForegroundService.requestStopFromContextChange(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("Falha crítica ao invalidar contexto de impressão.");
        }
    }

    @PluginMethod
    public void wakeWorker(PluginCall call) {
        if (PrintForegroundService.getStatusSnapshot(getContext()).optBoolean("running", false)) {
            Intent intent = new Intent(getContext(), PrintForegroundService.class)
                .setAction(PrintForegroundService.ACTION_WAKE);
            getContext().startService(intent);
        }
        call.resolve();
    }

    @PluginMethod
    public void getServiceStatus(PluginCall call) {
        try {
            JSONObject snap = PrintForegroundService.getStatusSnapshot(getContext());
            call.resolve(JSObject.fromJSONObject(snap));
        } catch (Exception e) {
            call.reject("Falha ao consultar status do serviço.");
        }
    }

    @PluginMethod
    public void runDiagnostic(PluginCall call) {
        if (PrintForegroundService.getStatusSnapshot(getContext()).optBoolean("running", false)) {
            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("message", "Serviço de impressão ativo em segundo plano; pare o serviço se desejar testar o socket isoladamente.");
            call.resolve(res);
            return;
        }
        String address = call.getString("address", "");
        if (address.isEmpty()) {
            JSONObject cred = vault.loadCredential();
            address = cred != null ? cred.optString("printerMac", "") : "";
        }
        final String targetMac = address;
        if (targetMac.isEmpty()) {
            call.reject("Nenhuma impressora Bluetooth selecionada para diagnóstico.");
            return;
        }
        executor.execute(() -> {
            BluetoothEscPosTransport diagTransport = new BluetoothEscPosTransport(getContext());
            try {
                long t0 = System.currentTimeMillis();
                diagTransport.connect(targetMac, 6000);
                long latencyMs = System.currentTimeMillis() - t0;
                diagTransport.close();
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("latencyMs", latencyMs);
                res.put("message", "Conexão RFCOMM/SPP estabelecida com sucesso.");
                call.resolve(res);
            } catch (Exception e) {
                diagTransport.close();
                JSObject res = new JSObject();
                res.put("ok", false);
                res.put("message", e.getMessage() != null ? e.getMessage() : "Falha na conexão Bluetooth.");
                call.resolve(res);
            }
        });
    }
}

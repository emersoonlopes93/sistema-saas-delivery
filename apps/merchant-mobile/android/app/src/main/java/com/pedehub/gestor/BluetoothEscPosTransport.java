package com.pedehub.gestor;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Official Android Bluetooth Classic SPP/RFCOMM transport with bounded connect/write timeouts.
 */
final class BluetoothEscPosTransport implements PrintTransport {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private final Context context;
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor();
    private volatile BluetoothSocket socket;
    private volatile String connectedAddress;

    BluetoothEscPosTransport(Context context) {
        this.context = context.getApplicationContext();
    }

    private BluetoothAdapter getAuthorizedAdapter() throws IOException {
        if (Build.VERSION.SDK_INT >= 31) {
            if (ContextCompat.checkSelfPermission(context, android.Manifest.permission.BLUETOOTH_CONNECT)
                != PackageManager.PERMISSION_GRANTED) {
                throw new IOException("BLUETOOTH_PERMISSION_DENIED");
            }
        }
        BluetoothManager manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = manager != null ? manager.getAdapter() : BluetoothAdapter.getDefaultAdapter();
        if (adapter == null) {
            throw new IOException("BLUETOOTH_UNAVAILABLE");
        }
        if (!adapter.isEnabled()) {
            throw new IOException("BLUETOOTH_DISABLED");
        }
        return adapter;
    }

    @SuppressLint("MissingPermission")
    @Override
    public synchronized void connect(String targetAddress, int timeoutMs) throws IOException {
        if (isConnected() && targetAddress.equalsIgnoreCase(connectedAddress)) {
            return;
        }
        close();

        BluetoothAdapter adapter = getAuthorizedAdapter();
        if (!BluetoothAdapter.checkBluetoothAddress(targetAddress)) {
            throw new IOException("INVALID_BLUETOOTH_ADDRESS");
        }

        try {
            if (Build.VERSION.SDK_INT < 31 || ContextCompat.checkSelfPermission(context, android.Manifest.permission.BLUETOOTH_SCAN)
                == PackageManager.PERMISSION_GRANTED) {
                if (adapter.isDiscovering()) {
                    adapter.cancelDiscovery();
                }
            }
        } catch (SecurityException ignored) {
        }

        BluetoothDevice device = adapter.getRemoteDevice(targetAddress);
        BluetoothSocket newSocket = device.createRfcommSocketToServiceRecord(SPP_UUID);
        this.socket = newSocket;

        ScheduledFuture<?> killer = watchdog.schedule(() -> {
            try {
                newSocket.close();
            } catch (IOException ignored) {
            }
        }, Math.max(1000, timeoutMs), TimeUnit.MILLISECONDS);

        try {
            newSocket.connect();
            this.connectedAddress = targetAddress;
        } catch (IOException e) {
            close();
            throw new IOException("BLUETOOTH_CONNECT_FAILED: " + e.getMessage(), e);
        } finally {
            killer.cancel(false);
        }
    }

    @Override
    public synchronized void write(byte[] escposBytes, int timeoutMs) throws IOException {
        BluetoothSocket active = this.socket;
        if (active == null || !active.isConnected()) {
            throw new IOException("BLUETOOTH_NOT_CONNECTED");
        }

        ScheduledFuture<?> killer = watchdog.schedule(() -> {
            try {
                active.close();
            } catch (IOException ignored) {
            }
        }, Math.max(1000, timeoutMs), TimeUnit.MILLISECONDS);

        try {
            OutputStream out = active.getOutputStream();
            int chunkSize = 1024;
            int offset = 0;
            while (offset < escposBytes.length) {
                int len = Math.min(chunkSize, escposBytes.length - offset);
                out.write(escposBytes, offset, len);
                offset += len;
            }
            out.flush();
        } catch (IOException e) {
            close();
            throw new IOException("BLUETOOTH_WRITE_FAILED: " + e.getMessage(), e);
        } finally {
            killer.cancel(false);
        }
    }

    @Override
    public synchronized void close() {
        BluetoothSocket current = this.socket;
        this.socket = null;
        this.connectedAddress = null;
        if (current != null) {
            try {
                current.close();
            } catch (IOException ignored) {
            }
        }
    }

    @Override
    public boolean isConnected() {
        BluetoothSocket current = this.socket;
        return current != null && current.isConnected();
    }

    void shutdown() {
        close();
        watchdog.shutdownNow();
    }
}

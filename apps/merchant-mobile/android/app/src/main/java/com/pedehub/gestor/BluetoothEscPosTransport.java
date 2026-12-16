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
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * Official Android Bluetooth Classic SPP/RFCOMM transport with bounded connect/write timeouts.
 * Uses separate stateLock and ioLock so close() can immediately interrupt blocked I/O.
 */
final class BluetoothEscPosTransport implements PrintTransport {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    private final Context context;
    private final Object ioLock = new Object();
    private final Object stateLock = new Object();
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
    public void connect(String targetAddress, int timeoutMs) throws IOException {
        synchronized (ioLock) {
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
            synchronized (stateLock) {
                this.socket = newSocket;
            }

            ScheduledFuture<?> killer = watchdog.schedule(() -> closeSocketQuietly(newSocket),
                Math.max(1000, timeoutMs), TimeUnit.MILLISECONDS);

            try {
                newSocket.connect();
                synchronized (stateLock) {
                    if (this.socket == newSocket) {
                        this.connectedAddress = targetAddress;
                    } else {
                        closeSocketQuietly(newSocket);
                        throw new IOException("BLUETOOTH_CLOSED_DURING_CONNECT");
                    }
                }
            } catch (IOException e) {
                closeSocketQuietly(newSocket);
                synchronized (stateLock) {
                    if (this.socket == newSocket) {
                        this.socket = null;
                        this.connectedAddress = null;
                    }
                }
                throw new IOException("BLUETOOTH_CONNECT_FAILED: " + e.getMessage(), e);
            } finally {
                killer.cancel(false);
            }
        }
    }

    @Override
    public void write(byte[] escposBytes, int timeoutMs) throws IOException {
        synchronized (ioLock) {
            BluetoothSocket active;
            synchronized (stateLock) {
                active = this.socket;
            }
            if (active == null || !active.isConnected()) {
                throw new IOException("BLUETOOTH_NOT_CONNECTED");
            }

            ScheduledFuture<?> killer = watchdog.schedule(() -> closeSocketQuietly(active),
                Math.max(1000, timeoutMs), TimeUnit.MILLISECONDS);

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
    }

    private static void closeSocketQuietly(BluetoothSocket s) {
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
    }

    @Override
    public void close() {
        BluetoothSocket current;
        synchronized (stateLock) {
            current = this.socket;
            this.socket = null;
            this.connectedAddress = null;
        }
        closeSocketQuietly(current);
    }

    @Override
    public boolean isConnected() {
        synchronized (stateLock) {
            BluetoothSocket current = this.socket;
            return current != null && current.isConnected();
        }
    }

    void shutdown() {
        close();
        watchdog.shutdownNow();
    }
}

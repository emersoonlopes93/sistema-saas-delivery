package com.pedehub.gestor;

import java.io.IOException;

/**
 * Abstraction for local physical printer transport (Bluetooth Classic SPP/RFCOMM or test fake).
 */
interface PrintTransport {
    void connect(String targetAddress, int timeoutMs) throws IOException;
    void write(byte[] escposBytes, int timeoutMs) throws IOException;
    void close();
    boolean isConnected();
}

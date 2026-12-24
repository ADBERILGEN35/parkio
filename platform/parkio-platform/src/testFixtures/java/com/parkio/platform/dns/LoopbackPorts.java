package com.parkio.platform.dns;

import java.io.IOException;
import java.net.BindException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Ports for servers that stand for one container before and after it moved to another address. */
public final class LoopbackPorts {

    private static final int ATTEMPTS = 20;

    private LoopbackPorts() {
    }

    /** A port that is free on every one of these addresses. */
    public static int freeOn(String... addresses) throws IOException {
        for (int attempt = 0; attempt < ATTEMPTS; attempt++) {
            List<ServerSocket> held = new ArrayList<>();
            try {
                int port = 0;
                for (String address : addresses) {
                    ServerSocket socket = new ServerSocket(port, 1, InetAddress.getByName(address));
                    held.add(socket);
                    port = socket.getLocalPort();
                }
                return port;
            } catch (BindException taken) {
                // Another program has the port on one of the addresses; the next attempt gets another port.
            } finally {
                for (ServerSocket socket : held) {
                    socket.close();
                }
            }
        }
        throw new IOException("No port is free on all of " + Arrays.toString(addresses));
    }
}

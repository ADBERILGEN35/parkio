package com.parkio.platform.dns;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.StringJoiner;
import java.util.concurrent.ConcurrentHashMap;

/**
 * A name server on the loopback interface whose answers a test can change. It answers as Docker's does: every
 * address may be kept for ten minutes, a name has no IPv6 address, and an unknown name does not exist.
 */
public final class StubDns implements AutoCloseable {

    private static final int LIFETIME_SECONDS = 600;
    private static final int TYPE_A = 1;
    private static final int NO_ERROR = 0x8180;
    private static final int NO_SUCH_NAME = 0x8183;
    private static final int HEADER = 12;

    private final DatagramSocket socket;
    private final Map<String, String> addresses = new ConcurrentHashMap<>();

    public StubDns() throws IOException {
        socket = new DatagramSocket(0, InetAddress.getLoopbackAddress());
        Thread thread = new Thread(this::serve, "stub-dns");
        thread.setDaemon(true);
        thread.start();
    }

    public InetSocketAddress address() {
        return (InetSocketAddress) socket.getLocalSocketAddress();
    }

    /** From now on {@code host} is at {@code address}. */
    public void answer(String host, String address) {
        addresses.put(host, address);
    }

    @Override
    public void close() {
        socket.close();
    }

    private void serve() {
        byte[] buffer = new byte[512];
        while (true) {
            try {
                DatagramPacket query = new DatagramPacket(buffer, buffer.length);
                socket.receive(query);
                byte[] answer = answerTo(Arrays.copyOf(buffer, query.getLength()));
                socket.send(new DatagramPacket(answer, answer.length, query.getSocketAddress()));
            } catch (IOException e) {
                if (socket.isClosed()) {
                    return;
                }
                // One lost packet, as on a network: the client asks again.
            }
        }
    }

    private byte[] answerTo(byte[] query) throws IOException {
        StringJoiner name = new StringJoiner(".");
        int end = HEADER;
        for (int length = query[end++]; length != 0; length = query[end++]) {
            name.add(new String(query, end, length, StandardCharsets.US_ASCII));
            end += length;
        }
        int type = ByteBuffer.wrap(query, end, 2).getShort();
        end += 4;
        String address = addresses.get(name.toString().toLowerCase(Locale.ROOT));
        boolean answered = address != null && type == TYPE_A;

        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        out.write(query, 0, 2);
        out.writeShort(address == null ? NO_SUCH_NAME : NO_ERROR);
        out.writeShort(1);
        out.writeShort(answered ? 1 : 0);
        out.writeInt(0);
        out.write(query, HEADER, end - HEADER);
        if (answered) {
            out.write(query, HEADER, end - HEADER);
            out.writeInt(LIFETIME_SECONDS);
            byte[] ip = InetAddress.getByName(address).getAddress();
            out.writeShort(ip.length);
            out.write(ip);
        }
        return bytes.toByteArray();
    }
}

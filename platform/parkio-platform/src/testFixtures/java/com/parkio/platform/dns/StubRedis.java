package com.parkio.platform.dns;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Just enough of Redis to tell which address a client is connected to: {@code GET} of any key answers with it. The
 * gateway's rate-limit script admits every request.
 */
public final class StubRedis implements AutoCloseable {

    private final String address;
    private final ServerSocket server;
    private final Set<Socket> clients = ConcurrentHashMap.newKeySet();

    public StubRedis(String address, int port) throws IOException {
        this.address = address;
        this.server = new ServerSocket(port, 50, InetAddress.getByName(address));
        daemon("stub-redis-" + address, this::accept);
    }

    /** Goes away as a container does: no new connection, and the open ones end. */
    @Override
    public void close() throws IOException {
        server.close();
        for (Socket client : clients) {
            client.close();
        }
    }

    private void accept() {
        while (true) {
            try {
                Socket client = server.accept();
                clients.add(client);
                daemon("stub-redis-client-" + address, () -> serve(client));
            } catch (IOException closed) {
                return;
            }
        }
    }

    private void serve(Socket client) {
        try (client) {
            InputStream in = new BufferedInputStream(client.getInputStream());
            OutputStream out = client.getOutputStream();
            for (String line = line(in); line != null; line = line(in)) {
                // A command is an array of strings: "*2", then for each one its length and the string itself.
                int parts = Integer.parseInt(line.substring(1));
                String command = null;
                for (int part = 0; part < parts; part++) {
                    byte[] value = in.readNBytes(Integer.parseInt(line(in).substring(1)));
                    line(in);
                    command = command == null ? new String(value, StandardCharsets.US_ASCII) : command;
                }
                out.write(answerTo(command.toUpperCase(Locale.ROOT)).getBytes(StandardCharsets.US_ASCII));
                out.flush();
            }
        } catch (IOException gone) {
            // The client went away, or the test took this server down.
        } finally {
            clients.remove(client);
        }
    }

    /** What is left of the line, without its end; null when the client has closed the connection. */
    private static String line(InputStream in) throws IOException {
        StringBuilder line = new StringBuilder();
        for (int read = in.read(); read != '\n'; read = in.read()) {
            if (read < 0) {
                return null;
            }
            if (read != '\r') {
                line.append((char) read);
            }
        }
        return line.toString();
    }

    private String answerTo(String command) {
        return switch (command) {
            case "HELLO" -> "-ERR unknown command 'HELLO'\r\n";
            case "PING" -> "+PONG\r\n";
            case "GET" -> "$" + address.length() + "\r\n" + address + "\r\n";
            case "EVAL", "EVALSHA" -> "*2\r\n:1\r\n:9\r\n";
            default -> "+OK\r\n";
        };
    }

    private static void daemon(String name, Runnable work) {
        Thread thread = new Thread(work, name);
        thread.setDaemon(true);
        thread.start();
    }
}

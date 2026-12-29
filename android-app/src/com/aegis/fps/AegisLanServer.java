package com.aegis.fps;

import android.content.res.AssetManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

public class AegisLanServer {
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int DISCOVERY_PORT = 3006;

    private static class RemotePeer {
        JSONArray rooms;
        long updatedAt;
        RemotePeer(JSONArray rooms, long updatedAt) {
            this.rooms = rooms;
            this.updatedAt = updatedAt;
        }
    }

    private final int port;
    private final AssetManager assets;
    private final FpsLanManager fpsLan = new FpsLanManager();
    private final ExecutorService pool = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "AegisLan");
        t.setDaemon(true);
        return t;
    });
    private final ScheduledExecutorService beaconScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "AegisBeacon");
        t.setDaemon(true);
        return t;
    });
    private final Set<WsClient> clients = ConcurrentHashMap.newKeySet();
    private final ConcurrentHashMap<String, RemotePeer> remotePeers = new ConcurrentHashMap<>();
    private volatile ServerSocket serverSocket;
    private volatile DatagramSocket udpSocket;
    private volatile boolean running;

    public AegisLanServer(int port, AssetManager assets) {
        this.port = port;
        this.assets = assets;
    }

    public int getPort() {
        return serverSocket != null ? serverSocket.getLocalPort() : port;
    }

    public void start() throws IOException {
        if (running) return;
        ServerSocket ss = new ServerSocket();
        ss.setReuseAddress(true);
        ss.bind(new InetSocketAddress("0.0.0.0", port));
        this.serverSocket = ss;
        this.running = true;
        pool.execute(() -> {
            while (running) {
                try {
                    Socket sock = ss.accept();
                    sock.setTcpNoDelay(true);
                    pool.execute(() -> handleConnection(sock));
                } catch (IOException e) {
                    if (!running) break;
                }
            }
        });
        startDiscoveryBeacon();
    }

    private void startDiscoveryBeacon() {
        try {
            DatagramSocket ds = new DatagramSocket(null);
            ds.setReuseAddress(true);
            ds.setBroadcast(true);
            ds.bind(new InetSocketAddress(DISCOVERY_PORT));
            this.udpSocket = ds;

            pool.execute(() -> {
                byte[] buf = new byte[8192];
                while (running && !ds.isClosed()) {
                    try {
                        DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                        ds.receive(pkt);
                        String json = new String(pkt.getData(), 0, pkt.getLength(), StandardCharsets.UTF_8);
                        JSONObject data = new JSONObject(json);
                        if (!"aegis-fps".equals(data.optString("app"))) continue;
                        JSONArray rooms = data.optJSONArray("rooms");
                        if (rooms == null) continue;
                        String peerIp = data.optString("ip", "");
                        if (peerIp.isEmpty() && pkt.getAddress() != null) {
                            peerIp = pkt.getAddress().getHostAddress();
                        }
                        int peerPort = data.optInt("port", 3005);
                        int actualPort = getPort();
                        List<String> ownIps = getLanIPs();
                        if (ownIps.contains(peerIp) && peerPort == actualPort) continue;

                        String key = peerIp + ":" + peerPort;
                        if (rooms.length() == 0) {
                            remotePeers.remove(key);
                            continue;
                        }
                        JSONArray tagged = new JSONArray();
                        for (int i = 0; i < rooms.length(); i++) {
                            JSONObject r = new JSONObject(rooms.getJSONObject(i).toString());
                            r.put("hostIp", peerIp);
                            r.put("hostPort", peerPort);
                            r.put("wsUrl", "ws://" + peerIp + ":" + peerPort);
                            tagged.put(r);
                        }
                        remotePeers.put(key, new RemotePeer(tagged, System.currentTimeMillis()));
                    } catch (Exception ignored) {
                        if (!running) break;
                    }
                }
            });

            beaconScheduler.scheduleAtFixedRate(() -> {
                if (!running || ds.isClosed()) return;
                try {
                    List<String> ips = getLanIPs();
                    if (ips.isEmpty()) return;
                    String myIp = ips.get(0);
                    JSONObject payload = new JSONObject();
                    payload.put("app", "aegis-fps");
                    payload.put("ip", myIp);
                    payload.put("port", getPort());
                    payload.put("rooms", fpsLan.getPublicRoomsJson());
                    byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);

                    Set<String> targets = new HashSet<>();
                    targets.add("255.255.255.255");
                    for (String ip : ips) {
                        String[] p = ip.split("\\.");
                        if (p.length == 4) targets.add(p[0] + "." + p[1] + "." + p[2] + ".255");
                    }
                    for (String t : targets) {
                        try {
                            InetAddress addr = InetAddress.getByName(t);
                            ds.send(new DatagramPacket(bytes, bytes.length, addr, DISCOVERY_PORT));
                        } catch (Exception ignored) {}
                    }
                } catch (Exception ignored) {}
            }, 500, 1500, TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {}
    }

    private JSONArray getRemoteRoomsJson() {
        long now = System.currentTimeMillis();
        JSONArray out = new JSONArray();
        for (Map.Entry<String, RemotePeer> e : remotePeers.entrySet()) {
            RemotePeer peer = e.getValue();
            if (now - peer.updatedAt > 6500) {
                remotePeers.remove(e.getKey());
                continue;
            }
            for (int i = 0; i < peer.rooms.length(); i++) {
                JSONObject r = peer.rooms.optJSONObject(i);
                if (r != null) out.put(r);
            }
        }
        return out;
    }

    private JSONArray getAllVisibleRoomsJson() {
        JSONArray own = fpsLan.getPublicRoomsJson();
        JSONArray remote = getRemoteRoomsJson();
        JSONArray merged = new JSONArray();
        Set<String> seen = new HashSet<>();
        for (int i = 0; i < own.length(); i++) {
            JSONObject r = own.optJSONObject(i);
            if (r != null) {
                seen.add(r.optString("code"));
                merged.put(r);
            }
        }
        for (int i = 0; i < remote.length(); i++) {
            JSONObject r = remote.optJSONObject(i);
            if (r != null) {
                String code = r.optString("code");
                if (!code.isEmpty() && !seen.contains(code)) {
                    seen.add(code);
                    merged.put(r);
                }
            }
        }
        return merged;
    }

    public void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) {}
        try { if (udpSocket != null) udpSocket.close(); } catch (Exception ignored) {}
        beaconScheduler.shutdownNow();
        for (WsClient c : clients) c.close();
        clients.clear();
        remotePeers.clear();
        fpsLan.shutdown();
        pool.shutdownNow();
    }

    private void handleConnection(Socket socket) {
        try {
            InputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) {
                socket.close();
                return;
            }
            String[] parts = requestLine.split(" ");
            String rawPath = parts.length > 1 ? parts[1] : "/";
            int qIdx = rawPath.indexOf('?');
            String pathname = qIdx >= 0 ? rawPath.substring(0, qIdx) : rawPath;

            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    headers.put(
                            line.substring(0, colon).trim().toLowerCase(Locale.US),
                            line.substring(colon + 1).trim()
                    );
                }
            }

            String upgrade = headers.get("upgrade");
            if (upgrade != null && upgrade.equalsIgnoreCase("websocket")) {
                handleWebSocket(socket, in, out, headers);
                return;
            }

            if ("/api/info".equals(pathname)) {
                byte[] body = buildInfoJson().toString().getBytes(StandardCharsets.UTF_8);
                writeHttp(out, 200, "OK", "application/json; charset=utf-8", body, true);
                socket.close();
                return;
            }

            if ("/".equals(pathname)) pathname = "/index.html";
            String assetPath = "public" + pathname;
            try (InputStream assetIn = assets.open(assetPath)) {
                byte[] body = readAll(assetIn);
                String mime = getMimeType(pathname);
                writeHttp(out, 200, "OK", mime, body, false);
            } catch (IOException notFound) {
                try (InputStream fallback = assets.open("public/index.html")) {
                    byte[] body = readAll(fallback);
                    writeHttp(out, 200, "OK", "text/html; charset=utf-8", body, false);
                } catch (IOException e2) {
                    writeHttp(out, 404, "Not Found", "text/plain", "Not found".getBytes(StandardCharsets.UTF_8), false);
                }
            }
            socket.close();
        } catch (Exception ignored) {
            try { socket.close(); } catch (IOException ignored2) {}
        }
    }

    private JSONObject buildInfoJson() {
        JSONObject info = new JSONObject();
        try {
            List<String> ips = getLanIPs();
            int actualPort = getPort();
            String primaryIp = ips.isEmpty() ? "127.0.0.1" : ips.get(0);
            JSONArray lanUrls = new JSONArray();
            for (String ip : ips) lanUrls.put("http://" + ip + ":" + actualPort);
            info.put("app", "aegis-fps");
            info.put("port", actualPort);
            info.put("primaryUrl", "http://" + primaryIp + ":" + actualPort);
            info.put("lanUrls", lanUrls);
            info.put("fpsRooms", getAllVisibleRoomsJson());
            info.put("remoteRooms", getRemoteRoomsJson());
        } catch (Exception ignored) {}
        return info;
    }

    private void handleWebSocket(Socket socket, InputStream in, OutputStream out, Map<String, String> headers) throws Exception {
        String key = headers.get("sec-websocket-key");
        if (key == null) { socket.close(); return; }
        String acceptRaw = key + WS_GUID;
        byte[] sha1 = MessageDigest.getInstance("SHA-1").digest(acceptRaw.getBytes(StandardCharsets.UTF_8));
        String accept = android.util.Base64.encodeToString(sha1, android.util.Base64.NO_WRAP);

        String resp = "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        out.write(resp.getBytes(StandardCharsets.UTF_8));
        out.flush();

        WsClient client = new WsClient(socket, out);
        clients.add(client);

        try {
            JSONObject info = buildInfoJson();
            info.put("type", "lan_info");
            client.sendText(info.toString());

            while (running && !socket.isClosed()) {
                int b1 = in.read();
                if (b1 < 0) break;
                int b2 = in.read();
                if (b2 < 0) break;
                int opcode = b1 & 0x0F;
                boolean masked = (b2 & 0x80) != 0;
                long len = b2 & 0x7F;
                if (len == 126) {
                    len = ((in.read() & 0xFF) << 8) | (in.read() & 0xFF);
                } else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) len = (len << 8) | (in.read() & 0xFF);
                }
                if (opcode == 8) break; // close
                if (len > 4 * 1024 * 1024) break;
                byte[] mask = new byte[4];
                if (masked) readFully(in, mask);
                byte[] payload = new byte[(int) len];
                readFully(in, payload);
                if (masked) {
                    for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
                }
                if (opcode == 9) { // ping -> pong
                    client.sendPong(payload);
                } else if (opcode == 1) { // text
                    String text = new String(payload, StandardCharsets.UTF_8);
                    try {
                        JSONObject msg = new JSONObject(text);
                        String type = msg.optString("type", "");
                        if ("list_rooms".equals(type) || "fps_list".equals(type)) {
                            JSONObject li = buildInfoJson();
                            li.put("type", "lan_info");
                            client.sendText(li.toString());
                            JSONObject r = new JSONObject();
                            r.put("type", "fps_rooms");
                            r.put("rooms", getAllVisibleRoomsJson());
                            client.sendText(r.toString());
                        } else {
                            fpsLan.handleMessage(client, msg);
                        }
                    } catch (Exception ignored) {}
                }
            }
        } finally {
            clients.remove(client);
            fpsLan.disconnect(client);
            client.close();
        }
    }

    private static class WsClient implements FpsLanManager.ClientSession {
        private final Socket socket;
        private final OutputStream out;

        WsClient(Socket socket, OutputStream out) {
            this.socket = socket;
            this.out = out;
        }

        @Override
        public synchronized void sendText(String text) {
            try {
                byte[] data = text.getBytes(StandardCharsets.UTF_8);
                writeFrame(0x81, data);
            } catch (IOException ignored) {
                close();
            }
        }

        synchronized void sendPong(byte[] data) {
            try {
                writeFrame(0x8A, data);
            } catch (IOException ignored) {
                close();
            }
        }

        private void writeFrame(int header, byte[] data) throws IOException {
            if (socket.isClosed()) return;
            ByteArrayOutputStream buf = new ByteArrayOutputStream(data.length + 10);
            buf.write(header);
            if (data.length < 126) {
                buf.write(data.length);
            } else if (data.length < 65536) {
                buf.write(126);
                buf.write((data.length >> 8) & 0xFF);
                buf.write(data.length & 0xFF);
            } else {
                buf.write(127);
                long l = data.length;
                for (int i = 7; i >= 0; i--) buf.write((int) ((l >> (8 * i)) & 0xFF));
            }
            buf.write(data);
            out.write(buf.toByteArray());
            out.flush();
        }

        void close() {
            try { socket.close(); } catch (IOException ignored) {}
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream sb = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') sb.write(c);
        }
        if (c == -1 && sb.size() == 0) return null;
        return sb.toString("UTF-8");
    }

    private static void readFully(InputStream in, byte[] buf) throws IOException {
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n < 0) throw new IOException("EOF");
            off += n;
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] tmp = new byte[16384];
        int n;
        while ((n = in.read(tmp)) != -1) out.write(tmp, 0, n);
        return out.toByteArray();
    }

    private static void writeHttp(OutputStream out, int code, String msg, String mime, byte[] body, boolean cors) throws IOException {
        StringBuilder h = new StringBuilder();
        h.append("HTTP/1.1 ").append(code).append(" ").append(msg).append("\r\n");
        h.append("Content-Type: ").append(mime).append("\r\n");
        h.append("Content-Length: ").append(body.length).append("\r\n");
        h.append("Cache-Control: no-store\r\n");
        if (cors) h.append("Access-Control-Allow-Origin: *\r\n");
        h.append("Connection: close\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    private static String getMimeType(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".json")) return "application/json; charset=utf-8";
        if (p.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".glb")) return "model/gltf-binary";
        return "application/octet-stream";
    }

    public static List<String> getLanIPs() {
        List<String> ips = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface ni = ifaces.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        ips.add(addr.getHostAddress());
                    }
                }
            }
        } catch (Exception ignored) {}
        return ips;
    }
}

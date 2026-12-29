package com.aegis.fps;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public class FpsLanManager {
    private static final String ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final int MAX_PLAYERS = 8;
    private static final long RECONNECT_GRACE_MS = 30000;
    private static final long RESPAWN_MS = 10000;
    private static final int[] SPREAD_ORDER = {0, 4, 2, 6, 1, 5, 3, 7};
    private static final Set<String> VALID_MAPS = new HashSet<>(Arrays.asList("meadow", "guardian", "guardian_full", "haven", "arena", "blockout"));

    public interface ClientSession {
        void sendText(String json);
    }

    private static class FpsPlayer {
        String id;
        ClientSession ws; // null while the player is disconnected
        final String token = UUID.randomUUID().toString();
        ScheduledFuture<?> dropTimer;
        ScheduledFuture<?> respawnTimer;
        String name;
        int colorIdx;
        int spawnIdx;
        int kills;
        int deaths;
        int hp = 100;
        int maxHp = 100;
        boolean alive = true;
        boolean out = false; // died in a way only the player's own game knows: falling, or co-op enemies
        long lastHitAt = 0;
    }

    private static class FpsRoom {
        String code;
        String hostId;
        String mode = "pvp";
        String map = "meadow";
        boolean started = false;
        Map<String, FpsPlayer> players = new LinkedHashMap<>();
    }

    private static class ClientRef {
        String code;
        String playerId;
        ClientRef(String code, String playerId) {
            this.code = code;
            this.playerId = playerId;
        }
    }

    private final Map<String, FpsRoom> rooms = new LinkedHashMap<>();
    private final Map<ClientSession, ClientRef> clientRoom = new LinkedHashMap<>();
    private final AtomicInteger nextPlayerId = new AtomicInteger(1);
    private final Random random = new Random();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "AegisRespawn");
        t.setDaemon(true);
        return t;
    });

    public synchronized void shutdown() {
        scheduler.shutdownNow();
        rooms.clear();
        clientRoom.clear();
    }

    private String makeCode() {
        for (int attempt = 0; attempt < 40; attempt++) {
            StringBuilder sb = new StringBuilder(4);
            for (int i = 0; i < 4; i++) {
                sb.append(ROOM_CHARS.charAt(random.nextInt(ROOM_CHARS.length())));
            }
            String c = sb.toString();
            if (!rooms.containsKey(c)) return c;
        }
        return String.valueOf(1000 + random.nextInt(9000));
    }

    private String cleanName(String raw, String fallback) {
        if (raw == null) return fallback;
        String s = raw.trim();
        if (s.length() > 18) s = s.substring(0, 18);
        return s.isEmpty() ? fallback : s;
    }

    private String cleanMap(String raw) {
        return VALID_MAPS.contains(raw) ? raw : "meadow";
    }

    public synchronized JSONArray getPublicRoomsJson() {
        JSONArray arr = new JSONArray();
        try {
            for (FpsRoom r : rooms.values()) {
                FpsPlayer host = r.players.get(r.hostId);
                JSONObject o = new JSONObject();
                o.put("code", r.code);
                o.put("mode", r.mode);
                o.put("map", r.map);
                o.put("started", r.started);
                o.put("playerCount", r.players.size());
                o.put("maxPlayers", MAX_PLAYERS);
                o.put("hostName", host != null ? host.name : "مضيف");
                arr.put(o);
            }
        } catch (Exception ignored) {}
        return arr;
    }

    private JSONObject serializeRoom(FpsRoom room) {
        JSONObject o = new JSONObject();
        try {
            o.put("code", room.code);
            o.put("hostId", room.hostId);
            o.put("mode", room.mode);
            o.put("map", room.map);
            o.put("started", room.started);
            o.put("maxPlayers", MAX_PLAYERS);
            JSONArray players = new JSONArray();
            for (FpsPlayer p : room.players.values()) {
                JSONObject po = new JSONObject();
                po.put("id", p.id);
                po.put("name", p.name);
                po.put("colorIdx", p.colorIdx);
                po.put("spawnIdx", p.spawnIdx);
                po.put("kills", p.kills);
                po.put("deaths", p.deaths);
                po.put("hp", p.hp);
                po.put("maxHp", p.maxHp);
                po.put("alive", inPlay(p));
                players.put(po);
            }
            o.put("players", players);
        } catch (Exception ignored) {}
        return o;
    }

    // Dead by any cause, or connection lost: other players must not see a body standing there
    private static boolean inPlay(FpsPlayer p) {
        return p.alive && !p.out && p.ws != null;
    }

    private void send(ClientSession ws, JSONObject payload) {
        if (ws != null) ws.sendText(payload.toString());
    }

    private void broadcast(FpsRoom room, JSONObject payload, ClientSession exclude) {
        String txt = payload.toString();
        for (FpsPlayer p : room.players.values()) {
            if (p.ws != null && p.ws != exclude) {
                p.ws.sendText(txt);
            }
        }
    }

    public synchronized boolean handleMessage(ClientSession ws, JSONObject msg) {
        String type = msg.optString("type", "");
        if (!type.startsWith("fps_")) return false;
        try {
            switch (type) {
                case "fps_list": {
                    JSONObject res = new JSONObject();
                    res.put("type", "fps_rooms");
                    res.put("rooms", getPublicRoomsJson());
                    send(ws, res);
                    return true;
                }
                case "fps_create": {
                    leave(ws);
                    String code = makeCode();
                    int num = nextPlayerId.getAndIncrement();
                    String playerId = "p" + num;
                    FpsRoom room = new FpsRoom();
                    room.code = code;
                    room.hostId = playerId;
                    room.mode = "coop".equals(msg.optString("mode")) ? "coop" : "pvp";
                    room.map = cleanMap(msg.optString("map"));
                    FpsPlayer p = new FpsPlayer();
                    p.id = playerId;
                    p.ws = ws;
                    p.name = cleanName(msg.optString("name"), "مقاتل " + num);
                    p.colorIdx = 0;
                    p.spawnIdx = 0;
                    room.players.put(playerId, p);
                    rooms.put(code, room);
                    clientRoom.put(ws, new ClientRef(code, playerId));
                    JSONObject res = new JSONObject();
                    res.put("type", "fps_joined");
                    res.put("playerId", playerId);
                    res.put("token", p.token);
                    res.put("room", serializeRoom(room));
                    send(ws, res);
                    return true;
                }
                case "fps_join": {
                    String code = msg.optString("code", "").toUpperCase().replaceAll("[^A-Z0-9]", "");
                    if (code.length() > 6) code = code.substring(0, 6);
                    FpsRoom room = rooms.get(code);
                    if (room == null) {
                        JSONObject err = new JSONObject();
                        err.put("type", "fps_error");
                        err.put("message", "الغرفة غير موجودة أو انتهت");
                        send(ws, err);
                        return true;
                    }
                    if (room.players.size() >= MAX_PLAYERS) {
                        JSONObject err = new JSONObject();
                        err.put("type", "fps_error");
                        err.put("message", "الغرفة ممتلئة");
                        send(ws, err);
                        return true;
                    }
                    leave(ws);
                    int num = nextPlayerId.getAndIncrement();
                    String playerId = "p" + num;
                    Set<Integer> usedColors = new HashSet<>();
                    for (FpsPlayer ex : room.players.values()) usedColors.add(ex.colorIdx);
                    int colorIdx = 0;
                    while (usedColors.contains(colorIdx) && colorIdx < 8) colorIdx++;
                    FpsPlayer p = new FpsPlayer();
                    p.id = playerId;
                    p.ws = ws;
                    p.name = cleanName(msg.optString("name"), "مقاتل " + (room.players.size() + 1));
                    p.colorIdx = colorIdx;
                    p.spawnIdx = SPREAD_ORDER[room.players.size() % SPREAD_ORDER.length];
                    room.players.put(playerId, p);
                    clientRoom.put(ws, new ClientRef(code, playerId));
                    JSONObject ser = serializeRoom(room);
                    JSONObject joined = new JSONObject();
                    joined.put("type", "fps_joined");
                    joined.put("playerId", playerId);
                    joined.put("token", p.token);
                    joined.put("room", ser);
                    send(ws, joined);

                    JSONObject state = new JSONObject();
                    state.put("type", "fps_room_state");
                    state.put("room", ser);
                    state.put("event", "joined");
                    state.put("eventPlayer", p.name);
                    broadcast(room, state, ws);

                    if (room.started) {
                        JSONObject start = new JSONObject();
                        start.put("type", "fps_match_start");
                        start.put("room", ser);
                        send(ws, start);
                    }
                    return true;
                }
                case "fps_room_sync": {
                    ClientRef ref = clientRoom.get(ws);
                    FpsRoom room = ref != null ? rooms.get(ref.code) : null;
                    if (room == null) sendRoomEnded(ws);
                    else sendRoomState(ws, room);
                    return true;
                }
                case "fps_rejoin": {
                    FpsRoom room = rooms.get(msg.optString("code", ""));
                    FpsPlayer p = room != null ? room.players.get(msg.optString("playerId", "")) : null;
                    if (p == null || !p.token.equals(msg.optString("token", ""))) {
                        sendRoomEnded(ws);
                        return true;
                    }
                    if (p.ws != ws) {
                        leave(ws);
                        cancelDrop(p);
                        if (p.ws != null) clientRoom.remove(p.ws); // old socket not yet seen as closed
                        p.ws = ws;
                        clientRoom.put(ws, new ClientRef(room.code, p.id));
                    }
                    broadcastRoomState(room);
                    return true;
                }
                case "fps_settings": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null || !room.hostId.equals(ref.playerId)) return true;
                    String m = msg.optString("mode", "");
                    if ("pvp".equals(m) || "coop".equals(m)) room.mode = m;
                    boolean mapChanged = false;
                    String mp = msg.optString("map", "");
                    if (VALID_MAPS.contains(mp) && !mp.equals(room.map)) {
                        room.map = mp;
                        mapChanged = true;
                        for (FpsPlayer pl : room.players.values()) {
                            pl.hp = pl.maxHp;
                            pl.alive = true;
                            pl.lastHitAt = 0;
                        }
                    }
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_room_state");
                    out.put("room", serializeRoom(room));
                    out.put("mapChanged", mapChanged);
                    broadcast(room, out, null);
                    return true;
                }
                case "fps_start": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null || !room.hostId.equals(ref.playerId)) return true;
                    room.started = true;
                    int idx = 0;
                    for (FpsPlayer p : room.players.values()) {
                        p.hp = p.maxHp;
                        p.alive = true;
                        p.out = false;
                        p.kills = 0;
                        p.deaths = 0;
                        p.spawnIdx = SPREAD_ORDER[idx++ % SPREAD_ORDER.length];
                    }
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_match_start");
                    out.put("room", serializeRoom(room));
                    broadcast(room, out, null);
                    return true;
                }
                case "fps_return_lobby": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null || !room.hostId.equals(ref.playerId)) return true;
                    room.started = false;
                    for (FpsPlayer p : room.players.values()) {
                        p.hp = p.maxHp;
                        p.alive = true;
                        p.lastHitAt = 0;
                    }
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_return_lobby");
                    out.put("room", serializeRoom(room));
                    broadcast(room, out, null);
                    return true;
                }
                case "fps_state": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null) return true;
                    FpsPlayer p = room.players.get(ref.playerId);
                    if (p == null || !p.alive) return true;
                    long now = System.currentTimeMillis();
                    if (msg.has("hp") && p.alive && (now - p.lastHitAt >= 400)) {
                        int hp = msg.optInt("hp", p.hp);
                        p.hp = Math.max(0, Math.min(p.maxHp, hp));
                    }
                    p.out = !msg.optBoolean("alive", true);
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_state");
                    if (msg.has("t")) out.put("t", msg.optDouble("t", 0));
                    out.put("id", ref.playerId);
                    out.put("x", msg.optDouble("x", 0));
                    out.put("y", msg.optDouble("y", 0));
                    out.put("z", msg.optDouble("z", 0));
                    out.put("yaw", msg.optDouble("yaw", 0));
                    out.put("pitch", msg.optDouble("pitch", 0));
                    out.put("speed", msg.optDouble("speed", 0));
                    out.put("walkPhase", msg.optDouble("walkPhase", 0));
                    out.put("onGround", msg.optBoolean("onGround", true));
                    out.put("weaponIdx", msg.optInt("weaponIdx", 0));
                    out.put("hp", p.hp);
                    out.put("maxHp", p.maxHp);
                    out.put("alive", inPlay(p));
                    out.put("recharging", msg.optBoolean("recharging", false));
                    out.put("aiming", msg.optBoolean("aiming", false));
                    out.put("shooting", msg.optBoolean("shooting", false));
                    broadcast(room, out, ws);
                    return true;
                }
                case "fps_shoot": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null) return true;
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_shoot");
                    out.put("id", ref.playerId);
                    out.put("weaponIdx", msg.optInt("weaponIdx", 0));
                    out.put("ox", msg.optDouble("ox", 0));
                    out.put("oy", msg.optDouble("oy", 0));
                    out.put("oz", msg.optDouble("oz", 0));
                    out.put("tx", msg.optDouble("tx", 0));
                    out.put("ty", msg.optDouble("ty", 0));
                    out.put("tz", msg.optDouble("tz", 0));
                    broadcast(room, out, ws);
                    return true;
                }
                case "fps_hit": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null || !room.started || !"pvp".equals(room.mode)) return true;
                    FpsPlayer attacker = room.players.get(ref.playerId);
                    FpsPlayer target = room.players.get(msg.optString("targetId", ""));
                    if (attacker == null || target == null || attacker.id.equals(target.id) || !attacker.alive || !target.alive) return true;
                    int dmg = Math.max(1, Math.min(120, msg.optInt("dmg", 15)));
                    boolean isHead = msg.optBoolean("isHead", false);
                    target.hp = Math.max(0, target.hp - dmg);
                    target.lastHitAt = System.currentTimeMillis();

                    JSONObject dmgMsg = new JSONObject();
                    dmgMsg.put("type", "fps_damage");
                    dmgMsg.put("fromId", attacker.id);
                    dmgMsg.put("fromName", attacker.name);
                    dmgMsg.put("dmg", dmg);
                    dmgMsg.put("hp", target.hp);
                    dmgMsg.put("isHead", isHead);
                    send(target.ws, dmgMsg);

                    JSONObject hpMsg = new JSONObject();
                    hpMsg.put("type", "fps_hp_update");
                    hpMsg.put("playerId", target.id);
                    hpMsg.put("hp", target.hp);
                    hpMsg.put("maxHp", target.maxHp);
                    broadcast(room, hpMsg, null);

                    if (target.hp <= 0) kill(room, target, attacker, isHead);
                    return true;
                }
                case "fps_self_kill": { // fell out of the map
                    ClientRef ref = clientRoom.get(ws);
                    FpsRoom room = ref != null ? rooms.get(ref.code) : null;
                    FpsPlayer p = room != null ? room.players.get(ref.playerId) : null;
                    if (p != null && p.alive && room.started && "pvp".equals(room.mode)) kill(room, p, null, false);
                    return true;
                }
                case "fps_coop_event": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null || !"coop".equals(room.mode)) return true;
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_coop_event");
                    out.put("fromId", ref.playerId);
                    out.put("event", msg.opt("event"));
                    out.put("data", msg.opt("data"));
                    broadcast(room, out, ws);
                    return true;
                }
                case "fps_close": {
                    ClientRef ref = clientRoom.get(ws);
                    if (ref == null) return true;
                    FpsRoom room = rooms.get(ref.code);
                    if (room == null) return true;
                    if (!room.hostId.equals(ref.playerId)) {
                        leave(ws);
                        return true;
                    }
                    FpsPlayer host = room.players.get(ref.playerId);
                    JSONObject out = new JSONObject();
                    out.put("type", "fps_room_closed");
                    out.put("code", room.code);
                    out.put("reason", host != null ? "أغلق المضيف (" + host.name + ") الغرفة" : "تم إغلاق الغرفة");
                    broadcast(room, out, null);
                    for (FpsPlayer pl : room.players.values()) {
                        cancelDrop(pl);
                        if (pl.ws != null) clientRoom.remove(pl.ws);
                    }
                    rooms.remove(room.code);
                    return true;
                }
                case "fps_leave":
                    leave(ws);
                    return true;
                default:
                    return false;
            }
        } catch (Exception ignored) {
            return true;
        }
    }

    private void kill(FpsRoom room, FpsPlayer target, FpsPlayer attacker, boolean isHead) throws JSONException {
        target.hp = 0;
        target.alive = false;
        target.deaths += 1;
        if (attacker != null) attacker.kills += 1;
        JSONObject out = new JSONObject();
        out.put("type", "fps_kill");
        out.put("killerId", attacker != null ? attacker.id : JSONObject.NULL);
        out.put("killerName", attacker != null ? attacker.name : "");
        out.put("victimId", target.id);
        out.put("victimName", target.name);
        out.put("isHead", isHead);
        out.put("room", serializeRoom(room));
        broadcast(room, out, null);
        if (target.respawnTimer != null) target.respawnTimer.cancel(false);
        target.respawnTimer = scheduler.schedule(() -> respawnPlayer(room, target), RESPAWN_MS, TimeUnit.MILLISECONDS);
    }

    private synchronized void respawnPlayer(FpsRoom room, FpsPlayer target) {
        // Nothing to do if they left, or a new match already brought them back
        if (rooms.get(room.code) != room || room.players.get(target.id) != target || target.alive) return;
        target.hp = target.maxHp;
        target.alive = true;
        target.out = false;
        target.lastHitAt = 0;

        Set<Integer> occupied = new HashSet<>();
        for (FpsPlayer other : room.players.values()) {
            if (other != target && other.alive) occupied.add(other.spawnIdx % 8);
        }
        List<Integer> free = new ArrayList<>();
        for (int i = 0; i < 8; i++) if (!occupied.contains(i)) free.add(i);
        int spawnIdx = !free.isEmpty() ? free.get(random.nextInt(free.size())) : random.nextInt(8);
        target.spawnIdx = spawnIdx;

        try {
            JSONObject out = new JSONObject();
            out.put("type", "fps_respawn");
            out.put("playerId", target.id);
            out.put("spawnIdx", spawnIdx);
            out.put("hp", target.hp);
            broadcast(room, out, null);
        } catch (Exception ignored) {}
    }

    private void sendRoomState(ClientSession ws, FpsRoom room) throws JSONException {
        JSONObject res = new JSONObject();
        res.put("type", "fps_room_state");
        res.put("room", serializeRoom(room));
        send(ws, res);
    }

    private void broadcastRoomState(FpsRoom room) {
        try {
            JSONObject res = new JSONObject();
            res.put("type", "fps_room_state");
            res.put("room", serializeRoom(room));
            broadcast(room, res, null);
        } catch (JSONException ignored) {}
    }

    private void sendRoomEnded(ClientSession ws) throws JSONException {
        JSONObject res = new JSONObject();
        res.put("type", "fps_room_closed");
        res.put("reason", "انتهت الغرفة");
        send(ws, res);
    }

    private static void cancelDrop(FpsPlayer p) {
        if (p.dropTimer != null) p.dropTimer.cancel(false);
        p.dropTimer = null;
    }

    // Socket dropped (screen lock, app switch, Wi-Fi blip): keep the seat for a while.
    public synchronized void disconnect(ClientSession ws) {
        ClientRef ref = clientRoom.remove(ws);
        if (ref == null) return;
        FpsRoom room = rooms.get(ref.code);
        FpsPlayer p = room != null ? room.players.get(ref.playerId) : null;
        if (p == null || p.ws != ws) return;
        p.ws = null;
        broadcastRoomState(room);
        p.dropTimer = scheduler.schedule(() -> dropIfStillGone(ref.code, p), RECONNECT_GRACE_MS, TimeUnit.MILLISECONDS);
    }

    private synchronized void dropIfStillGone(String code, FpsPlayer p) {
        // The player may have rejoined while this task was waiting for the lock
        if (p.ws == null) remove(code, p.id);
    }

    // Deliberate leave.
    public synchronized void leave(ClientSession ws) {
        ClientRef ref = clientRoom.remove(ws);
        if (ref != null) remove(ref.code, ref.playerId);
    }

    private void remove(String code, String playerId) {
        FpsRoom room = rooms.get(code);
        FpsPlayer leaving = room != null ? room.players.remove(playerId) : null;
        if (leaving == null) return;
        cancelDrop(leaving);
        if (room.players.isEmpty()) {
            rooms.remove(code);
            return;
        }
        // If the host left, hand the room to another player instead of closing it
        boolean hostChanged = room.hostId.equals(playerId);
        if (hostChanged) {
            FpsPlayer next = null;
            for (FpsPlayer pl : room.players.values()) {
                if (next == null || (next.ws == null && pl.ws != null)) next = pl;
            }
            room.hostId = next.id;
        }
        try {
            JSONObject out = new JSONObject();
            out.put("type", "fps_player_left");
            out.put("playerId", playerId);
            out.put("leftName", leaving.name);
            out.put("hostChanged", hostChanged);
            out.put("newHostId", room.hostId);
            out.put("newHostName", hostChanged ? room.players.get(room.hostId).name : "");
            out.put("event", "left");
            out.put("room", serializeRoom(room));
            broadcast(room, out, null);
        } catch (Exception ignored) {}
    }
}

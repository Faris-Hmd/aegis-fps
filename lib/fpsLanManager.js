/**
 * Lightweight LAN Party room & real-time sync manager for Aegis FPS (/fps/).
 * Supports both PvP Deathmatch and Co-op Survival Waves over LAN WebSockets.
 */

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 8;
const RECONNECT_GRACE_MS = 30000;
const RESPAWN_MS = 10000;
const makeToken = () => require('crypto').randomBytes(12).toString('hex');

function makeCode(existing) {
  for (let attempt = 0; attempt < 40; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!existing.has(code)) return code;
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}

function cleanName(raw, fallback) {
  const s = String(raw || '').trim().slice(0, 18);
  return s || fallback;
}

class FpsLanManager {
  constructor() {
    this.rooms = new Map(); // code -> room
    this.clientRoom = new Map(); // ws -> { code, playerId }
    this.nextPlayerId = 1;
  }

  getPublicRooms() {
    const out = [];
    for (const r of this.rooms.values()) {
      const host = r.players.get(r.hostId);
      out.push({
        code: r.code,
        mode: r.mode,
        map: r.map,
        started: r.started,
        playerCount: r.players.size,
        maxPlayers: MAX_PLAYERS,
        hostName: host ? host.name : 'Host'
      });
    }
    return out;
  }

  _serializeRoom(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      mode: room.mode,
      map: room.map,
      started: room.started,
      maxPlayers: MAX_PLAYERS,
      players: Array.from(room.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        colorIdx: p.colorIdx,
        spawnIdx: p.spawnIdx,
        kills: p.kills,
        deaths: p.deaths,
        hp: p.hp,
        maxHp: p.maxHp,
        alive: this._inPlay(p)
      }))
    };
  }

  // Dead by any cause, or connection lost: other players must not see a body standing there
  _inPlay(p) {
    return p.alive && !p.out && Boolean(p.ws);
  }

  _broadcast(room, payload, excludeWs = null) {
    for (const p of room.players.values()) {
      if (!p.ws || p.ws === excludeWs) continue;
      try {
        p.ws.sendJSON(payload);
      } catch (_) {}
    }
  }

  _send(ws, payload) {
    try {
      ws.sendJSON(payload);
    } catch (_) {}
  }

  handleMessage(ws, msg) {
    switch (msg.type) {
      case 'fps_list':
        this._send(ws, { type: 'fps_rooms', rooms: this.getPublicRooms() });
        return true;

      case 'fps_create': {
        this.leave(ws);
        const code = makeCode(this.rooms);
        const playerId = `p${this.nextPlayerId++}`;
        const name = cleanName(msg.name, `جندي ${this.nextPlayerId - 1}`);
        const mode = msg.mode === 'coop' ? 'coop' : 'pvp';
        const map = ['meadow', 'guardian', 'guardian_full', 'guardian_h3', 'haven', 'arena', 'blockout'].includes(msg.map) ? msg.map : 'meadow';
        const room = {
          code,
          hostId: playerId,
          mode,
          map,
          started: false,
          players: new Map()
        };
        room.players.set(playerId, {
          id: playerId,
          ws,
          token: makeToken(),
          name,
          colorIdx: 0,
          spawnIdx: 0,
          kills: 0,
          deaths: 0,
          hp: 100,
          maxHp: 100,
          alive: true,
          lastHitAt: 0
        });
        this.rooms.set(code, room);
        this.clientRoom.set(ws, { code, playerId });
        this._send(ws, {
          type: 'fps_joined',
          playerId,
          token: room.players.get(playerId).token,
          room: this._serializeRoom(room)
        });
        return true;
      }

      case 'fps_join_or_create': {
        const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        if (!code) return true;
        this.leave(ws);
        let room = this.rooms.get(code);
        const mode = msg.mode === 'coop' ? 'coop' : 'pvp';
        const map = ['meadow', 'guardian', 'guardian_full', 'guardian_h3', 'haven', 'arena', 'blockout'].includes(msg.map) ? msg.map : 'meadow';
        const playerId = `p${this.nextPlayerId++}`;
        const name = cleanName(msg.name, `جندي ${this.nextPlayerId - 1}`);
        let mapChanged = false;
        if (!room) {
          room = { code, hostId: playerId, mode, map, started: true, players: new Map() };
          this.rooms.set(code, room);
        } else if (msg.isHost) {
          room.hostId = playerId;
          if (room.map !== map) mapChanged = true;
          room.map = map;
          room.mode = mode;
          room.started = true;
          if (mapChanged) {
            for (const existing of room.players.values()) {
              existing.hp = existing.maxHp;
              existing.alive = true;
              existing.lastHitAt = 0;
            }
          }
        }
        const usedColors = new Set(Array.from(room.players.values()).map((p) => p.colorIdx));
        let colorIdx = 0;
        while (usedColors.has(colorIdx) && colorIdx < 8) colorIdx++;
        const usedSpawns = new Set(Array.from(room.players.values()).map((p) => p.spawnIdx));
        let spawnIdx = (typeof msg.spawnIdx === 'number' && !usedSpawns.has(msg.spawnIdx)) ? msg.spawnIdx : 0;
        while (usedSpawns.has(spawnIdx) && spawnIdx < 8) spawnIdx++;
        room.players.set(playerId, {
          id: playerId,
          ws,
          token: makeToken(),
          name,
          colorIdx,
          spawnIdx,
          kills: 0,
          deaths: 0,
          hp: 100,
          maxHp: 100,
          alive: true,
          lastHitAt: 0
        });
        this.clientRoom.set(ws, { code, playerId });
        const serialized = this._serializeRoom(room);
        this._send(ws, { type: 'fps_joined', playerId, token: room.players.get(playerId).token, room: serialized });
        this._broadcast(room, {
          type: 'fps_room_state',
          room: serialized,
          mapChanged,
          event: 'joined',
          eventPlayer: name
        }, ws);
        this._send(ws, { type: 'fps_match_start', room: serialized });
        return true;
      }

      case 'fps_room_sync': {
        const ref = this.clientRoom.get(ws);
        const room = ref && this.rooms.get(ref.code);
        if (!room) {
          this._send(ws, { type: 'fps_room_closed', reason: 'انتهت الغرفة' });
          return true;
        }
        this._send(ws, { type: 'fps_room_state', room: this._serializeRoom(room) });
        return true;
      }

      case 'fps_rejoin': {
        const room = this.rooms.get(String(msg.code || ''));
        const p = room && room.players.get(String(msg.playerId || ''));
        if (!p || p.token !== msg.token) {
          this._send(ws, { type: 'fps_room_closed', reason: 'انتهت الغرفة' });
          return true;
        }
        this.leave(ws);
        clearTimeout(p.dropTimer);
        if (p.ws) this.clientRoom.delete(p.ws); // old socket not yet seen as closed
        p.ws = ws;
        this.clientRoom.set(ws, { code: room.code, playerId: p.id });
        this._broadcast(room, { type: 'fps_room_state', room: this._serializeRoom(room) });
        return true;
      }

      case 'fps_join': {
        const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
        const room = this.rooms.get(code);
        if (!room) {
          this._send(ws, { type: 'fps_error', message: 'الغرفة غير موجودة أو انتهت' });
          return true;
        }
        if (room.players.size >= MAX_PLAYERS) {
          this._send(ws, { type: 'fps_error', message: 'الغرفة ممتلئة (8 لاعبين كحد أقصى)' });
          return true;
        }
        this.leave(ws);
        const playerId = `p${this.nextPlayerId++}`;
        const usedColors = new Set(Array.from(room.players.values()).map((p) => p.colorIdx));
        let colorIdx = 0;
        while (usedColors.has(colorIdx) && colorIdx < 8) colorIdx++;
        const spawnIdx = room.players.size % 8;
        const name = cleanName(msg.name, `جندي ${room.players.size + 1}`);
        room.players.set(playerId, {
          id: playerId,
          ws,
          token: makeToken(),
          name,
          colorIdx,
          spawnIdx,
          kills: 0,
          deaths: 0,
          hp: 100,
          maxHp: 100,
          alive: true,
          lastHitAt: 0
        });
        this.clientRoom.set(ws, { code, playerId });
        const serialized = this._serializeRoom(room);
        this._send(ws, {
          type: 'fps_joined',
          playerId,
          token: room.players.get(playerId).token,
          room: serialized
        });
        this._broadcast(room, {
          type: 'fps_room_state',
          room: serialized,
          event: 'joined',
          eventPlayer: name
        }, ws);
        if (room.started) {
          this._send(ws, { type: 'fps_match_start', room: serialized });
        }
        return true;
      }

      case 'fps_settings': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room || room.hostId !== ref.playerId) return true;
        if (msg.mode === 'pvp' || msg.mode === 'coop') room.mode = msg.mode;
        let mapChanged = false;
        if (['meadow', 'guardian', 'guardian_full', 'guardian_h3', 'haven', 'arena', 'blockout'].includes(msg.map) && msg.map !== room.map) {
          room.map = msg.map;
          mapChanged = true;
          for (const pl of room.players.values()) {
            pl.hp = pl.maxHp;
            pl.alive = true;
            pl.lastHitAt = 0;
          }
        }
        this._broadcast(room, { type: 'fps_room_state', room: this._serializeRoom(room), mapChanged });
        return true;
      }

      case 'fps_start': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room || room.hostId !== ref.playerId) return true;
        room.started = true;
        const spreadOrder = [0, 4, 2, 6, 1, 5, 3, 7];
        let idx = 0;
        for (const p of room.players.values()) {
          p.hp = p.maxHp;
          p.alive = true;
          p.out = false;
          p.kills = 0;
          p.deaths = 0;
          p.spawnIdx = spreadOrder[idx++ % spreadOrder.length];
        }
        this._broadcast(room, { type: 'fps_match_start', room: this._serializeRoom(room) });
        return true;
      }

      case 'fps_return_lobby': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room || room.hostId !== ref.playerId) return true;
        room.started = false;
        for (const p of room.players.values()) {
          p.hp = p.maxHp;
          p.alive = true;
          p.lastHitAt = 0;
        }
        this._broadcast(room, {
          type: 'fps_return_lobby',
          room: this._serializeRoom(room)
        });
        return true;
      }

      case 'fps_state': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room) return true;
        const p = room.players.get(ref.playerId);
        if (!p) return true;
        // Never accept movement or self-resurrection packets from a dead player!
        if (!p.alive) return true;
        const nx = Number.isFinite(msg.x) ? msg.x : undefined;
        const ny = Number.isFinite(msg.y) ? msg.y : undefined;
        const nz = Number.isFinite(msg.z) ? msg.z : undefined;
        const nyaw = Number.isFinite(msg.yaw) ? msg.yaw : 0;
        const npitch = Number.isFinite(msg.pitch) ? msg.pitch : 0;
        const nspeed = Number.isFinite(msg.speed) ? Math.max(0, Math.min(25, msg.speed)) : 0;
        const nwalk = Number.isFinite(msg.walkPhase) ? msg.walkPhase : 0;
        if (nx === undefined || ny === undefined || nz === undefined) return true;
        if (typeof msg.hp === 'number' && Number.isFinite(msg.hp) && (Date.now() - (p.lastHitAt || 0) >= 400)) {
          p.hp = Math.max(0, Math.min(p.maxHp, msg.hp));
        }
        // p.alive is server-authoritative (only fps_hit/fps_respawn/fps_start change it).
        // p.out covers deaths only the player's own game knows about: falling, or co-op enemies.
        p.out = msg.alive === false;
        this._broadcast(room, {
          type: 'fps_state',
          t: Number.isFinite(msg.t) ? msg.t : undefined,
          id: ref.playerId,
          x: nx,
          y: ny,
          z: nz,
          yaw: nyaw,
          pitch: npitch,
          speed: nspeed,
          walkPhase: nwalk,
          onGround: msg.onGround !== false,
          weaponIdx: Number.isFinite(msg.weaponIdx) ? Math.max(0, Math.min(2, msg.weaponIdx | 0)) : 0,
          hp: p.hp,
          maxHp: p.maxHp,
          alive: this._inPlay(p),
          recharging: Boolean(msg.recharging),
          aiming: Boolean(msg.aiming),
          shooting: Boolean(msg.shooting)
        }, ws);
        return true;
      }

      case 'fps_shoot': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room || !room.started) return true;
        const shooter = room.players.get(ref.playerId);
        if (!shooter || !shooter.alive) return true;
        this._broadcast(room, {
          type: 'fps_shoot',
          id: ref.playerId,
          weaponIdx: msg.weaponIdx,
          ox: msg.ox, oy: msg.oy, oz: msg.oz,
          tx: msg.tx, ty: msg.ty, tz: msg.tz
        }, ws);
        return true;
      }

      case 'fps_hit': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room || !room.started || room.mode !== 'pvp') return true;
        const attacker = room.players.get(ref.playerId);
        const target = room.players.get(String(msg.targetId || ''));
        if (!attacker || !target || attacker.id === target.id || !attacker.alive || !target.alive) return true;
        const dmg = Math.max(1, Math.min(120, Number(msg.dmg) || 15));
        target.hp = Math.max(0, target.hp - dmg);
        target.lastHitAt = Date.now();
        this._send(target.ws, {
          type: 'fps_damage',
          fromId: attacker.id,
          fromName: attacker.name,
          dmg,
          hp: target.hp,
          isHead: Boolean(msg.isHead)
        });
        this._broadcast(room, {
          type: 'fps_hp_update',
          playerId: target.id,
          hp: target.hp,
          maxHp: target.maxHp
        });
        if (target.hp <= 0) this._kill(room, target, attacker, Boolean(msg.isHead));
        return true;
      }

      // Fell out of the map
      case 'fps_self_kill': {
        const ref = this.clientRoom.get(ws);
        const room = ref && this.rooms.get(ref.code);
        const p = room && room.players.get(ref.playerId);
        if (p && p.alive && room.started && room.mode === 'pvp') this._kill(room, p, null, false);
        return true;
      }

      case 'fps_coop_event': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room || room.mode !== 'coop') return true;
        this._broadcast(room, {
          type: 'fps_coop_event',
          fromId: ref.playerId,
          event: msg.event,
          data: msg.data
        }, ws);
        return true;
      }

      case 'fps_close': {
        const ref = this.clientRoom.get(ws);
        if (!ref) return true;
        const room = this.rooms.get(ref.code);
        if (!room) return true;
        if (room.hostId !== ref.playerId) {
          this.leave(ws);
          return true;
        }
        const hostPlayer = room.players.get(ref.playerId);
        this._broadcast(room, {
          type: 'fps_room_closed',
          code: room.code,
          reason: hostPlayer ? `أغلق المضيف (${hostPlayer.name}) الغرفة` : 'تم إغلاق الغرفة'
        });
        for (const pl of room.players.values()) {
          if (pl.ws) this.clientRoom.delete(pl.ws);
        }
        this.rooms.delete(ref.code);
        return true;
      }

      case 'fps_leave':
        this.leave(ws);
        return true;

      default:
        return false;
    }
  }

  _kill(room, target, attacker, isHead) {
    target.hp = 0;
    target.alive = false;
    target.deaths += 1;
    if (attacker) attacker.kills += 1;
    this._broadcast(room, {
      type: 'fps_kill',
      killerId: attacker ? attacker.id : null,
      killerName: attacker ? attacker.name : '',
      victimId: target.id,
      victimName: target.name,
      isHead,
      room: this._serializeRoom(room)
    });
    clearTimeout(target.respawnTimer);
    target.respawnTimer = setTimeout(() => this._respawn(room, target), RESPAWN_MS);
    target.respawnTimer.unref?.();
  }

  _respawn(room, target) {
    // Nothing to do if they left, or a new match already brought them back
    if (this.rooms.get(room.code) !== room || room.players.get(target.id) !== target || target.alive) return;
    target.hp = target.maxHp;
    target.alive = true;
    target.out = false;
    target.lastHitAt = 0;
    const occupied = new Set();
    for (const other of room.players.values()) {
      if (other !== target && other.alive && typeof other.spawnIdx === 'number') occupied.add(other.spawnIdx % 8);
    }
    const free = [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => !occupied.has(i));
    target.spawnIdx = free.length > 0 ? free[Math.floor(Math.random() * free.length)] : Math.floor(Math.random() * 8);
    this._broadcast(room, { type: 'fps_respawn', playerId: target.id, spawnIdx: target.spawnIdx, hp: target.hp });
  }

  // Socket dropped (screen lock, app switch, Wi-Fi blip): keep the seat for a while.
  disconnect(ws) {
    const ref = this.clientRoom.get(ws);
    if (!ref) return;
    this.clientRoom.delete(ws);
    const room = this.rooms.get(ref.code);
    const p = room?.players.get(ref.playerId);
    if (!p || p.ws !== ws) return;
    p.ws = null;
    this._broadcast(room, { type: 'fps_room_state', room: this._serializeRoom(room) });
    p.dropTimer = setTimeout(() => this._remove(ref.code, ref.playerId), RECONNECT_GRACE_MS);
    p.dropTimer.unref?.();
  }

  // Deliberate leave.
  leave(ws) {
    const ref = this.clientRoom.get(ws);
    if (!ref) return;
    this.clientRoom.delete(ws);
    this._remove(ref.code, ref.playerId);
  }

  _remove(code, playerId) {
    const room = this.rooms.get(code);
    const leaving = room && room.players.get(playerId);
    if (!leaving) return;
    clearTimeout(leaving.dropTimer);
    room.players.delete(playerId);
    if (room.players.size === 0) {
      this.rooms.delete(code);
      return;
    }
    // If the host left, hand the room to another player instead of closing it
    const hostChanged = room.hostId === playerId;
    if (hostChanged) {
      const rest = Array.from(room.players.values());
      room.hostId = (rest.find((p) => p.ws) || rest[0]).id;
    }
    this._broadcast(room, {
      type: 'fps_player_left',
      playerId,
      leftName: leaving.name,
      hostChanged,
      newHostId: room.hostId,
      newHostName: hostChanged ? room.players.get(room.hostId).name : '',
      event: 'left',
      room: this._serializeRoom(room)
    });
  }
}

module.exports = { FpsLanManager };

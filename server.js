'use strict';

const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');

const { WSServer } = require('./lib/wsServer');
const { FpsLanManager } = require('./lib/fpsLanManager');
const { generateQRSVG } = require('./lib/qr');

const PORT = Number(process.env.PORT) || 3005;
const HOST = process.env.HOST || '0.0.0.0';
const DISCOVERY_PORT = 3006;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary'
};

function getLanIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push({ iface: name, address: iface.address });
      }
    }
  }
  ips.sort((a, b) => {
    const score = (ip) => {
      if (ip.startsWith('192.168.')) return 0;
      if (ip.startsWith('10.')) return 1;
      if (ip.startsWith('172.')) return 2;
      return 3;
    };
    return score(a.address) - score(b.address);
  });
  return ips;
}

function createServer(port = PORT, host = HOST) {
  const fpsLan = new FpsLanManager();
  const reloadClients = new Set();
  const remotePeers = new Map(); // "ip:port" -> { rooms, updatedAt }
  let reloadTimer = null;

  function getRemoteRooms() {
    const now = Date.now();
    const out = [];
    for (const [key, peer] of remotePeers.entries()) {
      if (now - peer.updatedAt > 6500) {
        remotePeers.delete(key);
        continue;
      }
      for (const r of peer.rooms) out.push(r);
    }
    return out;
  }

  function getAllVisibleRooms() {
    const own = fpsLan.getPublicRooms();
    const remote = getRemoteRooms();
    const seen = new Set(own.map((r) => r.code));
    const merged = [...own];
    for (const r of remote) {
      if (r && r.code && !seen.has(r.code)) {
        seen.add(r.code);
        merged.push(r);
      }
    }
    return merged;
  }

  // Live reload watcher for instant push to connected phones/browsers during dev
  try {
    fs.watch(PUBLIC_DIR, { recursive: true }, (_event, filename) => {
      if (!filename || !/\.(html|css|js|json|webmanifest)$/i.test(filename)) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        for (const client of reloadClients) {
          try { client.write(`event: reload\ndata: ${Date.now()}\n\n`); } catch (_) { reloadClients.delete(client); }
        }
      }, 160);
    });
  } catch (_) {}

  function buildInfoPayload(actualPort) {
    const ips = getLanIPs();
    const primaryIp = ips[0]?.address || 'localhost';
    const lanUrls = ips.map((item) => `http://${item.address}:${actualPort}`);
    return {
      app: 'aegis-fps',
      port: actualPort,
      primaryUrl: `http://${primaryIp}:${actualPort}`,
      lanUrls,
      fpsRooms: getAllVisibleRooms(),
      remoteRooms: getRemoteRooms()
    };
  }

  const httpServer = http.createServer((req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/api/live-reload') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(': connected\n\n');
      reloadClients.add(res);
      req.on('close', () => reloadClients.delete(res));
      return;
    }

    if (pathname === '/api/info') {
      const actualPort = httpServer.address()?.port || port;
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify(buildInfoPayload(actualPort)));
      return;
    }

    if (pathname === '/api/qr') {
      const roomCode = (urlObj.searchParams.get('room') || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 6);
      const ips = getLanIPs();
      const actualPort = httpServer.address()?.port || port;
      const targetHost = ips[0]?.address
        ? `${ips[0].address}:${actualPort}`
        : req.headers.host || `localhost:${actualPort}`;
      const joinUrl = roomCode
        ? `http://${targetHost}/?lanRoom=${roomCode}`
        : `http://${targetHost}/`;
      try {
        const svg = generateQRSVG(joinUrl, 190);
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store'
        });
        res.end(svg);
      } catch (_) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('QR generation error');
      }
      return;
    }

    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.readFile(fullPath, (err, data) => {
      if (err) {
        if (err.code === 'ENOENT') {
          fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, html) => {
            if (err2) {
              res.writeHead(404);
              res.end('Not found');
              return;
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html);
          });
          return;
        }
        res.writeHead(500);
        res.end('Internal Server Error');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.glb' || ext === '.woff2' || ext === '.mp3' ? 'public, max-age=86400' : 'no-store, must-revalidate'
      });
      res.end(data);
    });
  });

  const wss = new WSServer(httpServer);

  wss.on('connection', (ws) => {
    const sendLanInfo = () => {
      const actualPort = httpServer.address()?.port || port;
      ws.sendJSON({
        type: 'lan_info',
        ...buildInfoPayload(actualPort)
      });
    };

    sendLanInfo();

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'list_rooms' || msg.type === 'fps_list') {
        sendLanInfo();
        ws.sendJSON({ type: 'fps_rooms', rooms: getAllVisibleRooms() });
        return;
      }

      if (msg.type === 'get_qr') {
        const roomCode = String(msg.roomCode || '')
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '')
          .slice(0, 6);
        const ips = getLanIPs();
        const actualPort = httpServer.address()?.port || port;
        const targetHost = ips[0]?.address
          ? `${ips[0].address}:${actualPort}`
          : `localhost:${actualPort}`;
        const joinUrl = roomCode
          ? `http://${targetHost}/?lanRoom=${roomCode}`
          : `http://${targetHost}/`;
        try {
          ws.sendJSON({
            type: 'qr_svg',
            roomCode,
            joinUrl,
            svg: generateQRSVG(joinUrl, 156)
          });
        } catch (_) {}
        return;
      }

      if (msg.type.startsWith('fps_')) {
        fpsLan.handleMessage(ws, msg);
      }
    });

    ws.on('close', () => {
      fpsLan.disconnect(ws);
    });
  });

  // UDP LAN beacon so phones running the standalone APK & PCs discover each other's rooms automatically
  let udpSocket = null;
  let udpTimer = null;
  function startDiscoveryBeacon() {
    try {
      udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      udpSocket.on('error', () => {
        try { udpSocket.close(); } catch (_) {}
        udpSocket = null;
      });
      udpSocket.on('message', (buf, rinfo) => {
        try {
          const data = JSON.parse(buf.toString('utf8'));
          if (!data || data.app !== 'aegis-fps' || !Array.isArray(data.rooms)) return;
          const actualPort = httpServer.address()?.port || port;
          const peerIp = data.ip || rinfo.address;
          const peerPort = Number(data.port) || 3005;
          const ownIps = new Set(getLanIPs().map((x) => x.address));
          if (ownIps.has(peerIp) && peerPort === actualPort) return;
          const key = `${peerIp}:${peerPort}`;
          if (data.rooms.length === 0) {
            remotePeers.delete(key);
            return;
          }
          remotePeers.set(key, {
            updatedAt: Date.now(),
            rooms: data.rooms.map((r) => ({
              ...r,
              hostIp: peerIp,
              hostPort: peerPort,
              wsUrl: `ws://${peerIp}:${peerPort}`
            }))
          });
        } catch (_) {}
      });
      udpSocket.bind(DISCOVERY_PORT, () => {
        try { udpSocket.setBroadcast(true); } catch (_) {}
      });
      udpTimer = setInterval(() => {
        if (!udpSocket) return;
        const rooms = fpsLan.getPublicRooms();
        const ips = getLanIPs();
        if (ips.length === 0) return;
        const actualPort = httpServer.address()?.port || port;
        const payload = Buffer.from(JSON.stringify({
          app: 'aegis-fps',
          ip: ips[0].address,
          port: actualPort,
          rooms
        }));
        const targets = new Set(['255.255.255.255']);
        for (const item of ips) {
          const parts = item.address.split('.');
          if (parts.length === 4) targets.add(`${parts[0]}.${parts[1]}.${parts[2]}.255`);
        }
        for (const t of targets) {
          try { udpSocket.send(payload, 0, payload.length, DISCOVERY_PORT, t); } catch (_) {}
        }
      }, 1500);
      if (udpTimer.unref) udpTimer.unref();
    } catch (_) {}
  }

  httpServer.on('listening', () => {
    startDiscoveryBeacon();
  });
  httpServer.on('close', () => {
    if (udpTimer) { clearInterval(udpTimer); udpTimer = null; }
    if (udpSocket) { try { udpSocket.close(); } catch (_) {} udpSocket = null; }
  });

  return { httpServer, wss, fpsLan };
}

if (require.main === module) {
  const { httpServer } = createServer(PORT, HOST);
  httpServer.listen(PORT, HOST, () => {
    const ips = getLanIPs();
    console.log('\n================================================');
    console.log('  AEGIS // Sector 9 — Independent 3D FPS Server');
    console.log('================================================');
    console.log(`  Local:  http://localhost:${PORT}`);
    if (ips.length > 0) {
      for (const item of ips) {
        console.log(`  LAN:    http://${item.address}:${PORT}  (${item.iface})`);
      }
    } else {
      console.log('  LAN:    (No external IPv4 interface detected)');
    }
    console.log('================================================\n');
  });
}

module.exports = { createServer, getLanIPs };

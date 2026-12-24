import dgram from 'node:dgram';
import os from 'node:os';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;

export function getAllLanIpv4s() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const info of addrs || []) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
        list.push({ name, address: info.address });
      }
    }
  }
  return list;
}

export function getPrimaryLanIpv4() {
  const candidates = getAllLanIpv4s();
  const preferred = candidates.find((c) => /wi-?fi|ethernet|wlan|eth/i.test(c.name));
  return (preferred || candidates[0] || { address: '127.0.0.1' }).address;
}

function encodeDnsName(hostname) {
  const labels = hostname.replace(/\.$/, '').split('.');
  const parts = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'ascii');
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function readDnsName(buf, offset, depth = 0) {
  if (depth > 8) return null;
  const labels = [];
  let pos = offset;
  let jumped = false;
  let endOffset = offset;

  while (pos < buf.length) {
    const len = buf[pos];
    if (len === 0) {
      if (!jumped) endOffset = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!jumped) endOffset = pos + 2;
      const sub = readDnsName(buf, ptr, depth + 1);
      if (!sub) return null;
      labels.push(...sub.labels);
      jumped = true;
      break;
    }
    pos += 1;
    if (pos + len > buf.length) return null;
    labels.push(buf.toString('ascii', pos, pos + len));
    pos += len;
    if (!jumped) endOffset = pos;
  }
  return { name: labels.join('.').toLowerCase(), labels, nextOffset: endOffset };
}

function buildARecordResponse(hostname, ipv4, ttl = 120) {
  const octets = ipv4.split('.').map(Number);
  if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;

  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);      // Transaction ID = 0 for mDNS
  header.writeUInt16BE(0x8400, 2); // Standard response, Authoritative Answer
  header.writeUInt16BE(0, 4);      // QDCOUNT = 0
  header.writeUInt16BE(1, 6);      // ANCOUNT = 1
  header.writeUInt16BE(0, 8);      // NSCOUNT = 0
  header.writeUInt16BE(0, 10);     // ARCOUNT = 0

  const nameBuf = encodeDnsName(hostname);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(1, 0);        // Type A
  meta.writeUInt16BE(0x8001, 2);   // Class IN + Cache-Flush
  meta.writeUInt32BE(ttl, 4);      // TTL
  meta.writeUInt16BE(4, 8);        // RDLENGTH = 4 bytes

  return Buffer.concat([header, nameBuf, meta, Buffer.from(octets)]);
}

/**
 * Starts a lightweight zero-dependency RFC 6762 mDNS responder so devices on the
 * same Wi-Fi LAN can open `http://kendra.local/` without router DNS configuration.
 */
export function startMdnsResponder(hostname = 'kendra.local') {
  const targetName = hostname.toLowerCase().replace(/\.$/, '');
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  socket.on('error', (err) => {
    console.warn(`mDNS responder skipped (${err.message}); IP access still works normally.`);
    try { socket.close(); } catch {}
  });

  socket.on('message', (msg, rinfo) => {
    if (msg.length < 12) return;
    const flags = msg.readUInt16BE(2);
    const isQuery = (flags & 0x8000) === 0;
    if (!isQuery) return;

    const qdcount = msg.readUInt16BE(4);
    let offset = 12;
    let shouldReply = false;
    let unicastRequested = false;

    for (let i = 0; i < qdcount; i++) {
      const parsed = readDnsName(msg, offset);
      if (!parsed || parsed.nextOffset + 4 > msg.length) break;
      const qtype = msg.readUInt16BE(parsed.nextOffset);
      const qclassRaw = msg.readUInt16BE(parsed.nextOffset + 2);
      const qclass = qclassRaw & 0x7fff;
      offset = parsed.nextOffset + 4;

      if (parsed.name === targetName && qclass === 1 && (qtype === 1 || qtype === 255)) {
        shouldReply = true;
        if ((qclassRaw & 0x8000) !== 0 || rinfo.port !== MDNS_PORT) {
          unicastRequested = true;
        }
      }
    }

    if (!shouldReply) return;
    const ip = getPrimaryLanIpv4();
    const packet = buildARecordResponse(targetName, ip);
    if (!packet) return;

    socket.send(packet, MDNS_PORT, MDNS_ADDR, () => {});
    if (unicastRequested) {
      socket.send(packet, rinfo.port, rinfo.address, () => {});
    }
  });

  socket.bind(MDNS_PORT, () => {
    try {
      const ip = getPrimaryLanIpv4();
      const all = getAllLanIpv4s();
      if (all.length) {
        for (const iface of all) {
          try { socket.addMembership(MDNS_ADDR, iface.address); } catch {}
        }
        try { socket.setMulticastInterface(ip); } catch {}
      } else {
        socket.addMembership(MDNS_ADDR);
      }
      socket.setMulticastTTL(255);
      socket.setMulticastLoopback(true);
      const announce = buildARecordResponse(targetName, ip);
      if (announce) socket.send(announce, MDNS_PORT, MDNS_ADDR, () => {});
      console.log(`  mDNS   : http://${targetName}/ -> ${ip}`);
    } catch (err) {
      console.warn(`mDNS multicast setup warning: ${err.message}`);
    }
  });

  return socket;
}

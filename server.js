const crypto = require('crypto');
const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3000;
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 24;
const MAX_MESSAGE_LENGTH = 2000;
const MESSAGE_COOLDOWN_MS = 300;
const TAG_MATCH_WAIT_MS = 1500;
const REPORT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MAX_REPORTS_BEFORE_BAN = 3;
const BAN_DURATION_MS = 60 * 60 * 1000; // 1 hour

const URL_PATTERN = /(?:https?:\/\/|www\.)/i;
const PROFANITY_WORDS = [
  'fuck', 'fucking', 'fucker', 'shit', 'shitty', 'bitch', 'bitches',
  'asshole', 'bastard', 'dick', 'cock', 'pussy', 'cunt', 'whore',
  'slut', 'motherfucker', 'bullshit', 'dumbass', 'jackass', 'faggot',
  'retard', 'nigger', 'nigga', 'crap', 'douchebag',
];
const PROFANITY_REGEX = new RegExp(`\\b(?:${PROFANITY_WORDS.join('|')})\\b`, 'gi');

const app = express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 1e5,
});

/** @type {Set<string>} */
const connectedUsers = new Set();

/** @type {Array<{ socketId: string, tags: string[], allowFallback: boolean, fallbackTimer: NodeJS.Timeout | null }>} */
const waitingQueue = [];

/** @type {Map<string, { roomId: string, partnerId: string }>} */
const activePairs = new Map();

/** @type {Map<string, { tags: string[], lastMessageAt: number, ip: string }>} */
const socketStates = new Map();

/** @type {Map<string, number[]>} */
const ipReports = new Map();

/** @type {Map<string, number>} */
const bannedIps = new Map();

function getClientIp(socket) {
  const forwarded = socket.handshake.headers['x-forwarded-for'];
  let ip = typeof forwarded === 'string' && forwarded.trim()
    ? forwarded.split(',')[0].trim()
    : (socket.handshake.address || 'unknown');

  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  return ip || 'unknown';
}

function getBanInfo(ip) {
  const expiresAt = bannedIps.get(ip);
  if (!expiresAt) return null;
  if (expiresAt <= Date.now()) {
    bannedIps.delete(ip);
    return null;
  }
  return { expiresAt };
}

function maskProfanity(text) {
  return text.replace(PROFANITY_REGEX, '***');
}

function containsExternalUrl(text) {
  return URL_PATTERN.test(text);
}

function disconnectBannedSocket(socket, message, expiresAt) {
  socket.emit('banned', { message, expiresAt });
  setTimeout(() => {
    if (socket.connected) {
      socket.disconnect(true);
    }
  }, 50).unref();
}

function banIp(ip) {
  const expiresAt = Date.now() + BAN_DURATION_MS;
  bannedIps.set(ip, expiresAt);
  ipReports.delete(ip);

  for (const [id, state] of socketStates.entries()) {
    if (state.ip !== ip) continue;
    const targetSocket = io.sockets.sockets.get(id);
    if (targetSocket) {
      leaveCurrentSession(targetSocket);
      disconnectBannedSocket(
        targetSocket,
        'You have been temporarily banned for 1 hour due to multiple user reports.',
        expiresAt
      );
    }
  }
}

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    online: connectedUsers.size,
    waiting: waitingQueue.length,
    activeChats: activePairs.size / 2,
  });
});

/**
 * Sanitize and deduplicate user interest tags.
 * @param {unknown} rawTags
 * @returns {string[]}
 */
function normalizeTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];

  const seen = new Set();
  const normalized = [];

  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim().toLowerCase().slice(0, MAX_TAG_LENGTH);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    normalized.push(tag);
    if (normalized.length >= MAX_TAGS) break;
  }

  return normalized;
}

function broadcastOnlineCount() {
  io.emit('online-count', connectedUsers.size);
}

/**
 * Remove a socket from the waiting queue if present.
 * @param {string} socketId
 */
function removeFromQueue(socketId) {
  for (let i = waitingQueue.length - 1; i >= 0; i--) {
    if (waitingQueue[i].socketId === socketId) {
      if (waitingQueue[i].fallbackTimer) {
        clearTimeout(waitingQueue[i].fallbackTimer);
      }
      waitingQueue.splice(i, 1);
    }
  }
}

/**
 * Cleanly terminate a socket's queue entry or active chat room.
 * @param {import('socket.io').Socket} socket
 */
function leaveCurrentSession(socket) {
  removeFromQueue(socket.id);

  const pair = activePairs.get(socket.id);
  if (!pair) return;

  activePairs.delete(socket.id);
  activePairs.delete(pair.partnerId);
  socket.leave(pair.roomId);

  const partnerSocket = io.sockets.sockets.get(pair.partnerId);
  if (partnerSocket) {
    partnerSocket.leave(pair.roomId);
    partnerSocket.emit('partner-typing', false);
    partnerSocket.emit('partner-disconnected');
  }
}

/**
 * Find the best waiting partner: prioritize shared interest tags, fallback to any ready user.
 * @param {string} requesterId
 * @param {string[]} requesterTags
 * @param {boolean} allowFallback
 * @returns {{ partnerEntry: { socketId: string, tags: string[], allowFallback: boolean, fallbackTimer: NodeJS.Timeout | null }, sharedTags: string[] } | null}
 */
function popBestMatch(requesterId, requesterTags, allowFallback) {
  // Prune any disconnected sockets before matching.
  for (let i = waitingQueue.length - 1; i >= 0; i--) {
    const entry = waitingQueue[i];
    if (entry.socketId === requesterId || !io.sockets.sockets.has(entry.socketId)) {
      if (entry.fallbackTimer) clearTimeout(entry.fallbackTimer);
      waitingQueue.splice(i, 1);
    }
  }

  if (waitingQueue.length === 0) return null;

  let bestIndex = -1;
  let bestShared = [];

  if (requesterTags.length > 0) {
    const requesterSet = new Set(requesterTags);
    for (let i = 0; i < waitingQueue.length; i++) {
      const candidate = waitingQueue[i];
      const shared = candidate.tags.filter((tag) => requesterSet.has(tag));
      if (shared.length > bestShared.length) {
        bestShared = shared;
        bestIndex = i;
      }
    }
  }

  // Fallback to pairing with a waiting user if no tag match is found and fallback is allowed.
  if (bestIndex === -1 && allowFallback) {
    bestIndex = waitingQueue.findIndex((candidate) => candidate.allowFallback);
    bestShared = [];
  }

  if (bestIndex === -1) return null;

  const [partnerEntry] = waitingQueue.splice(bestIndex, 1);
  if (partnerEntry.fallbackTimer) {
    clearTimeout(partnerEntry.fallbackTimer);
    partnerEntry.fallbackTimer = null;
  }
  return { partnerEntry, sharedTags: bestShared };
}

/**
 * Pair two sockets into a private room and notify both.
 * @param {import('socket.io').Socket} socketA
 * @param {import('socket.io').Socket} socketB
 * @param {string[]} sharedTags
 */
function pairSockets(socketA, socketB, sharedTags) {
  const roomId = `room_${crypto.randomUUID()}`;
  socketA.join(roomId);
  socketB.join(roomId);

  activePairs.set(socketA.id, { roomId, partnerId: socketB.id });
  activePairs.set(socketB.id, { roomId, partnerId: socketA.id });

  const payload = { sharedTags };
  socketA.emit('chat-start', payload);
  socketB.emit('chat-start', payload);
}

/**
 * Pair a socket with a match or enqueue them to wait.
 * @param {import('socket.io').Socket} socket
 * @param {string[]} tags
 */
function startMatchmaking(socket, tags) {
  const immediateFallback = tags.length === 0;
  const match = popBestMatch(socket.id, tags, immediateFallback);

  if (!match) {
    const entry = {
      socketId: socket.id,
      tags,
      allowFallback: immediateFallback,
      fallbackTimer: null,
    };

    if (!immediateFallback) {
      entry.fallbackTimer = setTimeout(() => {
        entry.allowFallback = true;
        entry.fallbackTimer = null;

        const queueIdx = waitingQueue.indexOf(entry);
        if (queueIdx === -1) return;

        // Try fallback matching against any other waiting user.
        waitingQueue.splice(queueIdx, 1);
        const fallbackMatch = popBestMatch(socket.id, entry.tags, true);
        if (!fallbackMatch) {
          waitingQueue.push(entry);
          return;
        }

        const partnerSocket = io.sockets.sockets.get(fallbackMatch.partnerEntry.socketId);
        if (!partnerSocket) {
          waitingQueue.push(entry);
          return;
        }
        pairSockets(socket, partnerSocket, fallbackMatch.sharedTags);
      }, TAG_MATCH_WAIT_MS);
    }

    waitingQueue.push(entry);
    socket.emit('waiting');
    return;
  }

  const partnerSocket = io.sockets.sockets.get(match.partnerEntry.socketId);
  if (!partnerSocket) {
    startMatchmaking(socket, tags);
    return;
  }

  pairSockets(socket, partnerSocket, match.sharedTags);
}

io.on('connection', (socket) => {
  const clientIp = getClientIp(socket);
  const existingBan = getBanInfo(clientIp);
  if (existingBan) {
    disconnectBannedSocket(
      socket,
      'You are temporarily banned due to multiple user reports. Please try again later.',
      existingBan.expiresAt
    );
    return;
  }

  connectedUsers.add(socket.id);
  socketStates.set(socket.id, { tags: [], lastMessageAt: 0, ip: clientIp });
  broadcastOnlineCount();

  socket.on('find-partner', (payload) => {
    const ban = getBanInfo(clientIp);
    if (ban) {
      disconnectBannedSocket(
        socket,
        'You are temporarily banned due to multiple user reports.',
        ban.expiresAt
      );
      return;
    }

    leaveCurrentSession(socket);
    const tags = normalizeTags(payload?.tags);
    const state = socketStates.get(socket.id);
    if (state) state.tags = tags;
    startMatchmaking(socket, tags);
  });

  socket.on('next', (payload) => {
    const ban = getBanInfo(clientIp);
    if (ban) {
      disconnectBannedSocket(
        socket,
        'You are temporarily banned due to multiple user reports.',
        ban.expiresAt
      );
      return;
    }

    leaveCurrentSession(socket);
    const state = socketStates.get(socket.id);
    const tags = Array.isArray(payload?.tags)
      ? normalizeTags(payload.tags)
      : (state ? state.tags : []);
    if (state) state.tags = tags;
    startMatchmaking(socket, tags);
  });

  socket.on('stop-chat', () => {
    leaveCurrentSession(socket);
  });

  socket.on('typing', (isTyping) => {
    const pair = activePairs.get(socket.id);
    if (!pair) return;
    socket.to(pair.roomId).emit('partner-typing', Boolean(isTyping));
  });

  socket.on('send-message', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const pair = activePairs.get(socket.id);
    if (!pair) {
      reply({ ok: false, error: 'not-connected' });
      return;
    }

    const state = socketStates.get(socket.id);
    const now = Date.now();
    if (state && now - state.lastMessageAt < MESSAGE_COOLDOWN_MS) {
      socket.emit('rate-limited', { retryAfterMs: MESSAGE_COOLDOWN_MS });
      reply({ ok: false, error: 'rate-limited' });
      return;
    }

    const rawText = typeof payload?.text === 'string' ? payload.text : '';
    const text = rawText.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (!text) {
      reply({ ok: false, error: 'empty' });
      return;
    }

    if (containsExternalUrl(text)) {
      socket.emit('system-notice', {
        text: 'External links (http://, https://, www.) are blocked to protect users from spam.',
      });
      reply({ ok: false, error: 'link-blocked' });
      return;
    }

    const filteredText = maskProfanity(text);
    if (state) state.lastMessageAt = now;

    socket.to(pair.roomId).emit('partner-typing', false);
    socket.to(pair.roomId).emit('chat-message', { text: filteredText, timestamp: now });
    reply({ ok: true, timestamp: now, text: filteredText });
  });

  socket.on('report-partner', () => {
    const pair = activePairs.get(socket.id);
    if (!pair) return;

    const partnerState = socketStates.get(pair.partnerId);
    const partnerSocket = io.sockets.sockets.get(pair.partnerId);
    const partnerIp = partnerSocket
      ? getClientIp(partnerSocket)
      : (partnerState?.ip || 'unknown');

    console.log(
      `[MODERATION] Report received: reportedSession=${pair.partnerId} reportedIp=${partnerIp} reporterSession=${socket.id}`
    );

    leaveCurrentSession(socket);
    socket.emit('report-submitted');

    if (partnerIp === 'unknown') return;

    const now = Date.now();
    const recentReports = (ipReports.get(partnerIp) || []).filter(
      (ts) => now - ts <= REPORT_WINDOW_MS
    );
    recentReports.push(now);
    ipReports.set(partnerIp, recentReports);

    if (recentReports.length >= MAX_REPORTS_BEFORE_BAN) {
      console.log(
        `[MODERATION] Auto-ban triggered: ip=${partnerIp} reports=${recentReports.length} window=1h`
      );
      banIp(partnerIp);
    }
  });

  socket.on('disconnect', () => {
    leaveCurrentSession(socket);
    socketStates.delete(socket.id);
    connectedUsers.delete(socket.id);
    broadcastOnlineCount();
  });
});

function shutdown(signal) {
  console.log(`\nReceived ${signal}. Closing TextMingle server...`);
  io.close(() => {
    server.close(() => {
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.listen(PORT, () => {
  console.log(`TextMingle server running at http://localhost:${PORT}`);
});

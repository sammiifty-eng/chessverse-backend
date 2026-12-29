'use strict';

const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_TCS = new Set(['1+0', '2+1', '3+0', '3+2', '5+0', '10+0', '15+10']);
const DISCONNECT_GRACE_MS = 30_000;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';

// ---------------------------------------------------------------------------
// 1. CHESS RULES ENGINE (Matches CHESSVERSE_live_leaderboard.html 1:1)
// ---------------------------------------------------------------------------
class ChessEngine {
  constructor(fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') {
    this.load(fen);
  }
  load(fen) {
    const parts = fen.trim().split(/\s+/);
    const rows = parts[0].split('/');
    if (rows.length !== 8) throw new Error('Invalid FEN');
    this.board = Array(64).fill(null);
    for (let r = 0; r < 8; r++) {
      let c = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') c += parseInt(ch, 10);
        else {
          this.board[r * 8 + c] = ch;
          c++;
        }
      }
      if (c !== 8) throw new Error('Invalid FEN rank');
    }
    this.turn = parts[1] || 'w';
    this.castling = parts[2] || '-';
    this.ep = parts[3] && parts[3] !== '-' ? ChessEngine.sqToIdx(parts[3]) : -1;
    this.halfmove = parseInt(parts[4] || '0', 10);
    this.fullmove = parseInt(parts[5] || '1', 10);
    this.history = [];
    this.startFen = fen;
    this.posCounts = {};
    this._recordPos();
  }
  static idxToSq(i) {
    return 'abcdefgh'[i % 8] + (8 - Math.floor(i / 8));
  }
  static sqToIdx(s) {
    return (8 - parseInt(s[1], 10)) * 8 + (s.charCodeAt(0) - 97);
  }
  static colorOf(p) {
    return p ? (p === p.toUpperCase() ? 'w' : 'b') : null;
  }
  static typeOf(p) {
    return p ? p.toLowerCase() : null;
  }
  posKey() {
    return this.board.map((x) => x || '.').join('') + '|' + this.turn + '|' + this.castling + '|' + this.ep;
  }
  _recordPos() {
    const k = this.posKey();
    this.posCounts[k] = (this.posCounts[k] || 0) + 1;
  }
  fen() {
    let s = '';
    for (let r = 0; r < 8; r++) {
      let empty = 0;
      for (let c = 0; c < 8; c++) {
        const p = this.board[r * 8 + c];
        if (!p) empty++;
        else {
          if (empty) {
            s += empty;
            empty = 0;
          }
          s += p;
        }
      }
      if (empty) s += empty;
      if (r < 7) s += '/';
    }
    return `${s} ${this.turn} ${this.castling || '-'} ${this.ep >= 0 ? ChessEngine.idxToSq(this.ep) : '-'} ${this.halfmove} ${this.fullmove}`;
  }
  findKing(color) {
    return this.board.indexOf(color === 'w' ? 'K' : 'k');
  }
  isAttacked(sq, byColor) {
    const r = Math.floor(sq / 8);
    const c = sq % 8;
    const pr = r + (byColor === 'w' ? 1 : -1);
    if (pr >= 0 && pr < 8) {
      const pawn = byColor === 'w' ? 'P' : 'p';
      if (c > 0 && this.board[pr * 8 + c - 1] === pawn) return true;
      if (c < 7 && this.board[pr * 8 + c + 1] === pawn) return true;
    }
    const kn = byColor === 'w' ? 'N' : 'n';
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && this.board[nr * 8 + nc] === kn) return true;
    }
    const kg = byColor === 'w' ? 'K' : 'k';
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && this.board[nr * 8 + nc] === kg) return true;
      }
    }
    const bish = byColor === 'w' ? 'B' : 'b';
    const rook = byColor === 'w' ? 'R' : 'r';
    const qn = byColor === 'w' ? 'Q' : 'q';
    for (const [dr, dc] of [[-1,-1],[-1,1],[1,-1],[1,1]]) {
      let nr = r + dr;
      let nc = c + dc;
      while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const p = this.board[nr * 8 + nc];
        if (p) {
          if (p === bish || p === qn) return true;
          break;
        }
        nr += dr;
        nc += dc;
      }
    }
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      let nr = r + dr;
      let nc = c + dc;
      while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
        const p = this.board[nr * 8 + nc];
        if (p) {
          if (p === rook || p === qn) return true;
          break;
        }
        nr += dr;
        nc += dc;
      }
    }
    return false;
  }
  inCheck(color = this.turn) {
    const k = this.findKing(color);
    return k >= 0 && this.isAttacked(k, color === 'w' ? 'b' : 'w');
  }
  pseudoMoves(color = this.turn) {
    const moves = [];
    const opp = color === 'w' ? 'b' : 'w';
    for (let i = 0; i < 64; i++) {
      const p = this.board[i];
      if (!p || ChessEngine.colorOf(p) !== color) continue;
      const t = ChessEngine.typeOf(p);
      const r = Math.floor(i / 8);
      const c = i % 8;
      if (t === 'p') {
        const dir = color === 'w' ? -1 : 1;
        const startRank = color === 'w' ? 6 : 1;
        const promoRank = color === 'w' ? 0 : 7;
        const nr = r + dir;
        if (nr >= 0 && nr < 8) {
          const fwd = nr * 8 + c;
          if (!this.board[fwd]) {
            if (nr === promoRank) ['q', 'r', 'b', 'n'].forEach((pr) => moves.push({ from: i, to: fwd, piece: p, promo: pr }));
            else {
              moves.push({ from: i, to: fwd, piece: p });
              const fwd2 = (r + dir * 2) * 8 + c;
              if (r === startRank && !this.board[fwd2]) moves.push({ from: i, to: fwd2, piece: p, dbl: true });
            }
          }
          for (const dc of [-1, 1]) {
            const nc = c + dc;
            if (nc < 0 || nc > 7) continue;
            const to = nr * 8 + nc;
            const tp = this.board[to];
            if (tp && ChessEngine.colorOf(tp) === opp) {
              if (nr === promoRank) ['q', 'r', 'b', 'n'].forEach((pr) => moves.push({ from: i, to, piece: p, cap: tp, promo: pr }));
              else moves.push({ from: i, to, piece: p, cap: tp });
            } else if (to === this.ep) moves.push({ from: i, to, piece: p, cap: opp === 'w' ? 'P' : 'p', isEP: true });
          }
        }
      } else if (t === 'n') {
        for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
          const to = nr * 8 + nc;
          const tp = this.board[to];
          if (!tp || ChessEngine.colorOf(tp) === opp) moves.push({ from: i, to, piece: p, cap: tp || null });
        }
      } else if (t === 'b' || t === 'r' || t === 'q') {
        const dirs = [];
        if (t === 'b' || t === 'q') dirs.push([-1,-1],[-1,1],[1,-1],[1,1]);
        if (t === 'r' || t === 'q') dirs.push([-1,0],[1,0],[0,-1],[0,1]);
        for (const [dr, dc] of dirs) {
          let nr = r + dr;
          let nc = c + dc;
          while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
            const to = nr * 8 + nc;
            const tp = this.board[to];
            if (!tp) moves.push({ from: i, to, piece: p });
            else {
              if (ChessEngine.colorOf(tp) === opp) moves.push({ from: i, to, piece: p, cap: tp });
              break;
            }
            nr += dr;
            nc += dc;
          }
        }
      } else if (t === 'k') {
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (!dr && !dc) continue;
            const nr = r + dr;
            const nc = c + dc;
            if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
            const to = nr * 8 + nc;
            const tp = this.board[to];
            if (!tp || ChessEngine.colorOf(tp) === opp) moves.push({ from: i, to, piece: p, cap: tp || null });
          }
        }
        if (!this.isAttacked(i, opp)) {
          if (color === 'w' && i === 60) {
            if (this.castling.includes('K') && !this.board[61] && !this.board[62] && !this.isAttacked(61, 'b') && !this.isAttacked(62, 'b'))
              moves.push({ from: 60, to: 62, piece: p, castle: 'K' });
            if (this.castling.includes('Q') && !this.board[59] && !this.board[58] && !this.board[57] && !this.isAttacked(59, 'b') && !this.isAttacked(58, 'b'))
              moves.push({ from: 60, to: 58, piece: p, castle: 'Q' });
          } else if (color === 'b' && i === 4) {
            if (this.castling.includes('k') && !this.board[5] && !this.board[6] && !this.isAttacked(5, 'w') && !this.isAttacked(6, 'w'))
              moves.push({ from: 4, to: 6, piece: p, castle: 'k' });
            if (this.castling.includes('q') && !this.board[3] && !this.board[2] && !this.board[1] && !this.isAttacked(3, 'w') && !this.isAttacked(2, 'w'))
              moves.push({ from: 4, to: 2, piece: p, castle: 'q' });
          }
        }
      }
    }
    return moves;
  }
  _applyRaw(m) {
    const snap = {
      from: m.from,
      to: m.to,
      piece: this.board[m.from],
      captured: this.board[m.to],
      castling: this.castling,
      ep: this.ep,
      halfmove: this.halfmove,
      fullmove: this.fullmove,
      turn: this.turn,
      m,
    };
    const p = this.board[m.from];
    this.board[m.from] = null;
    if (m.isEP) {
      const capIdx = this.turn === 'w' ? m.to + 8 : m.to - 8;
      snap.epCapIdx = capIdx;
      snap.epCapPiece = this.board[capIdx];
      this.board[capIdx] = null;
    }
    this.board[m.to] = m.promo ? (this.turn === 'w' ? m.promo.toUpperCase() : m.promo.toLowerCase()) : p;
    if (m.castle === 'K') { this.board[61] = this.board[63]; this.board[63] = null; }
    if (m.castle === 'Q') { this.board[59] = this.board[56]; this.board[56] = null; }
    if (m.castle === 'k') { this.board[5] = this.board[7]; this.board[7] = null; }
    if (m.castle === 'q') { this.board[3] = this.board[0]; this.board[0] = null; }
    let cr = this.castling;
    if (cr !== '-') {
      if (m.from === 60 || m.to === 60) cr = cr.replace(/[KQ]/g, '');
      if (m.from === 4 || m.to === 4) cr = cr.replace(/[kq]/g, '');
      if (m.from === 63 || m.to === 63) cr = cr.replace('K', '');
      if (m.from === 56 || m.to === 56) cr = cr.replace('Q', '');
      if (m.from === 7 || m.to === 7) cr = cr.replace('k', '');
      if (m.from === 0 || m.to === 0) cr = cr.replace('q', '');
      this.castling = cr || '-';
    }
    this.ep = m.dbl ? (this.turn === 'w' ? m.to + 8 : m.to - 8) : -1;
    this.halfmove = ChessEngine.typeOf(p) === 'p' || m.cap ? 0 : this.halfmove + 1;
    if (this.turn === 'b') this.fullmove++;
    this.turn = this.turn === 'w' ? 'b' : 'w';
    return snap;
  }
  _undoRaw(snap) {
    this.turn = snap.turn;
    this.castling = snap.castling;
    this.ep = snap.ep;
    this.halfmove = snap.halfmove;
    this.fullmove = snap.fullmove;
    this.board[snap.from] = snap.piece;
    this.board[snap.to] = snap.captured;
    if (snap.m.isEP) this.board[snap.epCapIdx] = snap.epCapPiece;
    if (snap.m.castle === 'K') { this.board[63] = this.board[61]; this.board[61] = null; }
    if (snap.m.castle === 'Q') { this.board[56] = this.board[59]; this.board[59] = null; }
    if (snap.m.castle === 'k') { this.board[7] = this.board[5]; this.board[5] = null; }
    if (snap.m.castle === 'q') { this.board[0] = this.board[3]; this.board[3] = null; }
  }
  legalMoves(fromSq = -1) {
    const color = this.turn;
    const legal = [];
    for (const m of this.pseudoMoves(color)) {
      if (fromSq >= 0 && m.from !== fromSq) continue;
      const snap = this._applyRaw(m);
      if (!this.inCheck(color)) legal.push(m);
      this._undoRaw(snap);
    }
    return legal;
  }
  makeMove(from, to, promo = null) {
    const legal = this.legalMoves(from).filter((m) => m.to === to && (!m.promo || m.promo === (promo || 'q')));
    if (!legal.length) return null;
    const m = legal[0];
    const snap = this._applyRaw(m);
    snap.fenAfter = this.fen();
    snap.posKeyAfter = this.posKey();
    this.history.push(snap);
    this._recordPos();
    return snap;
  }
  isInsufficient() {
    const pieces = this.board.filter(Boolean);
    if (pieces.length <= 2) return true;
    if (pieces.length === 3) return pieces.some((p) => ['n', 'b'].includes(ChessEngine.typeOf(p)));
    if (pieces.length === 4) {
      const bs = [];
      for (let i = 0; i < 64; i++) {
        if (this.board[i] && ChessEngine.typeOf(this.board[i]) === 'b') {
          bs.push({ c: ChessEngine.colorOf(this.board[i]), sq: (Math.floor(i / 8) + (i % 8)) % 2 });
        }
      }
      if (bs.length === 2 && bs[0].c !== bs[1].c && bs[0].sq === bs[1].sq) return true;
    }
    return false;
  }
  status() {
    const legal = this.legalMoves();
    const check = this.inCheck(this.turn);
    if (!legal.length) {
      return check
        ? { over: true, type: 'checkmate', winner: this.turn === 'w' ? 'b' : 'w' }
        : { over: true, type: 'stalemate', winner: null };
    }
    if (this.halfmove >= 100) return { over: true, type: '50-move draw', winner: null };
    if (this.isInsufficient()) return { over: true, type: 'insufficient material', winner: null };
    if ((this.posCounts[this.posKey()] || 0) >= 3) return { over: true, type: 'threefold repetition', winner: null };
    return { over: false, check };
  }
}

// ---------------------------------------------------------------------------
// 2. HELPERS
// ---------------------------------------------------------------------------
function parseTC(tc) {
  const safe = ALLOWED_TCS.has(tc) ? tc : '5+0';
  const [m, inc] = safe.split('+').map(Number);
  return { tc: safe, baseMs: m * 60 * 1000, incMs: (inc || 0) * 1000 };
}

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'ROOM';
  for (let i = 0; i < 4; i++) code += chars[crypto.randomInt(chars.length)];
  return code;
}

function computeEloDelta(rW, rB, winner) {
  const k = 32;
  const eW = 1 / (1 + Math.pow(10, (rB - rW) / 400));
  const sW = winner === 'w' ? 1 : winner === 'b' ? 0 : 0.5;
  const whiteDelta = Math.round(k * (sW - eW));
  return { whiteDelta, blackDelta: -whiteDelta };
}

async function resolveUser(auth) {
  const fallbackName = String((auth && auth.guestName) || 'Guest').trim().slice(0, 24) || 'Guest';
  const token = auth && typeof auth.token === 'string' ? auth.token.trim() : '';

  if (token && SUPABASE_URL && SUPABASE_ANON_KEY) {
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: SUPABASE_ANON_KEY,
        },
      });
      if (res.ok) {
        const user = await res.json();
        const username =
          (user.user_metadata && user.user_metadata.username) ||
          (user.email ? user.email.split('@')[0] : fallbackName);
        return { id: user.id, username: String(username).slice(0, 24), rating: 1200, isGuest: false };
      }
    } catch (_) {
      // Fallback to guest identity when Supabase verification is unavailable
    }
  }

  return {
    id: `guest_${crypto.randomBytes(6).toString('hex')}`,
    username: fallbackName,
    rating: 1200,
    isGuest: true,
  };
}

// ---------------------------------------------------------------------------
// 3. EXPRESS + SOCKET.IO SERVER
// ---------------------------------------------------------------------------
const app = express();
app.use(cors({ origin: true }));

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  transports: ['websocket', 'polling'],
});

// In-memory state
const queues = new Map();        // tc -> [{ socketId, player }]
const rooms = new Map();         // code -> { code, tc, colorPref, hostSocketId, hostPlayer, createdAt }
const matches = new Map();       // matchId -> Match
const socketToMatch = new Map(); // socketId -> matchId
const playerToMatch = new Map(); // playerId -> matchId (for reconnect)
const socketToPlayer = new Map();// socketId -> player

function removeFromQueues(socketId) {
  for (const [tc, list] of queues.entries()) {
    const idx = list.findIndex((entry) => entry.socketId === socketId);
    if (idx >= 0) {
      list.splice(idx, 1);
      return tc;
    }
  }
  return null;
}

function removeRoomBySocket(socketId) {
  for (const [code, room] of rooms.entries()) {
    if (room.hostSocketId === socketId) {
      rooms.delete(code);
      return code;
    }
  }
  return null;
}

function buildMatchPayload(match, myColor) {
  return {
    matchId: match.id,
    tc: match.tc,
    myColor,
    fen: match.engine.fen(),
    seq: match.seq,
    whiteMs: Math.max(0, Math.round(match.whiteMs)),
    blackMs: Math.max(0, Math.round(match.blackMs)),
    over: match.over,
    white: {
      username: match.white.player.username,
      rating: match.white.player.rating,
    },
    black: {
      username: match.black.player.username,
      rating: match.black.player.rating,
    },
  };
}

function syncClock(match) {
  if (match.over) return;
  const now = Date.now();
  const elapsed = Math.max(0, now - match.lastTick);
  match.lastTick = now;
  if (match.engine.turn === 'w') match.whiteMs = Math.max(0, match.whiteMs - elapsed);
  else match.blackMs = Math.max(0, match.blackMs - elapsed);
}

function startMatch(tcInput, p1SocketId, p1Player, p2SocketId, p2Player, colorPref = 'random') {
  const { tc, baseMs, incMs } = parseTC(tcInput);
  let p1White = Math.random() < 0.5;
  if (colorPref === 'w') p1White = true;
  else if (colorPref === 'b') p1White = false;

  const white = p1White ? { socketId: p1SocketId, player: p1Player, graceTimer: null } : { socketId: p2SocketId, player: p2Player, graceTimer: null };
  const black = p1White ? { socketId: p2SocketId, player: p2Player, graceTimer: null } : { socketId: p1SocketId, player: p1Player, graceTimer: null };

  const matchId = `m_${crypto.randomBytes(6).toString('hex')}`;
  const match = {
    id: matchId,
    tc,
    incMs,
    engine: new ChessEngine(),
    seq: 0,
    whiteMs: baseMs,
    blackMs: baseMs,
    lastTick: Date.now(),
    over: false,
    drawOfferBy: null,
    white,
    black,
  };

  matches.set(matchId, match);
  if (white.socketId) socketToMatch.set(white.socketId, matchId);
  if (black.socketId) socketToMatch.set(black.socketId, matchId);
  playerToMatch.set(white.player.id, matchId);
  playerToMatch.set(black.player.id, matchId);

  const wSock = io.sockets.sockets.get(white.socketId);
  const bSock = io.sockets.sockets.get(black.socketId);
  if (wSock) wSock.emit('match:found', buildMatchPayload(match, 'w'));
  if (bSock) bSock.emit('match:found', buildMatchPayload(match, 'b'));
  return match;
}

function endMatch(match, winner, reason) {
  if (!match || match.over) return;
  match.over = true;
  if (match.white.graceTimer) clearTimeout(match.white.graceTimer);
  if (match.black.graceTimer) clearTimeout(match.black.graceTimer);

  const { whiteDelta, blackDelta } = computeEloDelta(match.white.player.rating, match.black.player.rating, winner);
  const ev = {
    matchId: match.id,
    winner, // 'w', 'b', or null for draw
    reason,
    whiteMs: Math.max(0, Math.round(match.whiteMs)),
    blackMs: Math.max(0, Math.round(match.blackMs)),
    whiteDelta,
    blackDelta,
  };

  const wSock = match.white.socketId ? io.sockets.sockets.get(match.white.socketId) : null;
  const bSock = match.black.socketId ? io.sockets.sockets.get(match.black.socketId) : null;
  if (wSock) wSock.emit('match:ended', ev);
  if (bSock) bSock.emit('match:ended', ev);

  if (match.white.socketId) socketToMatch.delete(match.white.socketId);
  if (match.black.socketId) socketToMatch.delete(match.black.socketId);
  playerToMatch.delete(match.white.player.id);
  playerToMatch.delete(match.black.player.id);
  matches.delete(match.id);
}

// Health check endpoints
app.get('/', (_req, res) => {
  res.json({
    ok: true,
    service: 'CHESSVERSE Socket.IO Server',
    activeMatches: matches.size,
    openRooms: rooms.size,
    onlineSockets: io.engine.clientsCount,
  });
});

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// Periodically check active match clocks for timeout
setInterval(() => {
  for (const match of matches.values()) {
    if (match.over) continue;
    syncClock(match);
    if (match.whiteMs <= 0) endMatch(match, 'b', 'time expired');
    else if (match.blackMs <= 0) endMatch(match, 'w', 'time expired');
  }
}, 250);

// Clean up stale rooms older than 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.createdAt < cutoff) rooms.delete(code);
  }
}, 60_000);

// ---------------------------------------------------------------------------
// 4. SOCKET.IO EVENTS
// ---------------------------------------------------------------------------
io.on('connection', async (socket) => {
  const player = await resolveUser(socket.handshake.auth);
  socketToPlayer.set(socket.id, player);

  // Reconnect into an active match if same authenticated user returns
  if (!player.isGuest && playerToMatch.has(player.id)) {
    const matchId = playerToMatch.get(player.id);
    const match = matches.get(matchId);
    if (match && !match.over) {
      const side = match.white.player.id === player.id ? 'w' : 'b';
      const slot = side === 'w' ? match.white : match.black;
      const oppSlot = side === 'w' ? match.black : match.white;
      if (slot.graceTimer) {
        clearTimeout(slot.graceTimer);
        slot.graceTimer = null;
      }
      if (slot.socketId) socketToMatch.delete(slot.socketId);
      slot.socketId = socket.id;
      socketToMatch.set(socket.id, match.id);
      syncClock(match);
      socket.emit('match:reconnected', buildMatchPayload(match, side));
      const oppSock = oppSlot.socketId ? io.sockets.sockets.get(oppSlot.socketId) : null;
      if (oppSock) oppSock.emit('opponent:reconnected');
    }
  }

  socket.on('queue:join', ({ tc } = {}) => {
    const normalized = ALLOWED_TCS.has(tc) ? tc : '3+2';
    if (socketToMatch.has(socket.id)) {
      socket.emit('queue:error', { message: 'Already in an active match.' });
      return;
    }
    removeFromQueues(socket.id);
    removeRoomBySocket(socket.id);

    if (!queues.has(normalized)) queues.set(normalized, []);
    const list = queues.get(normalized);

    // Pair immediately if another live socket is waiting for this TC
    while (list.length > 0) {
      const waiting = list.shift();
      const waitingSock = io.sockets.sockets.get(waiting.socketId);
      if (waitingSock && waiting.socketId !== socket.id && !socketToMatch.has(waiting.socketId)) {
        startMatch(normalized, waiting.socketId, waiting.player, socket.id, player, 'random');
        return;
      }
    }

    list.push({ socketId: socket.id, player });
    socket.emit('queue:searching', { tc: normalized });
  });

  socket.on('queue:cancel', () => {
    removeFromQueues(socket.id);
    socket.emit('queue:cancelled');
  });

  socket.on('room:create', ({ tc, colorPref } = {}) => {
    if (socketToMatch.has(socket.id)) {
      socket.emit('room:error', { message: 'Finish your current match first.' });
      return;
    }
    removeFromQueues(socket.id);
    removeRoomBySocket(socket.id);

    let code = makeRoomCode();
    while (rooms.has(code)) code = makeRoomCode();

    const safeTC = ALLOWED_TCS.has(tc) ? tc : '5+0';
    const safeColor = colorPref === 'w' || colorPref === 'b' ? colorPref : 'random';
    rooms.set(code, {
      code,
      tc: safeTC,
      colorPref: safeColor,
      hostSocketId: socket.id,
      hostPlayer: player,
      createdAt: Date.now(),
    });
    socket.emit('room:created', { code, tc: safeTC });
  });

  socket.on('room:join', ({ code } = {}) => {
    const cleanCode = String(code || '').trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) {
      socket.emit('room:error', { message: 'Room not found or expired.' });
      return;
    }
    if (room.hostSocketId === socket.id) {
      socket.emit('room:error', { message: 'You cannot join your own room.' });
      return;
    }
    const hostSock = io.sockets.sockets.get(room.hostSocketId);
    if (!hostSock) {
      rooms.delete(cleanCode);
      socket.emit('room:error', { message: 'Room host is no longer online.' });
      return;
    }
    if (socketToMatch.has(socket.id)) {
      socket.emit('room:error', { message: 'Already in an active match.' });
      return;
    }
    removeFromQueues(socket.id);
    rooms.delete(cleanCode);
    startMatch(room.tc, room.hostSocketId, room.hostPlayer, socket.id, player, room.colorPref);
  });

  socket.on('room:cancel', ({ code } = {}) => {
    if (code) {
      const cleanCode = String(code).trim().toUpperCase();
      const room = rooms.get(cleanCode);
      if (room && room.hostSocketId === socket.id) rooms.delete(cleanCode);
    } else {
      removeRoomBySocket(socket.id);
    }
    socket.emit('room:cancelled');
  });

  socket.on('match:move', ({ matchId, from, to, promo, expectedSeq } = {}) => {
    const match = matches.get(matchId);
    if (!match || match.over) return;

    const myColor = match.white.socketId === socket.id ? 'w' : match.black.socketId === socket.id ? 'b' : null;
    if (!myColor) return;

    if (match.engine.turn !== myColor) {
      socket.emit('move:rejected', { reason: 'Not your turn.', fen: match.engine.fen(), seq: match.seq });
      return;
    }
    if (typeof expectedSeq === 'number' && expectedSeq !== match.seq) {
      socket.emit('move:rejected', { reason: 'Board out of sync.', fen: match.engine.fen(), seq: match.seq });
      return;
    }

    syncClock(match);
    if (match.whiteMs <= 0) { endMatch(match, 'b', 'time expired'); return; }
    if (match.blackMs <= 0) { endMatch(match, 'w', 'time expired'); return; }

    const snap = match.engine.makeMove(Number(from), Number(to), promo || null);
    if (!snap) {
      socket.emit('move:rejected', { reason: 'Illegal move.', fen: match.engine.fen(), seq: match.seq });
      return;
    }

    if (myColor === 'w') match.whiteMs += match.incMs;
    else match.blackMs += match.incMs;
    match.seq += 1;
    match.drawOfferBy = null;

    const status = match.engine.status();
    const moveEvent = {
      matchId: match.id,
      seq: match.seq,
      by: myColor,
      from: snap.from,
      to: snap.to,
      promo: snap.m.promo || null,
      piece: snap.piece,
      cap: snap.m.cap || null,
      castle: snap.m.castle || null,
      fen: snap.fenAfter,
      whiteMs: Math.max(0, Math.round(match.whiteMs)),
      blackMs: Math.max(0, Math.round(match.blackMs)),
      status,
    };

    const wSock = match.white.socketId ? io.sockets.sockets.get(match.white.socketId) : null;
    const bSock = match.black.socketId ? io.sockets.sockets.get(match.black.socketId) : null;
    if (wSock) wSock.emit('match:moved', moveEvent);
    if (bSock) bSock.emit('match:moved', moveEvent);

    if (status.over) endMatch(match, status.winner, status.type);
  });

  socket.on('match:draw_offer', ({ matchId } = {}) => {
    const match = matches.get(matchId);
    if (!match || match.over) return;
    const myColor = match.white.socketId === socket.id ? 'w' : match.black.socketId === socket.id ? 'b' : null;
    if (!myColor) return;
    match.drawOfferBy = myColor;
    const oppSocketId = myColor === 'w' ? match.black.socketId : match.white.socketId;
    const oppSock = oppSocketId ? io.sockets.sockets.get(oppSocketId) : null;
    if (oppSock) oppSock.emit('match:draw_offered');
  });

  socket.on('match:draw_respond', ({ matchId, accept } = {}) => {
    const match = matches.get(matchId);
    if (!match || match.over || !match.drawOfferBy) return;
    const myColor = match.white.socketId === socket.id ? 'w' : match.black.socketId === socket.id ? 'b' : null;
    if (!myColor || myColor === match.drawOfferBy) return;

    const offererSocketId = match.drawOfferBy === 'w' ? match.white.socketId : match.black.socketId;
    match.drawOfferBy = null;
    if (accept) {
      endMatch(match, null, 'agreement');
    } else {
      const offererSock = offererSocketId ? io.sockets.sockets.get(offererSocketId) : null;
      if (offererSock) offererSock.emit('match:draw_declined');
    }
  });

  socket.on('match:resign', ({ matchId } = {}) => {
    const match = matches.get(matchId);
    if (!match || match.over) return;
    const myColor = match.white.socketId === socket.id ? 'w' : match.black.socketId === socket.id ? 'b' : null;
    if (!myColor) return;
    syncClock(match);
    endMatch(match, myColor === 'w' ? 'b' : 'w', 'resignation');
  });

  socket.on('disconnect', () => {
    removeFromQueues(socket.id);
    removeRoomBySocket(socket.id);
    socketToPlayer.delete(socket.id);

    const matchId = socketToMatch.get(socket.id);
    socketToMatch.delete(socket.id);
    if (!matchId) return;

    const match = matches.get(matchId);
    if (!match || match.over) return;

    const side = match.white.socketId === socket.id ? 'w' : 'b';
    const slot = side === 'w' ? match.white : match.black;
    const oppSlot = side === 'w' ? match.black : match.white;
    slot.socketId = null;

    const oppSock = oppSlot.socketId ? io.sockets.sockets.get(oppSlot.socketId) : null;
    if (oppSock) oppSock.emit('opponent:disconnected', { graceMs: DISCONNECT_GRACE_MS });

    slot.graceTimer = setTimeout(() => {
      if (!match.over && !slot.socketId) {
        syncClock(match);
        endMatch(match, side === 'w' ? 'b' : 'w', 'abandonment');
      }
    }, DISCONNECT_GRACE_MS);
  });
});

server.listen(PORT, () => {
  console.log(`CHESSVERSE Socket.IO server listening on port ${PORT}`);
});

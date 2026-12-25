// Claude's "room" for a page outside Claude: the same calls, over PeerJS.
// Load order: peerjs.min.js, then <script src="room.js" data-game="SLUG"></script>, then the game.
// The first browser in a room passes everyone's messages on. If it leaves, another takes over.
(() => {
  const Peer = window.Peer, GAME = document.currentScript.dataset.game;
  if (window.claude && window.claude.use) return;
  const BEAT = 3000, DEAD = 12000, OFF = () => {};
  const copy = x => x === undefined ? undefined : JSON.parse(JSON.stringify(x));
  const err = (code, message) => Object.assign(new Error(message || code), { code });
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => 'abcdefghjkmnpqrstvwxyz234567'[b % 28]).join('');
  const ME = newId(); // one label per open page, as in Claude

  function open(name) {
    const hubId = GAME + '-' + name;
    const all = new Map();      // peer id -> frozen Peer, me included
    const links = new Map();    // while passing messages on: peer id -> {conn, seen}
    const peerFns = new Set(), topicFns = new Set(), connFns = new Set();
    let snap = Object.freeze([]), mine = {}, up = false, gone = false, hub = false;
    let pj = null, link = null, seen = 0, turn = 0, retry = 0, sendT = 0, tellT = 0, admitted = OFF;

    const put = (c, m) => { if (c && c.open) try { c.send(m); } catch (e) { /* closing */ } };
    const relay = (m, not) => links.forEach((l, id) => { if (id !== not) put(l.conn, m); });
    const changed = () => { snap = Object.freeze([...all.values()]); if (!tellT) tellT = setTimeout(tell, 16); };
    const set = (id, p) => {
      const isMe = id === ME;
      all.set(id, Object.freeze({ peer: id, by: null, isMe, sameTab: isMe, kind: 'viewer', guest: false, presence: Object.freeze(p && typeof p === 'object' ? p : {}), updatedAt: Date.now() }));
      changed();
    };
    const del = id => { if (id !== ME && all.delete(id)) changed(); };
    function tell() {
      tellT = 0;
      for (const l of [...peerFns]) {
        const joined = [], updated = [], left = [], now = new Map(snap.map(p => [p.peer, p]));
        now.forEach((p, id) => { const o = l.last.get(id); if (!o) joined.push(p); else if (o !== p) updated.push(p); });
        l.last.forEach((p, id) => { if (!now.has(id)) left.push(p); });
        l.last = now;
        if (l.first || joined.length || updated.length || left.length) { l.first = false; call(l.fn, { peers: snap, joined, left, updated }); }
      }
    }
    const call = (fn, a) => { try { fn(a); } catch (e) { console.error(e); } };
    const hear = (id, topic, data) => { const from = all.get(id); if (from) topicFns.forEach(l => { if (l.topic === topic) call(l.fn, { ...from, topic, data }); }); };
    const setUp = v => { if (up !== v) { up = v; connFns.forEach(fn => call(fn, v)); } if (v) admitted(); };

    function again() { // the connection is gone: start over, sometimes as the one who passes messages on
      if (gone) return;
      const old = pj; turn++; pj = link = null; hub = false; links.clear(); if (old) old.destroy();
      setUp(false); clearTimeout(retry); retry = setTimeout(start, 300 + Math.random() * 1200);
    }
    function start() {
      const t = ++turn, p = pj = new Peer(hubId, opts()); seen = Date.now();
      p.on('open', () => {
        if (t !== turn || hub) return;
        hub = true; [...all.keys()].forEach(del); setUp(true);
      });
      p.on('connection', c => {
        let id = null;
        c.on('data', d => {
          if (t !== turn || !d || typeof d !== 'object') return;
          if (d.t === 'hi' && !id) {
            const nid = String(d.id);
            if (!/^[a-z0-9]{16}$/.test(nid) || nid === ME || links.has(nid)) { c.close(); return; }
            id = nid; links.set(id, { conn: c, seen: Date.now() }); set(id, d.p);
            put(c, { t: 'all', list: snap.map(x => [x.peer, x.presence]) }); relay({ t: 'p', id, p: d.p }, id);
          } else if (id && links.has(id)) {
            links.get(id).seen = Date.now();
            if (d.t === 'p') { set(id, d.p); relay({ t: 'p', id, p: d.p }, id); }
            else if (d.t === 'e') { hear(id, d.topic, d.data); relay({ t: 'e', id, topic: d.topic, data: d.data }, id); }
            else if (d.t === 'bye') drop(id);
          }
        });
        c.on('close', () => { if (t === turn && id && links.has(id) && links.get(id).conn === c) drop(id); });
      });
      p.on('disconnected', () => { if (t === turn && hub) setTimeout(() => { if (t === turn && !p.destroyed && p.disconnected) p.reconnect(); }, 1000); });
      p.on('error', e => {
        if (t !== turn) return;
        if (e.type === 'unavailable-id' && !hub) { p.destroy(); follow(); }
        else if (!hub || e.type === 'unavailable-id') again();
      });
    }
    function drop(id) { const l = links.get(id); links.delete(id); if (l) l.conn.close(); del(id); relay({ t: 'x', id }); }
    function follow() {
      const t = ++turn, p = pj = new Peer(opts()); seen = Date.now();
      p.on('error', () => { if (t === turn && !(link && link.open)) again(); });
      p.on('open', () => {
        if (t !== turn || link) return;
        const c = link = p.connect(hubId, { reliable: true });
        c.on('open', () => put(c, { t: 'hi', id: ME, p: mine }));
        c.on('close', () => { if (t === turn) again(); });
        c.on('data', d => {
          if (t !== turn || !d) return;
          seen = Date.now();
          if (d.t === 'all') {
            const ids = new Set(d.list.map(x => x[0]));
            [...all.keys()].forEach(id => { if (!ids.has(id)) del(id); });
            d.list.forEach(([id, p]) => { if (id !== ME) set(id, p); });
            put(c, { t: 'p', p: mine }); setUp(true);
          } else if (d.t === 'p') set(d.id, d.p);
          else if (d.t === 'x') del(d.id);
          else if (d.t === 'e') hear(d.id, d.topic, d.data);
          else if (d.t === 'bye') again();
        });
      });
    }
    const check = () => {
      const now = Date.now();
      if (hub) { relay({ t: 'beat' }); links.forEach((l, id) => { if (now - l.seen > DEAD) drop(id); }); }
      else { put(link, { t: 'beat' }); if (pj && now - seen > DEAD) again(); }
    };
    const beat = setInterval(check, BEAT);
    const wake = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', wake);
    const bye = () => { if (hub) relay({ t: 'bye' }); else put(link, { t: 'bye' }); };
    addEventListener('pagehide', bye);

    const sub = (set, item) => { set.add(item); return () => { set.delete(item); }; };
    const dead = () => Promise.reject(err('invalid_argument', 'You left this room.'));
    set(ME, {});
    const room = {
      name,
      presence(patch) {
        if (gone) return dead();
        mine = { ...mine, ...copy(patch) };
        for (const k in mine) if (mine[k] === null) delete mine[k];
        set(ME, mine);
        if (!sendT) sendT = setTimeout(() => { sendT = 0; if (hub) relay({ t: 'p', id: ME, p: mine }); else put(link, { t: 'p', p: mine }); }, 33);
        return Promise.resolve();
      },
      emit(topic, data) {
        if (gone) return dead();
        if (up) { data = copy(data); setTimeout(() => hear(ME, topic, data)); if (hub) relay({ t: 'e', id: ME, topic, data }); else put(link, { t: 'e', topic, data }); }
        return Promise.resolve();
      },
      on: (topic, fn) => sub(topicFns, { topic, fn }),
      peers: () => snap,
      onPeers(fn) { const off = sub(peerFns, { fn, last: new Map(), first: true }); if (!tellT) tellT = setTimeout(tell, 16); return off; },
      connected: () => up,
      onConnection(fn) { const f = v => fn(v); setTimeout(() => { if (connFns.has(f)) call(f, up); }); return sub(connFns, f); },
      leave() {
        if (!gone) {
          bye(); gone = true; turn++; up = false; clearInterval(beat); clearTimeout(retry);
          document.removeEventListener('visibilitychange', wake); removeEventListener('pagehide', bye);
          peerFns.clear(); topicFns.clear(); connFns.clear(); rooms.delete(name);
          const p = pj; setTimeout(() => { if (p) p.destroy(); }, 200);
        }
        return Promise.resolve();
      }
    };
    const ready = new Promise((ok, no) => {
      const timer = setTimeout(() => { room.leave(); no(err('upstream_error', 'Could not connect.')); }, 25000);
      admitted = () => { clearTimeout(timer); ok(room); };
    });
    start();
    return { room, ready };
  }

  const opts = () => Object.assign({ debug: 0 }, window.PEER_OPTS || {});
  const rooms = new Map();
  const get = name => { if (!rooms.has(name)) rooms.set(name, open(name)); return rooms.get(name); };
  // calls made straight on the room, with no join, reach everyone who has the game open
  const lobby = () => { const r = get('lobby-all'); r.ready.catch(OFF); return r.room; };
  const space = {
    join: name => /^[a-z0-9][a-z0-9_.-]{0,47}$/.test(name) ? get(name).ready : Promise.reject(err('invalid_argument', 'Bad room name.')),
    sendToClaudeSession: () => Promise.reject(err('claude_unavailable')),
    canSendToClaudeSession: () => Promise.resolve('off')
  };
  for (const k of ['presence', 'emit', 'on', 'peers', 'onPeers', 'connected', 'onConnection']) space[k] = (...a) => lobby()[k](...a);
  window.claude = { use: what => Promise.resolve(what === 'room' && Peer && GAME ? space : null) };
})();

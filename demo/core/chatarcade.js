/* =============================================================
   CHAT ARCADE — core runtime
   Anonymous Twitch chat client + widget helpers.
   No login, no API key, no server. Runs from a local file.
   ============================================================= */
(function (global) {
  'use strict';

  var CA = {};

  /* ---------- URL options ---------------------------------- */
  var qs = new URLSearchParams(location.search);

  CA.opt = function (k, d) { var v = qs.get(k); return v === null || v === '' ? d : v; };
  CA.num = function (k, d) { var v = parseFloat(qs.get(k)); return isNaN(v) ? d : v; };
  CA.bool = function (k, d) {
    var v = qs.get(k);
    if (v === null || v === '') return d;
    return v === '1' || v === 'true' || v === 'yes' || v === 'on';
  };

  CA.channel = String(CA.opt('channel', '')).trim().toLowerCase().replace(/^#/, '');
  CA.demo = CA.bool('demo', false);

  /* Paid copies run from disk (file://). Anything served over http(s)
     is the public demo and gets a permanent watermark. */
  CA.isDemoBuild = location.protocol !== 'file:';

  /* ---------- tiny DOM helpers ----------------------------- */
  CA.el = function (tag, cls, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  };
  CA.rand = function (a, b) { return a + Math.random() * (b - a); };
  CA.pick = function (arr) { return arr[(Math.random() * arr.length) | 0]; };
  CA.clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  CA.esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  /* Twitch name colors are often too dark on a dark overlay. Lift them. */
  CA.readableColor = function (hex) {
    if (!hex || hex[0] !== '#' || hex.length !== 7) return '#9fe6ff';
    var r = parseInt(hex.substr(1, 2), 16),
        g = parseInt(hex.substr(3, 2), 16),
        b = parseInt(hex.substr(5, 2), 16);
    var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (lum >= 0.45) return hex;
    var f = 0.45 / Math.max(lum, 0.05);
    var m = function (x) { return Math.min(255, Math.round(x * f)); };
    return '#' + [m(r), m(g), m(b)].map(function (x) {
      return x.toString(16).padStart(2, '0');
    }).join('');
  };

  /* ---------- IRCv3 tag parsing ---------------------------- */
  function parseTags(raw) {
    var out = {};
    raw.split(';').forEach(function (pair) {
      var i = pair.indexOf('=');
      var k = i < 0 ? pair : pair.slice(0, i);
      var v = i < 0 ? '' : pair.slice(i + 1);
      out[k] = v.replace(/\\s/g, ' ').replace(/\\:/g, ';').replace(/\\\\/g, '\\');
    });
    return out;
  }

  var EMOTE_CDN = 'https://static-cdn.jtvnw.net/emoticons/v2/';

  /* Twitch emote ranges are code-point indexed, not UTF-16 indexed. */
  function extractEmotes(tag, text) {
    var list = [];
    if (!tag) return list;
    var cp = Array.from(text);
    tag.split('/').forEach(function (chunk) {
      var parts = chunk.split(':');
      if (parts.length < 2) return;
      var id = parts[0];
      parts[1].split(',').forEach(function (range) {
        var se = range.split('-');
        var s = parseInt(se[0], 10), e = parseInt(se[1], 10);
        if (isNaN(s) || isNaN(e)) return;
        list.push({
          id: id,
          name: cp.slice(s, e + 1).join(''),
          start: s,
          end: e,
          url: EMOTE_CDN + id + '/default/dark/3.0'
        });
      });
    });
    return list;
  }

  /* ---------- 7TV / BTTV / FFZ emotes ----------------------
     All three expose public, CORS-friendly endpoints that need no
     key. The channel's numeric id arrives free in the ROOMSTATE tag,
     so we can load a channel's whole emote set without an API token.
     ---------------------------------------------------------- */
  var thirdParty = Object.create(null);
  CA.thirdPartyCount = 0;

  function addEmote(name, url) {
    if (!name || !url || thirdParty[name]) return;
    thirdParty[name] = url.indexOf('//') === 0 ? 'https:' + url : url;
    CA.thirdPartyCount++;
  }

  function loadThirdParty(roomId) {
    if (!CA.bool('emotes3p', true)) return;
    var get = function (u) { return fetch(u).then(function (r) { return r.json(); }); };

    var sevenTv = function (d) {
      var list = (d && d.emotes) || (d && d.emote_set && d.emote_set.emotes) || [];
      list.forEach(function (e) {
        var host = e.data && e.data.host;
        addEmote(e.name, host ? host.url + '/2x.webp' : 'https://cdn.7tv.app/emote/' + e.id + '/2x.webp');
      });
    };
    var bttv = function (list) {
      (list || []).forEach(function (e) {
        addEmote(e.code, 'https://cdn.betterttv.net/emote/' + e.id + '/2x');
      });
    };

    get('https://7tv.io/v3/emote-sets/global').then(sevenTv).catch(noop);
    get('https://api.betterttv.net/3/cached/emotes/global').then(bttv).catch(noop);

    if (!roomId) return;
    get('https://7tv.io/v3/users/twitch/' + roomId).then(sevenTv).catch(noop);
    get('https://api.betterttv.net/3/cached/users/twitch/' + roomId).then(function (d) {
      bttv(d.channelEmotes); bttv(d.sharedEmotes);
    }).catch(noop);
    get('https://api.frankerfacez.com/v1/room/id/' + roomId).then(function (d) {
      Object.keys(d.sets || {}).forEach(function (k) {
        (d.sets[k].emoticons || []).forEach(function (e) {
          var u = e.urls && (e.urls['2'] || e.urls['1']);
          addEmote(e.name, u);
        });
      });
    }).catch(noop);
  }
  function noop() {}

  /* Words that match a 7TV/BTTV/FFZ emote become emotes too. */
  function withThirdParty(words, emotes) {
    if (!CA.thirdPartyCount) return emotes;
    for (var i = 0; i < words.length && emotes.length < 16; i++) {
      var u = thirdParty[words[i]];
      if (u) emotes.push({ id: words[i], name: words[i], start: -1, end: -1, url: u });
    }
    return emotes;
  }

  /* ---------- message bus ---------------------------------- */
  var msgHandlers = [];
  var cmdHandlers = {};

  CA.onMessage = function (fn) { msgHandlers.push(fn); };
  CA.onCommand = function (cmd, fn) {
    cmdHandlers[String(cmd).toLowerCase()] = fn;
  };

  function dispatch(m) {
    for (var i = 0; i < msgHandlers.length; i++) {
      try { msgHandlers[i](m); } catch (e) { console.error(e); }
    }
    if (m.command && cmdHandlers[m.command]) {
      try { cmdHandlers[m.command](m); } catch (e) { console.error(e); }
    }
  }

  /* ---------- per-user cooldown ---------------------------- */
  CA.cooldown = function (seconds) {
    var seen = Object.create(null);
    return function (user) {
      var now = Date.now(), ms = seconds * 1000;
      if (seen[user] && now - seen[user] < ms) return false;
      seen[user] = now;
      return true;
    };
  };

  /* ---------- status pill --------------------------------- */
  var pill;
  function status(text, kind) {
    if (!CA.bool('status', true)) return;
    if (!pill) {
      pill = CA.el('div', 'ca-status', document.body);
    }
    pill.textContent = text;
    pill.dataset.kind = kind || '';
    clearTimeout(pill._t);
    if (kind === 'ok') {
      pill._t = setTimeout(function () { pill.classList.add('ca-hide'); }, 4000);
    } else {
      pill.classList.remove('ca-hide');
    }
  }
  CA.status = status;

  /* ---------- watermark ------------------------------------ */
  function watermark() {
    if (!CA.isDemoBuild) return;
    var w = CA.el('div', 'ca-watermark', document.body);
    /* Full domain on purpose: someone watching another streamer reads this
       and types it from memory. Half a name gets them nowhere. */
    w.innerHTML = '<b>CHAT&nbsp;ARCADE</b><span>' + (global.CA_SITE || 'chatarcade.app') + '</span>';
  }

  /* ---------- demo chatter simulator ----------------------- */
  var DEMO_NAMES = ['Nyx_', 'pixelgoblin', 'Marta_TV', 'kev1n', 'ZeroCool', 'lunaaa', 'DrPepe',
    'sanchopanza', 'gg_izi', 'toastie', 'Vandal', 'mimi_', 'Krrrsh', 'notabot', 'elsuso',
    'Bricky', 'ana.exe', 'TurboMike', 'rrrrrr', 'Chispas'];
  var DEMO_COLORS = ['#ff4a4a', '#3fd0ff', '#8bff5a', '#ffd166', '#c77dff', '#ff8fab', '#00e0c6'];
  var DEMO_EMOTES = ['305954156', '25', '1902', '354', '245', '30259',
                     '425618', '114836', '58765', '81103', '307609404', '160394'];
  var DEMO_CHAT = ['LETSGO', 'jajaja', 'que crack', 'no me lo creo', 'pog', 'gg', 'buenardo',
    'primera vez aqui', 'sube el volumen', 'que juego es este'];

  CA.demoLine = function () { return CA.pick(DEMO_CHAT); };

  /* Widgets call CA.demoScript(fn) to say what fake chat should type. */
  var demoScript = null;
  CA.demoScript = function (fn) { demoScript = fn; };

  function startDemo() {
    status('DEMO MODE — fake chat', 'ok');
    /* &demorate=3 makes the fake chat three times busier. Default speed is
       roughly a 100-viewer channel; crank it to see what a busy one does. */
    var rate = Math.max(0.2, CA.num('demorate', 1));
    var tick = function () {
      var user = CA.pick(DEMO_NAMES) + ((Math.random() < 0.3) ? ((Math.random() * 90 + 10) | 0) : '');
      var text = demoScript ? demoScript() : CA.demoLine();
      if (text != null) fakeMessage(user, text);
      setTimeout(tick, CA.rand(220, 900) / rate);
    };
    setTimeout(tick, 400);
  }

  function fakeMessage(user, text) {
    var emotes = [];
    if (Math.random() < 0.45) {
      var id = CA.pick(DEMO_EMOTES);
      emotes.push({ id: id, name: 'Kappa', start: 0, end: 4, url: EMOTE_CDN + id + '/default/dark/3.0' });
    }
    dispatch({
      user: user,
      userId: 'demo-' + user,
      color: CA.readableColor(CA.pick(DEMO_COLORS)),
      text: text,
      words: text.split(/\s+/),
      command: text[0] === '!' ? text.split(/\s+/)[0].toLowerCase() : null,
      args: text.split(/\s+/).slice(1),
      emotes: withThirdParty(text.split(/\s+/), emotes),
      isMod: Math.random() < 0.08,
      isSub: Math.random() < 0.3,
      isBroadcaster: false
    });
  }
  CA.fakeMessage = fakeMessage;

  /* ---------- Twitch IRC over WebSocket -------------------- */
  var ws, retry = 0, closedByUs = false, roomLoaded = false;

  function connect() {
    if (!CA.channel) {
      status('No channel set — add ?channel=yourname to the URL', 'err');
      return;
    }
    status('Connecting to #' + CA.channel + '…');
    ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');

    ws.onopen = function () {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send('NICK justinfan' + ((Math.random() * 80000 + 1000) | 0));
      ws.send('JOIN #' + CA.channel);
    };

    ws.onmessage = function (ev) {
      ev.data.split('\r\n').forEach(handleLine);
    };

    ws.onerror = function () { status('Connection error', 'err'); };

    ws.onclose = function () {
      if (closedByUs) return;
      retry++;
      var wait = Math.min(30000, 1000 * Math.pow(1.7, retry));
      status('Disconnected — retrying in ' + Math.round(wait / 1000) + 's', 'err');
      setTimeout(connect, wait);
    };
  }

  function handleLine(line) {
    if (!line) return;

    if (line.indexOf('PING') === 0) { ws.send('PONG :tmi.twitch.tv'); return; }

    var tags = {};
    if (line[0] === '@') {
      var sp = line.indexOf(' ');
      tags = parseTags(line.slice(1, sp));
      line = line.slice(sp + 1);
    }

    if (line.indexOf(' 001 ') > -1) { retry = 0; }
    if (line.indexOf('ROOMSTATE') > -1 && tags['room-id'] && !roomLoaded) {
      roomLoaded = true;
      loadThirdParty(tags['room-id']);
    }
    if (line.indexOf(' JOIN ') > -1 && line.indexOf('justinfan') > -1) {
      retry = 0;
      status('Live on #' + CA.channel, 'ok');
      return;
    }
    if (line.indexOf('Login authentication failed') > -1) {
      status('Twitch rejected the connection', 'err');
      return;
    }

    var m = line.match(/^:([^!]+)![^ ]+ PRIVMSG #[^ ]+ :([\s\S]*)$/);
    if (!m) return;

    var user = tags['display-name'] || m[1];
    var text = m[2].replace(//g, '').replace(/^ACTION /, '').trim();
    var words = text.split(/\s+/);
    var badges = tags.badges || '';

    dispatch({
      user: user,
      userId: tags['user-id'] || m[1],
      color: CA.readableColor(tags.color),
      text: text,
      words: words,
      command: text[0] === '!' ? words[0].toLowerCase() : null,
      args: words.slice(1),
      emotes: withThirdParty(words, extractEmotes(tags.emotes, text)),
      isMod: tags.mod === '1' || badges.indexOf('moderator') > -1,
      isSub: tags.subscriber === '1',
      isBroadcaster: badges.indexOf('broadcaster') > -1
    });
  }

  CA.disconnect = function () { closedByUs = true; if (ws) ws.close(); };

  /* ---------- boot ----------------------------------------- */
  CA.start = function () {
    watermark();
    if (CA.demo || !CA.channel) startDemo();
    if (CA.channel) connect();
  };

  /* Auto-start once the widget script has registered its handlers. */
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(CA.start, 0);
  });

  global.CA = CA;
})(window);

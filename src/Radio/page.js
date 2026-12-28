// Radio's web half. Runs in Root.html, the document every game page iframe sits in. Adds a Radio tab to the game's
// record player screen (UI/MusicPanel/MusicPanel.html): a now playing bar, station lists, a search box, the music folder
// and a link box, drawn with the Toolkit's shared look (window.ExiledLook). Talks to the plugin through Exiled's
// Toolkit's page API (etk.send("slmod|radio|", "<verb>")) and is driven by window.__slradio.
(function () {
  if (window.__slradio) return;

  var PREFIX = 'slmod|radio|';
  // The name the plugin's own UI size setting is set under in the Toolkit.
  var UI_SIZE_NAME = 'Radio';
  // The game's record player screen, by its iframe's address.
  var MUSIC_PAGE = /MusicPanel\.html/;
  var STYLE_ID = 'slr-style';
  // Marks everything drawn on the record player screen, so a rebuild can take it all off first.
  var OURS = 'slr-ours';
  // The lists, in the order their tabs show. Search is drawn by the page alone until the player searches.
  var LISTS = ['popular', 'china', 'chinese', 'favorites', 'music', 'search'];
  // Rows drawn at first, and added each time the list is scrolled near its end.
  var ROW_STEP = 60;
  // A slider drag sends the volume at most this often; the last value always goes when it is let go.
  var VOLUME_MS = 100;
  // The game's record player, as seen from the record player screen's own page.
  var PLAYER_ICON = '../../Res/Furniture/UI_Item_Icon_changpianji.png';
  var FIND_SVG = '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6"></circle><path d="M15 15l5 5"></path></svg>';
  var STAR_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"></path></svg>';

  // The shared look. It travels ahead of this script.
  var look = window.ExiledLook;
  // What the plugin last sent: the now playing bar, the list on screen and the starred station ids.
  var now = null;
  var list = null;
  var stars = {};
  var starCount = 0;
  // The player's side: Records or Radio, the list tab, the text in the boxes, and how many rows to draw. Kept
  // while the game is running, so the screen opens the way it was left.
  var ui = { isRadio: false, tab: null, query: '', filter: '', link: '', linkVersion: 0, filterVersion: 0, limit: ROW_STEP };
  // Bumped whenever what the screen shows may have changed. A page drawn at this version is left alone.
  var version = 0;
  var lastWords = null;
  var isTyping = false;
  var volumeTimer = 0;
  var sentVolume = -1;
  var reported = {};
  // The Toolkit's page API (window.ExiledToolkit). The game can run its script after this one, so this stays null
  // until it has; the record player screen check and the messages to the plugin start then.
  var etk = null;
  // The Toolkit's check of the game's record player screen, which hands each one shown to patchPage.
  var watch = null;

  // The plugin hands the words over before its first call, so a missing one only shows its key. A word with a form
  // for one is a count, and its first fill-in is the number.
  function say(key) {
    var words = window.__slradioWords || {};
    var args = Array.prototype.slice.call(arguments, 1);

    if (words[key + '.one'] !== undefined) return window.ExiledText.countNamed.apply(null, [words, key, Number(args[0])].concat(args.slice(1)));

    var text = words[key] || key;

    for (var i = 0; i < args.length; i++) text = text.split('{' + i + '}').join(String(args[i]));

    return text;
  }

  // Through the Toolkit's bridge. Nothing goes before its page API is there; the page says it is ready once it is.
  function send(message) {
    if (etk) etk.send(PREFIX, message);
  }

  // A page error, told to the plugin's log once, so a game update that reshaped the screen shows up there.
  function report(where, e) {
    var text = where + ': ' + (e && e.message ? e.message : String(e));

    if (reported[text]) return;

    reported[text] = true;
    send('diag|' + text);
  }

  // Free text goes URI-encoded, so it never holds the plugin's separator.
  function enc(text) {
    return encodeURIComponent(String(text));
  }

  function pad(n) {
    var text = String(n);

    return text.length < 2 ? '0' + text : text;
  }

  function toggle(node, name, isOn) {
    if (node.classList.contains(name) !== isOn) node.classList.toggle(name, isOn);
  }

  // ---------- API ----------

  // The now playing bar: on, here, kind, id, song, name, title, status, arg, tone, volume, canNext.
  function setNow(data) {
    now = data || null;
    changed();
  }

  // The list: tab, loading, query, note, noteArg, folder, rows. A list for a tab the player has not opened (a search
  // they have not sent yet) is held until they come back to it.
  function setList(data) {
    if (!data) return;

    if (!list || list.tab !== data.tab || list.query !== data.query) ui.limit = ROW_STEP;

    list = data;

    if (!(ui.tab === 'search' && data.tab !== 'search')) ui.tab = data.tab;

    changed();
  }

  function setFavorites(ids) {
    stars = {};
    (ids || []).forEach(function (id) { stars[id] = true; });
    starCount = Object.keys(stars).length;
    changed();
  }

  // The clipboard's text, for the link box.
  function pasted(text) {
    ui.link = String(text == null ? '' : text);
    ui.linkVersion++;
    changed();
  }

  // Something the screen draws from changed: every record player screen shown is drawn now rather than at the next
  // check.
  function changed() {
    version++;

    if (watch) watch.refresh();
  }

  // ---------- the record player screen ----------

  // The record player screen is a same-origin iframe, so its document can be reached from here. The game loads it
  // afresh each time the screen opens. False asks the Toolkit to hand it over again, until the game has drawn it.
  function patchPage(doc, frame) {
    var words = window.__slradioWords;

    if (words !== lastWords) {
      lastWords = words;
      version++;
    }

    try {
      return draw(pageOf(doc, frame));
    } catch (e) {
      report('drawing the record player screen', e);

      return false;
    }
  }

  function pageOf(doc, frame) {
    return doc.__slrPage || (doc.__slrPage = { doc: doc, frame: frame, win: frame.contentWindow, parts: null, drawn: -1, isNew: true, isShown: false, words: null, link: -1, filter: -1, grow: null, listKey: null });
  }

  function draw(p) {
    var parts = partsOf(p);

    if (!parts) return false;

    // A screen opened on the record player the radio plays on starts on the Radio tab. The game makes a new page each
    // time the screen opens, and the plugin let go of the keyboard when the last one closed.
    if (p.isNew) {
      p.isNew = false;
      isTyping = false;

      if (now && now.on && now.here) ui.isRadio = true;
    }

    if (p.drawn === version) return true;

    p.drawn = version;
    toggle(parts.panel, 'slr-on', ui.isRadio);
    drawSwitch(p);

    if (ui.isRadio) {
      // The first look at the Radio tab on this screen asks the plugin for everything.
      if (!p.isShown) {
        p.isShown = true;
        send('show');
      }

      drawRadio(p);
    }

    return true;
  }

  // The game's panel and the parts added to it, searched for again only when the game dropped one.
  function partsOf(p) {
    var parts = p.parts;

    if (parts && parts.panel.isConnected && parts.switcher.parentNode === parts.panel && parts.view.parentNode === parts.panel) return parts;

    var doc = p.doc;
    var panel = doc.querySelector('.panel');
    var head = panel ? panel.querySelector('.head') : null;

    p.parts = null;
    p.hasMore = false;
    p.drawn = -1;
    p.words = null;
    p.link = -1;
    p.filter = -1;
    p.listKey = null;
    if (p.grow) p.grow.stop();
    p.grow = null;

    if (!panel || !head || !panel.parentNode) return null;

    doc.querySelectorAll('.' + OURS).forEach(function (node) { node.remove(); });
    look.dress(doc);
    etk.addStyle(doc, STYLE_ID, PAGE_CSS);
    panel.classList.add('slr-panel');
    panel.parentNode.classList.add('slr-wrap');

    var el = function (tag, className, text) { return look.el(doc, tag, className, text); };
    // A button, or a clickable row. The record player screen takes every click while it is open, so data-interactive
    // only matters if the game ever moves it to the pages that pass clicks through.
    var button = function (className, name, arg, word) {
      var node = el('button', className);

      node.setAttribute('data-interactive', '');
      node.setAttribute('data-act', name);

      if (arg != null) node.setAttribute('data-arg', arg);

      if (word) labels.push([node, word]);

      return node;
    };
    var box = function (className, hint, max) {
      var node = el('input', className);

      node.type = 'text';
      node.maxLength = max;
      node.setAttribute('data-interactive', '');
      hints.push([node, hint]);

      return node;
    };
    var find = function (className, input) {
      var node = el('div', 'ex-find ' + className);

      node.innerHTML = FIND_SVG;
      node.appendChild(input);

      return node;
    };
    var add = function (parent, nodes) {
      nodes.forEach(function (node) { parent.appendChild(node); });

      return parent;
    };
    var labels = [];
    var hints = [];

    var switcher = el('div', 'slr-switch ex-ui ' + OURS);
    var modes = [button('ex-tab slr-mode', 'mode', 'records', 'tabRecords'), button('ex-tab slr-mode', 'mode', 'radio', 'tabRadio')];
    var here = el('div', 'slr-here');

    add(switcher, [add(el('div', 'ex-tabs slr-modes'), modes), here]);
    switcher.addEventListener('click', onClick);
    panel.insertBefore(switcher, head.nextSibling);

    var parts = {
      panel: panel,
      switcher: switcher,
      modes: modes,
      here: here,
      view: el('div', 'slr-view ex-ui ' + OURS),
      name: el('div', 'slr-nm'),
      title: el('div', 'slr-line'),
      status: el('div', 'slr-line'),
      elsewhere: el('div', 'slr-line'),
      star: starButton(button('slr-star', 'fav')),
      previous: button('ex-btn', 'previous', null, 'previous'),
      next: button('ex-btn', 'next', null, 'next'),
      stop: button('ex-btn', 'stop', null, 'stop'),
      slider: el('input', 'slr-slider'),
      volume: el('b', 'slr-vn'),
      tabs: el('div', 'ex-chips slr-tabs'),
      query: box('slr-query', 'searchHint', 200),
      filter: box('slr-filter', 'searchHint', 200),
      again: button('ex-btn slr-again', 'again', null, 'tryAgain'),
      noteText: el('span', ''),
      note: el('div', 'slr-note'),
      list: el('div', 'ex-scroll slr-list'),
      link: box('ex-in slr-url', 'linkHint', 2048),
      labels: labels,
      hints: hints
    };
    var view = parts.view;
    var plate = el('div', 'ex-plate slr-plate');
    var volumeWord = el('span', '');

    labels.push([volumeWord, 'volume']);
    look.img(plate.appendChild(el('img')), PLAYER_ICON);
    parts.slider.type = 'range';
    parts.slider.setAttribute('min', '0');
    parts.slider.setAttribute('max', '100');
    parts.slider.setAttribute('step', '1');
    parts.slider.setAttribute('data-interactive', '');
    parts.chips = LISTS.map(function (name) {
      var chip = button('ex-chip', 'tab', name);

      chip.__slrWord = chip.appendChild(el('span', ''));
      chip.__slrCount = name === 'favorites' ? chip.appendChild(el('b', '')) : null;

      return chip;
    });
    parts.now = add(el('div', 'slr-now'), [
      plate,
      add(el('div', 'slr-np'), [parts.name, parts.title, parts.status, parts.elsewhere]),
      add(el('div', 'slr-ctl'), [
        add(el('div', 'slr-btns'), [parts.star, parts.previous, parts.next, parts.stop]),
        add(el('div', 'slr-vol'), [volumeWord, parts.slider, parts.volume])
      ])
    ]);
    parts.find = add(el('div', 'slr-bar slr-find'), [find('slr-box', parts.query), button('ex-btn on slr-go', 'search', null, 'search')]);
    parts.folder = add(el('div', 'slr-bar slr-folder'), [button('ex-btn', 'folder', null, 'openFolder'), button('ex-btn', 'scan', null, 'scanAgain')]);
    parts.filterBox = find('slr-box slr-filterbox', parts.filter);
    parts.tools = add(el('div', 'slr-tools'), [parts.filterBox, parts.folder]);
    add(parts.note, [parts.noteText, parts.again]);
    add(view, [
      parts.now,
      add(parts.tabs, parts.chips),
      parts.find,
      parts.tools,
      parts.note,
      parts.list,
      add(el('div', 'slr-link'), [parts.link, button('ex-btn', 'paste', null, 'paste'), button('ex-btn on slr-go', 'url', null, 'play')])
    ]);
    view.addEventListener('click', onClick);
    view.addEventListener('keydown', onKey);
    view.addEventListener('input', onInput);
    view.addEventListener('change', onChange);
    view.addEventListener('pointerdown', onPress);
    view.addEventListener('focusin', function (e) { onFocus(e, true); });
    view.addEventListener('focusout', function (e) { onFocus(e, false); });
    panel.appendChild(view);

    p.parts = parts;
    p.grow = look.grow(parts.list, function () { onNearEnd(p); });
    parts.query.value = ui.query;
    // Drawn at the player's UI size (Exiled's Toolkit), the game's half of the screen with it.
    etk.size(panel.parentNode, { mod: UI_SIZE_NAME });

    return parts;
  }

  function starButton(node) {
    node.innerHTML = STAR_SVG;

    return node;
  }

  function drawSwitch(p) {
    var parts = p.parts;

    if (p.words !== lastWords) {
      p.words = lastWords;
      parts.labels.forEach(function (one) { look.text(one[0], say(one[1])); });
      parts.hints.forEach(function (one) { look.attr(one[0], 'placeholder', say(one[1])); });
      parts.chips.forEach(function (chip, i) { look.text(chip.__slrWord, say(LISTS[i])); });
    }

    parts.modes.forEach(function (node, i) { toggle(node, 'on', (i === 1) === ui.isRadio); });

    var isHere = !!(now && now.on && now.here);

    look.text(parts.here, isHere ? say('radioHere') : '');
    toggle(parts.here, 'on', isHere && !ui.isRadio);
  }

  function drawRadio(p) {
    var parts = p.parts;
    var tab = ui.tab;
    var isListed = !!(list && tab && list.tab === tab);
    var isLoading = isListed && list.loading === true;
    var all = isListed && !isLoading ? list.rows || [] : [];
    // The player's own lists are all here, so the box above them filters as they type.
    var isOwn = tab === 'favorites' || tab === 'music';
    var rows = isOwn ? matching(all) : numbered(all);
    var listKey = tab + '|' + (isListed ? list.query : '') + '|' + (isOwn ? ui.filter : '');

    drawNow(parts);

    if (p.link !== ui.linkVersion) {
      p.link = ui.linkVersion;
      parts.link.value = ui.link;
    }

    if (p.filter !== ui.filterVersion) {
      p.filter = ui.filterVersion;
      parts.filter.value = ui.filter;
    }

    parts.chips.forEach(function (chip, i) {
      toggle(chip, 'on', LISTS[i] === tab);

      if (chip.__slrCount) look.text(chip.__slrCount, starCount || '');
    });
    look.show(parts.find, tab === 'search');
    look.show(parts.folder, tab === 'music');
    look.show(parts.filterBox, isOwn && all.length > 0);
    look.show(parts.tools, tab === 'music' || isOwn && all.length > 0);

    if (isOwn) look.attr(parts.filter, 'placeholder', say(tab === 'music' ? 'songHint' : 'searchHint'));

    // A new list starts at its top.
    if (p.listKey !== listKey) {
      p.listKey = listKey;
      parts.list.scrollTop = 0;
    }

    var note = all.length && !rows.length ? say('noMatch') : noteOf(tab, isListed);

    look.text(parts.noteText, note);
    look.show(parts.note, note !== '');
    look.show(parts.again, isListed && list.note === 'listFailed');
    toggle(parts.note, 'big', !rows.length);
    look.show(parts.list, rows.length > 0);
    drawRows(p, rows);
  }

  function noteOf(tab, isListed) {
    if (!isListed) return tab === 'search' ? say('typeToSearch') : say('loading');

    return list.note ? say(list.note, list.noteArg, list.folder) : '';
  }

  function drawNow(parts) {
    var n = now || { on: false, here: false, name: '', title: '', status: '', arg: '', tone: '', canNext: false };
    var isStation = n.on && n.kind === 'station';
    var isStarred = stars[n.id] === true;

    toggle(parts.now, 'on', n.on);
    look.text(parts.name, n.on ? n.name : say('off'));
    line(parts.title, n.on ? n.title : '', '');
    line(parts.status, n.status ? say(n.status, n.arg) : '', n.tone);
    line(parts.elsewhere, n.on && !n.here ? say('elsewhere') : '', '');
    drawStar(parts.star, isStation ? n.id : null, isStarred);
    action(parts.previous, 'previous', n.on && n.canNext);
    action(parts.next, 'next', n.on && n.canNext);
    action(parts.stop, 'stop', n.on);

    var volume = now ? now.volume : null;

    // The plugin's volume shows on the slider, except while the player is moving it.
    if (volume != null && !parts.slider.__slrHeld && !volumeTimer) {
      if (String(parts.slider.value) !== String(volume)) parts.slider.value = String(volume);
      if (parts.volume.textContent !== String(volume)) parts.volume.textContent = String(volume);
    }
  }

  function line(node, text, tone) {
    look.text(node, text);
    look.show(node, text !== '');
    look.cls(node, 'slr-line' + (tone ? ' ' + tone : ''));
  }

  // A button that comes and goes. A hidden one loses its action, so nothing can press it.
  function action(node, name, isShown) {
    look.show(node, isShown);
    look.attr(node, 'data-act', isShown ? name : null);
  }

  function drawStar(node, id, isStarred) {
    action(node, 'fav', id != null);
    look.attr(node, 'data-arg', id);
    look.cls(node, 'slr-star' + (isStarred ? ' on' : ''));
    look.attr(node, 'aria-label', say(isStarred ? 'unstar' : 'star'));
  }

  // ---------- the list ----------

  // A station row is {id, name, meta}, meta being the parts of the line under the name; a song row is its file name.
  // Each goes with its place in the plugin's list, which is what a song is played by.
  function numbered(rows) {
    return rows.map(function (row, i) { return { row: row, at: i }; });
  }

  function matching(rows) {
    var words = ui.filter.trim().toLowerCase().split(/\s+/);
    var found = numbered(rows);

    if (!words[0]) return found;

    return found.filter(function (one) {
      var text = (typeof one.row === 'string' ? one.row : one.row.name + ' ' + (one.row.meta || []).join(' ')).toLowerCase();

      return words.every(function (word) { return text.indexOf(word) >= 0; });
    });
  }

  function keyOf(one) {
    return typeof one.row === 'string' ? 'song ' + one.at : one.row.id;
  }

  // The first rows, then more each time the end of the list scrolls near.
  function drawRows(p, rows) {
    var parts = p.parts;
    // With no way to see the end of the list come near, all of it is drawn.
    var count = window.IntersectionObserver ? Math.min(rows.length, ui.limit) : rows.length;

    p.hasMore = count < rows.length;
    look.list(parts.list, rows.slice(0, count), keyOf, function (one) { return makeRow(p.doc, one); }, drawRow);

    if (p.hasMore) p.grow.again();
  }

  function makeRow(doc, one) {
    var isSong = typeof one.row === 'string';
    var node = look.el(doc, 'div', 'ex-row act slr-row');
    var two = look.el(doc, 'div', 'ex-two');

    node.setAttribute('data-interactive', '');
    node.setAttribute('data-act', isSong ? 'file' : 'play');
    node.setAttribute('data-arg', isSong ? one.at : one.row.id);

    if (isSong) node.appendChild(look.el(doc, 'span', 'slr-no', pad(one.at + 1)));

    node.__slrName = two.appendChild(look.el(doc, 'span', 'slr-rn'));

    if (!isSong) node.__slrMeta = two.appendChild(look.el(doc, 'small', ''));

    node.appendChild(two);
    node.__slrTag = node.appendChild(look.el(doc, 'span', 'slr-tag'));

    if (!isSong) {
      node.__slrStar = starButton(look.el(doc, 'button', 'slr-star'));
      node.__slrStar.setAttribute('data-interactive', '');
      node.appendChild(node.__slrStar);
    }

    return node;
  }

  function drawRow(node, one) {
    var isOn = !!(now && now.on);
    var row = one.row;
    var isSong = typeof row === 'string';
    var isPlaying = isOn && (isSong ? now.kind === 'folder' && now.song === one.at : now.kind === 'station' && now.id === row.id);

    look.cls(node, 'ex-row act slr-row' + (isPlaying ? ' is-playing' : ''));
    look.text(node.__slrName, isSong ? row : row.name);
    look.text(node.__slrTag, isPlaying ? say('playingTag') : '');

    if (isSong) return;

    look.text(node.__slrMeta, (row.meta || []).join(say('listComma')));
    drawStar(node.__slrStar, row.id, stars[row.id] === true);
  }

  function onNearEnd(p) {
    if (!p.hasMore) return;

    ui.limit += ROW_STEP;
    changed();
  }

  // ---------- the player's input ----------

  function onClick(e) {
    var node = e.target && e.target.closest ? e.target.closest('[data-act]') : null;

    if (!node || node.disabled) return;

    e.stopPropagation();

    var arg = node.getAttribute('data-arg');

    switch (node.getAttribute('data-act')) {
      case 'mode': setMode(arg === 'radio'); break;
      case 'tab': openTab(arg); break;
      case 'play': send('play|' + enc(arg)); break;
      case 'fav': send('fav|' + enc(arg) + '|' + (stars[arg] === true ? '0' : '1')); break;
      case 'file': send('file|' + arg); break;
      case 'previous': send('previous'); break;
      case 'next': send('next'); break;
      case 'stop': send('stop'); break;
      case 'search': search(); break;
      case 'folder': send('folder'); break;
      case 'scan': send('scan'); break;
      case 'again': reload(); break;
      case 'paste': send('paste'); break;
      case 'url': playLink(); break;
      default: break;
    }
  }

  function setMode(isRadio) {
    if (ui.isRadio === isRadio) return;

    ui.isRadio = isRadio;

    // The text boxes go out of sight with the Radio tab, and may not say they lost the keyboard.
    if (!isRadio) typing(false);

    changed();
  }

  function openTab(tab) {
    if (LISTS.indexOf(tab) < 0) return;

    if (ui.tab !== tab) clearFilter();

    ui.tab = tab;
    ui.limit = ROW_STEP;

    if (tab !== 'search') send('browse|' + tab);

    changed();
  }

  // Each list starts with an empty filter.
  function clearFilter() {
    ui.filter = '';
    ui.filterVersion++;
  }

  // The list that would not load, asked for again.
  function reload() {
    if (list.tab === 'search') send('search|' + enc(list.query));
    else send('browse|' + list.tab);
  }

  function search() {
    ui.tab = 'search';
    send('search|' + enc(ui.query));
    changed();
  }

  function playLink() {
    if (ui.link.trim() !== '') send('url|' + enc(ui.link.trim()));
  }

  // Enter searches or plays the link, unless it is ending a word typed with an input method.
  function onKey(e) {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;

    if (isBox(e.target, 'slr-query')) search();
    else if (isBox(e.target, 'slr-url')) playLink();
  }

  function onInput(e) {
    var target = e.target;

    if (isBox(target, 'slr-query')) ui.query = String(target.value);
    else if (isBox(target, 'slr-filter')) {
      ui.filter = String(target.value);
      ui.limit = ROW_STEP;
      changed();
    }
    else if (isBox(target, 'slr-url')) ui.link = String(target.value);
    else if (isBox(target, 'slr-slider')) {
      target.nextSibling.textContent = String(target.value);

      if (!volumeTimer) volumeTimer = setTimeout(function () { volumeTimer = 0; sendVolume(target); }, VOLUME_MS);
    }
  }

  // The slider was let go: its last value goes now.
  function onChange(e) {
    if (!isBox(e.target, 'slr-slider')) return;

    e.target.__slrHeld = false;
    clearTimeout(volumeTimer);
    volumeTimer = 0;
    sendVolume(e.target);
  }

  function onPress(e) {
    if (isBox(e.target, 'slr-slider')) e.target.__slrHeld = true;
  }

  function sendVolume(slider) {
    var value = Math.max(0, Math.min(100, Math.round(Number(slider.value)) || 0));

    // The same value twice (the last throttled step, then the let go) goes once, unless the plugin has another one.
    if (value === sentVolume && now && now.volume === value) return;

    sentVolume = value;
    send('volume|' + value);
  }

  // A text box took or gave up the keyboard. The plugin turns on the keyboard and the input method for it.
  function onFocus(e, isIn) {
    if (isBox(e.target, 'slr-query') || isBox(e.target, 'slr-filter') || isBox(e.target, 'slr-url')) typing(isIn);
  }

  function typing(isOn) {
    if (isTyping === isOn) return;

    isTyping = isOn;
    send('focus|' + (isOn ? '1' : '0'));
  }

  function isBox(node, name) {
    return !!(node && node.classList && node.classList.contains(name));
  }

  // The record player screen in the shared look: the game's record list first, then the Radio tab.
  var PAGE_CSS = [
    '.slr-wrap>.close-x{top:12px;right:12px;width:32px;height:32px;border-radius:8px;color:#a9a196;font-size:16px}',
    '.slr-wrap>.close-x:hover{background:#40372d;color:#ff6b57}',
    '.panel.slr-panel{width:860px;height:78vh;max-height:none;background:#17130f;border:1px solid #ffffff1c;border-radius:14px;-webkit-mask-image:none;mask-image:none}',
    '.slr-panel>.head{display:flex;flex-direction:column;justify-content:center;flex:none;height:56px;padding:0 380px 0 16px;border-bottom:1px solid #ffffff1c;background:#211b16}',
    '.slr-panel>.head .title{color:#f4efe6;font-size:17px;font-weight:700;line-height:1.2;letter-spacing:0}',
    '.slr-panel>.head .sub{margin-top:2px;color:#a9a196;font-size:12px;line-height:1.3;letter-spacing:0}',
    '.slr-panel>.list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-content:start;gap:6px;padding:12px}',
    '.slr-panel>.list::-webkit-scrollbar{width:6px}.slr-panel>.list::-webkit-scrollbar-thumb{background:#5a4d3e;border-radius:3px}',
    '.slr-panel>.list .row{gap:10px;min-height:44px;padding:6px 10px;border:2px solid transparent;border-radius:8px;background:#211b16;opacity:1;transform:none;animation:none;transition:none}',
    '.slr-panel>.list .row:hover{background:#352d25}',
    '.slr-panel>.list .row.is-playing{border-color:#ffc933;background:#2c251e}',
    '.slr-panel>.list .no{width:24px;color:#a9a196;font-family:inherit}',
    '.slr-panel>.list .name{color:#f4efe6;font-size:13px}',
    '.slr-panel>.list .row.is-playing .name{color:#ffc933;text-shadow:none}',
    '.slr-panel>.list .playing-tag{color:#ffc933;font-weight:700;letter-spacing:0}',
    '.slr-panel>.list .bars{display:none}',
    '.slr-panel.slr-on>.list,.slr-panel.slr-on>.empty{display:none}',
    '.slr-switch{flex:none}',
    '.slr-modes{position:absolute;right:56px;top:10px;overflow:hidden;border-radius:8px}',
    '.slr-mode{min-width:120px}',
    '.slr-here{display:none;padding:10px 14px 0;color:#ffc933}.slr-here.on{display:block}',
    '.slr-view{display:none;flex:1;min-height:0;flex-direction:column;gap:10px;padding:12px 6px 12px 14px}',
    '.slr-on>.slr-view{display:flex}',
    '.slr-now{display:flex;align-items:center;flex:none;gap:12px;margin-right:8px;padding:10px 12px;border:2px solid transparent;border-radius:10px;background:#211b16}',
    '.slr-now.on{border-color:#ffc933;background:#2c251e}',
    '.slr-plate{width:64px;height:64px}.slr-plate img{left:6px;top:6px;width:52px;height:52px}',
    '.slr-now:not(.on) .slr-plate img{opacity:.5}',
    '.slr-np{flex:1;min-width:0}',
    '.slr-nm{overflow:hidden;color:#a9a196;font-size:16px;font-weight:700;line-height:1.3;text-overflow:ellipsis;white-space:nowrap}',
    '.slr-now.on .slr-nm{color:#f4efe6}',
    '.slr-line{margin-top:2px;color:#d9cfc0;font-size:12px}',
    '.slr-line.good{color:#74d162}.slr-line.wait{color:#ffb02e}.slr-line.bad{color:#ff8a78}',
    '.slr-ctl{display:flex;flex-direction:column;flex:none;gap:10px;width:290px}',
    '.slr-btns{display:flex;align-items:center;justify-content:flex-end;gap:6px}',
    '.slr-vol{display:flex;align-items:center;gap:8px;color:#a9a196;font-size:12px}',
    '.slr-slider{flex:1;min-width:0;height:16px;accent-color:#ffc933;cursor:pointer}',
    '.slr-vn{width:26px;color:#f4efe6;text-align:right}',
    '.slr-tabs b:empty{display:none}',
    '.slr-bar{display:flex;align-items:center;gap:6px;padding-right:8px}',
    '.slr-tools{display:flex;align-items:center;gap:6px}.slr-tools .slr-bar{margin-left:auto}',
    '.slr-box{flex:1;margin-right:0}.slr-filterbox{max-width:420px}',
    '.slr-box svg{width:18px;height:18px;flex:none;fill:none;stroke:#a9a196;stroke-width:2;stroke-linecap:round}',
    '.slr-find,.slr-link{flex:none}.slr-view .slr-go{height:32px;padding:0 16px}',
    '.slr-note{flex:none;margin-right:8px;color:#a9a196;font-size:12px;overflow-wrap:anywhere}',
    '.slr-note.big{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:0 40px;font-size:13px;line-height:1.5;text-align:center}',
    '.slr-list{display:grid;scrollbar-gutter:stable;grid-template-columns:repeat(2,minmax(0,1fr));grid-auto-rows:max-content;align-content:start;gap:6px}',
    '.slr-list .ex-more{grid-column:1/-1}',
    '.slr-row{height:48px;border:2px solid transparent;background:#211b16;contain:content}',
    '.slr-row.is-playing{border-color:#ffc933;background:#2c251e}',
    '.slr-row.is-playing .slr-rn{color:#ffc933}',
    '.slr-no{flex:none;min-width:22px;color:#a9a196}',
    '.slr-tag{flex:none;color:#ffc933;font-size:12px;font-weight:700}.slr-tag:empty{display:none}',
    '.slr-star{display:flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:transparent;color:#a9a196;cursor:pointer}',
    '.slr-star svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.7}',
    '.slr-star:hover{background:#40372d;color:#ffc933}.slr-star.on{color:#ffc933}.slr-star.on svg{fill:currentColor}',
    '.slr-link{display:flex;align-items:center;gap:6px;margin-right:8px;padding-top:10px;border-top:1px solid #ffffff1c}',
    '.slr-link .ex-in{flex:1;height:32px}.slr-link .ex-btn{height:32px}'
  ].join('\n');

  // Runs once the Toolkit's page API is there: at once when its script ran first, else when it runs. The plugin sends
  // everything again when the page says it is ready, so that waits until a message can reach it.
  function startWithToolkit(api) {
    etk = api;
    watch = etk.watchPages(MUSIC_PAGE, patchPage);
    send('ready');
  }

  window.__slradio = { now: setNow, list: setList, favorites: setFavorites, pasted: pasted };
  (window.ExiledToolkitReady = window.ExiledToolkitReady || []).push(startWithToolkit);
})();

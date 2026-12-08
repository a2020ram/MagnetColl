(function () {
  const cfg = window.MAGNETS_CONFIG || {};
  const state = {
    items: [],
    selectedId: null,
    slide: {},
    markers: new Map(),
    map: null,
    places: [],
    coatFiles: {},
    editing: false,
    publishing: false,
    treeOpen: new Set()
  };

  const els = {
    map: document.getElementById("map"),
    note: document.getElementById("map-note"),
    q: document.getElementById("q"),
    sort: document.getElementById("sort"),
    status: document.getElementById("status"),
    view: document.getElementById("view"),
    count: document.getElementById("count"),
    list: document.getElementById("list"),
    detail: document.getElementById("detail"),
    add: document.getElementById("add-btn"),
    git: document.getElementById("git-btn"),
    lan: document.getElementById("lan"),
    toggle: document.getElementById("panel-toggle"),
    panel: document.getElementById("panel")
  };

  function thumbUrl(item, size) {
    if (!item.driveFileId) return "";
    const key = item.resourceKey ? "&resourcekey=" + encodeURIComponent(item.resourceKey) : "";
    return "https://drive.google.com/thumbnail?id=" + encodeURIComponent(item.driveFileId) + "&sz=w" + size + key;
  }

  function driveThumb(photo, item, size) {
    if (!photo || !photo.id) return "";
    let key = photo.resourceKey || "";
    if (!key && item && item.resourceKey && photo.id === item.driveFileId) key = item.resourceKey;
    let url = "https://drive.google.com/thumbnail?id=" + encodeURIComponent(photo.id) + "&sz=w" + size;
    if (key) url += "&resourcekey=" + encodeURIComponent(key);
    return url;
  }

  function markerSrc(item, size) {
    const driveList = (item.drivePhotos || []).filter(function (photo) { return photo.id; });
    if (driveList.length) return driveThumb(driveList[0], item, size);
    const name = localName((item.localPhotos || [])[0] || "");
    if (onThisMachine() && name) return "photos/" + encodeURIComponent(name) + "?w=" + size;
    return thumbUrl(item, size) || "";
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    const src = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (quoted) {
        if (c === '"') {
          if (src[i + 1] === '"') { cell += '"'; i++; }
          else quoted = false;
        } else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else if (c !== "\r") cell += c;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    const head = rows.shift() || [];
    return rows.filter(function (r) { return r.some(Boolean); }).map(function (r) {
      const obj = {};
      head.forEach(function (key, i) { obj[key.trim()] = (r[i] || "").trim(); });
      obj.lat = parseFloat(obj.lat);
      obj.lng = parseFloat(obj.lng);
      return obj;
    });
  }

  function loadData() {
    const url = cfg.sheetCsvUrl
      ? cfg.sheetCsvUrl + (cfg.sheetCsvUrl.indexOf("?") >= 0 ? "&" : "?") + "t=" + Date.now()
      : (cfg.dataUrl || "data/magnets.json") + "?v=30";
    const magnets = fetch(url).then(function (res) {
      if (!res.ok) throw new Error("data " + res.status);
      return cfg.sheetCsvUrl ? res.text().then(parseCsv) : res.json();
    });
    const places = fetch("data/places.json").then(function (res) {
      return res.ok ? res.json() : [];
    }).catch(function () { return []; });
    const coats = fetch("data/coat-files.json").then(function (res) {
      return res.ok ? res.json() : {};
    }).catch(function () { return {}; });
    return Promise.all([magnets, places, coats]);
  }

  function hierarchyLevels(item) {
    const levels = [];
    const continent = (item.continent || "").trim();
    const country = (item.country || "").trim();
    const region = (item.region || "").trim();
    const city = (item.city || "").trim();
    if (continent) levels.push({ kind: "continent", name: continent, code: "" });
    if (country) levels.push({ kind: "country", name: country, code: item.countryCode || "" });
    else if (item.crimea) levels.push({ kind: "country", name: "Россия", code: "RU" });
    if (region) levels.push({ kind: "region", name: region, code: item.countryCode || (item.crimea ? "RU" : "") });
    if (city) levels.push({ kind: "city", name: city, code: item.countryCode || (item.crimea ? "RU" : "") });
    if (levels.length === 1 && levels[0].name === (item.name || "").trim()) return [];
    return levels;
  }

  function hierarchy(item) {
    return hierarchyLevels(item).map(function (level) { return level.name; });
  }

  function sameText(a, b) {
    return String(a || "").trim().toLocaleLowerCase("ru") === String(b || "").trim().toLocaleLowerCase("ru");
  }

  function emptyPlace(value) {
    return !String(value || "").trim();
  }

  function catalogCards() {
    return state.items.concat(missingPlaces());
  }

  function matchCrumbLevel(level) {
    if (!level) return null;
    const cards = catalogCards();
    if (level.kind === "continent") return null;
    if (level.kind === "country") {
      return cards.find(function (it) {
        return ((level.code && it.countryCode === level.code) || sameText(it.country, level.name) || sameText(it.name, level.name))
          && emptyPlace(it.region)
          && emptyPlace(it.city);
      }) || null;
    }
    if (level.kind === "region") {
      return cards.find(function (it) {
        return (!level.code || it.countryCode === level.code)
          && sameText(it.region, level.name)
          && emptyPlace(it.city);
      }) || cards.find(function (it) {
        return sameText(it.name, level.name) && sameText(it.region, level.name) && emptyPlace(it.city);
      }) || null;
    }
    if (level.kind === "city") {
      return cards.find(function (it) {
        if (!(sameText(it.city, level.name) || sameText(it.name, level.name))) return false;
        if (level.code) return it.countryCode === level.code;
        return true;
      }) || null;
    }
    return null;
  }

  function findCrumbTarget(levels, index) {
    for (let i = index; i >= 0; i--) {
      const found = matchCrumbLevel(levels[i]);
      if (found) return found;
    }
    return null;
  }

  function crumbsHtml(levels) {
    if (!levels.length) return "";
    return levels.map(function (level, index) {
      return (index ? '<span class="place-sep"> · </span>' : "") +
        '<button type="button" class="place-crumb" data-crumb="' + index + '">' +
        escapeHtml(level.name) + "</button>";
    }).join("");
  }

  function bindCrumbs(root, item) {
    const levels = hierarchyLevels(item);
    root.querySelectorAll(".place-crumb").forEach(function (btn) {
      btn.addEventListener("click", function (event) {
        event.stopPropagation();
        const target = findCrumbTarget(levels, Number(btn.getAttribute("data-crumb") || 0));
        if (!target) return;
        select(target.id);
        syncToggle();
      });
    });
  }

  function wikiFileName(url) {
    const raw = String(url || "");
    const patterns = [
      /[#/]media\/(?:File|%D0%A4%D0%B0%D0%B9%D0%BB):([^?#]+)/i,
      /\/wiki\/(?:File|%D0%A4%D0%B0%D0%B9%D0%BB):([^?#]+)/i,
      /Special:FilePath\/([^?#]+)/i
    ];
    for (let i = 0; i < patterns.length; i++) {
      const match = raw.match(patterns[i]);
      if (match) return decodeURIComponent(match[1]);
    }
    return "";
  }

  function coatImageUrl(value) {
    const raw = (value || "").trim();
    if (!/^https?:\/\//i.test(raw)) return "";
    const file = wikiFileName(raw);
    if (file) {
      return "https://commons.wikimedia.org/wiki/Special:FilePath/" +
        file.split("/").map(encodeURIComponent).join("/");
    }
    if (/^https?:\/\/upload\.wikimedia\.org\//i.test(raw)) {
      return raw.split("#")[0];
    }
    if (/wikipedia\.org|wikimedia\.org/i.test(raw)) return "";
    return raw;
  }

  function coatValue(item) {
    return (item && item.coaWiki || "").trim();
  }

  function coatIsImage(value) {
    return !!coatImageUrl(value);
  }

  function coatPage(url) {
    return String(url || "").replace("/wiki/Special:FilePath/", "/wiki/File:").split("?")[0];
  }

  function sourceHostLabel(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (/wikipedia\.org|wikimedia\.org/i.test(host)) return "Викисклад";
      if (/geraldika\.ru$/i.test(host)) return "Геральдика";
      if (/heraldicum\.ru$/i.test(host)) return "Геральдикум";
      return host.replace(/^www\./, "").split(".")[0].replace(/^./, function (c) { return c.toUpperCase(); });
    } catch (error) {
      return "";
    }
  }

  function suggestSourceLabel(url, title) {
    const known = sourceHostLabel(url);
    if (known === "Викисклад" || known === "Геральдика" || known === "Геральдикум") return known;
    const raw = String(title || "").replace(/\s+/g, " ").trim();
    if (!raw) return known || "Источник";
    let short = raw.split(/\s+[|\u2013\u2014\-]\s+/)[0].trim();
    short = short.replace(/\s*[·•].*$/, "").trim();
    if (short.length > 40) short = short.slice(0, 37).trim() + "…";
    return short || known || "Источник";
  }

  function sourceHtml(item) {
    const custom = (item && item.coaSource || "").trim();
    const customLabel = (item && item.coaSourceLabel || "").trim();
    const wiki = coatValue(item);
    let href = "";
    let label = "";
    if (custom) {
      href = custom;
      label = customLabel || sourceHostLabel(custom) || "Источник";
    } else if (wikiFileName(wiki)) {
      href = "https://commons.wikimedia.org/wiki/File:" +
        wikiFileName(wiki).split("/").map(encodeURIComponent).join("/");
      label = "Викисклад";
    } else if (coatIsImage(wiki)) {
      href = coatPage(wiki);
      label = sourceHostLabel(wiki) || "Источник";
    }
    if (!href) return "";
    return '<a class="coat-source" href="' + escapeAttr(href) + '" target="_blank" rel="noopener">' + escapeHtml(label) + "</a>";
  }

  function coatHtml(value) {
    if (!value) return "";
    if (coatIsImage(value)) return '<img class="coat" src="' + escapeAttr(coatImageUrl(value)) + '" alt="Герб">';
    return '<p class="coat-text">' + escapeHtml(value) + "</p>";
  }

  function compareMagnets(a, b) {
    if (els.sort.value === "added") {
      const da = a.addedAt || "";
      const db = b.addedAt || "";
      if (da !== db) {
        if (!da) return 1;
        if (!db) return -1;
        return db.localeCompare(da);
      }
    }
    return (a.name || "").localeCompare(b.name || "", "ru", { sensitivity: "base" });
  }

  function sortMagnets(items) {
    return items.slice().sort(compareMagnets);
  }

  function select(id) {
    if (state.editing) closeEditor();
    state.selectedId = id;
    const item = findItem(id);
    state.markers.forEach(function (pin, key) {
      pin.classList.toggle("active", key === id);
    });
    renderDetail(item);
    renderList();
    if (item && state.map && isFinite(item.lat) && isFinite(item.lng)) {
      state.map.focus(item.lat, item.lng, 6);
    }
    const node = els.list.querySelector('[data-id="' + cssEscape(id) + '"]');
    if (node) node.scrollIntoView({ block: "nearest" });
  }

  function cssEscape(value) {
    return window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/"/g, "");
  }

  function localName(path) {
    return String(path || "").split(/[\\/]/).pop();
  }

  function onThisMachine() {
    const host = location.hostname;
    if (host === "localhost" || host === "127.0.0.1") return true;
    return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host);
  }

  function coatSrc(item) {
    const value = coatValue(item);
    return coatIsImage(value) ? value : "";
  }

  function gallery(item) {
    // Photos are shown from Google Drive. Local files are only a temporary preview
    // until the phone photo is uploaded to Drive.
    const driveList = (item.drivePhotos || []).filter(function (photo) { return photo.id; });
    if (driveList.length) {
      return driveList.map(function (photo) { return driveThumb(photo, item, 1600); }).filter(Boolean);
    }
    const slides = [];
    if (onThisMachine()) {
      const seen = {};
      (item.localPhotos || []).forEach(function (path) {
        const name = localName(path);
        if (!name || seen[name]) return;
        seen[name] = true;
        slides.push("photos/" + encodeURIComponent(name));
      });
    }
    if (slides.length) return slides;
    const drive = thumbUrl(item, 1600);
    return drive ? [drive] : [];
  }

  function normStatus(item) {
    return item.status === "wishlist" ? "missing" : (item.status || "owned");
  }

  function matchesQuery(item) {
    const q = els.q.value.trim().toLocaleLowerCase("ru");
    if (!q) return true;
    return [item.name, item.nameEn, item.country, item.region, item.city, item.continent]
      .join(" ")
      .toLocaleLowerCase("ru")
      .indexOf(q) >= 0;
  }

  function missingPlaces() {
    const codes = new Set();
    state.items.forEach(function (item) {
      if (item.countryCode && normStatus(item) !== "missing") codes.add(item.countryCode);
    });
    return (state.places || []).filter(function (place) {
      return !codes.has(place.countryCode);
    }).map(function (place) {
      return {
        id: "place-" + place.countryCode,
        name: place.name,
        nameEn: place.nameEn || "",
        status: "missing",
        placeOnly: true,
        continent: place.continent,
        country: place.name,
        countryCode: place.countryCode,
        region: "",
        city: "",
        coaPath: place.coaPath || "",
        coaWiki: place.coaWiki || "",
        lat: null,
        lng: null,
        localPhotos: []
      };
    });
  }

  function findItem(id) {
    return state.items.find(function (it) { return it.id === id; })
      || missingPlaces().find(function (it) { return it.id === id; });
  }

  function renderDetail(item) {
    if (!item) { els.detail.hidden = true; els.detail.innerHTML = ""; return; }
    els.detail.hidden = false;
    const slides = gallery(item);
    let index = state.slide[item.id] || 0;
    if (index >= slides.length) index = 0;
    const missing = normStatus(item) === "missing";
    const status = missing ? "Нет" : "Есть";
    const placeLevels = hierarchyLevels(item);
    const many = slides.length > 1;
    const showCoat = !!coatValue(item) && (item.placeOnly || slides.length);
    els.detail.innerHTML =
      '<div class="detail-tools"><button type="button" class="detail-close" aria-label="Закрыть">×</button></div>' +
      (slides.length
        ? '<div class="viewer">' +
            '<button type="button" class="nav prev" ' + (many ? "" : "hidden") + " aria-label=\"Предыдущее фото\">‹</button>" +
            '<img alt="' + escapeAttr(item.name || "") + '">' +
            '<button type="button" class="nav next" ' + (many ? "" : "hidden") + " aria-label=\"Следующее фото\">›</button>" +
            '<span class="counter"></span>' +
          "</div>"
        : (item.placeOnly ? "" : '<p class="file">Фото нет</p>')) +
      (showCoat ? coatHtml(coatValue(item)) : "") +
      sourceHtml(item) +
      "<h2>" + escapeHtml(item.name || "Без названия") + "</h2>" +
      '<p class="meta"><span class="badge ' + (missing ? "missing" : "") + '">' + status + "</span>" +
      (placeLevels.length ? ' · <span class="place-crumbs">' + crumbsHtml(placeLevels) + "</span>" : "") +
      (item.notes ? " · " + escapeHtml(item.notes) : "") +
      "</p>" +
      '<p class="file"></p>' +
      (onThisMachine()
        ? '<p class="actions"><button type="button" class="text-btn edit-card">' +
          (item.placeOnly ? "Добавить магнит" : "Править") + "</button></p>"
        : "");
    els.detail.querySelector(".detail-close").addEventListener("click", closeCard);
    bindCrumbs(els.detail, item);
    const editCard = els.detail.querySelector(".edit-card");
    if (editCard) editCard.addEventListener("click", function () {
      openEditor(item.placeOnly ? {
        id: "",
        name: item.name || "",
        status: "owned",
        countryCode: item.countryCode || "",
        region: "",
        city: "",
        notes: "",
        lat: "",
        lng: "",
        localPhotos: []
      } : item);
    });
    const coatImg = els.detail.querySelector(".coat");
    if (coatImg) {
      coatImg.addEventListener("error", function () {
        const next = coatImg.getAttribute("data-wiki");
        if (next && coatImg.getAttribute("src") !== next) coatImg.src = next;
      });
    }
    const img = els.detail.querySelector(".viewer img");
    if (!img) return;
    const counter = els.detail.querySelector(".counter");
    const file = els.detail.querySelector(".file");
    let startX = 0;
    function show(step) {
      if (!slides.length) return;
      index = (step + slides.length) % slides.length;
      state.slide[item.id] = index;
      img.src = slides[index];
      counter.textContent = many ? (index + 1) + " / " + slides.length : "";
      const src = slides[index];
      file.textContent = src.indexOf("drive.google.com/thumbnail") >= 0
        ? ""
        : localName(decodeURIComponent(src.split("?")[0].split("/").pop()));
    }
    els.detail.querySelector(".prev").addEventListener("click", function () { show(index - 1); });
    els.detail.querySelector(".next").addEventListener("click", function () { show(index + 1); });
    img.addEventListener("pointerdown", function (event) { startX = event.clientX; });
    img.addEventListener("pointerup", function (event) {
      const dx = event.clientX - startX;
      if (dx > 40) show(index - 1);
      else if (dx < -40) show(index + 1);
    });
    show(index);
  }

  function listedMagnets() {
    const status = els.status.value;
    return state.items.filter(function (item) {
      const missing = normStatus(item) === "missing";
      if (status === "owned" && missing) return false;
      if (status === "missing" && !missing) return false;
      return matchesQuery(item);
    });
  }

  function renderList() {
    const scroll = els.list.scrollTop;
    const magnets = sortMagnets(listedMagnets());
    const gaps = els.status.value === "owned" ? [] : missingPlaces().filter(matchesQuery);
    const missingCount = missingPlaces().length;
    const countryTotal = (state.places || []).length;
    els.count.textContent = "есть " + state.items.filter(function (item) {
      return normStatus(item) !== "missing";
    }).length + " · нет " + missingCount +
      (countryTotal ? " из " + countryTotal : "");
    if (els.view.value === "tree") renderTree(magnets, gaps);
    else renderFlat(els.status.value === "missing" ? sortMagnets(gaps.concat(magnets)) : magnets);
    syncMarkers(magnets.filter(function (item) { return normStatus(item) !== "missing"; }));
    els.list.scrollTop = scroll;
  }

  function renderFlat(items) {
    els.list.innerHTML = "";
    items.forEach(function (item) { els.list.appendChild(row(item)); });
  }

  function byRu(a, b) {
    return a.localeCompare(b, "ru", { sensitivity: "base" });
  }

  function isCountedMagnet(item) {
    return !!(item && !item.placeOnly);
  }

  function continentCountryStats(continentName) {
    const ownedCodes = new Set();
    state.items.forEach(function (item) {
      if (normStatus(item) === "missing") return;
      if (!sameText(item.continent, continentName)) return;
      if (item.countryCode) ownedCodes.add(item.countryCode);
    });
    let have = 0;
    let left = 0;
    (state.places || []).forEach(function (place) {
      if (!sameText(place.continent, continentName)) return;
      if (ownedCodes.has(place.countryCode)) have += 1;
      else left += 1;
    });
    return { have: have, left: left };
  }

  function branch(name, children, forceOpen, titleItem, parts, magnetCount, countLabel) {
    const key = parts.join("\u0001");
    const opened = forceOpen || state.treeOpen.has(key);
    const wrap = document.createElement("div");
    wrap.className = "tree-node";
    const btn = document.createElement("button");
    btn.type = "button";
    const missingTitle = !!(titleItem && (titleItem.placeOnly || normStatus(titleItem) === "missing"));
    const hasKids = !!(children && children.length);
    btn.className = "tree-btn" +
      (missingTitle ? " missing" : "") +
      (titleItem && !missingTitle ? " has-card" : "") +
      (hasKids ? " has-kids" : "");
    // Counts only on expandable levels, not on the leaf magnet row.
    const shown = countLabel || (magnetCount > 0 ? String(magnetCount) : "");
    const count = hasKids && shown ? " (" + shown + ")" : "";
    const label = escapeHtml(name) + (missingTitle ? " · нет" : "") + count;
    if (titleItem) {
      const src = missingTitle ? coatSrc(titleItem) : (markerSrc(titleItem, 96) || coatSrc(titleItem));
      btn.innerHTML = (src ? '<img class="tree-thumb" src="' + escapeAttr(src) + '" alt="">' : '<span class="tree-ph"></span>') +
        '<span class="tree-label">' + label + "</span>";
    } else {
      btn.innerHTML = '<span class="tree-ph"></span><span class="tree-label">' + label + "</span>";
    }
    const box = document.createElement("div");
    box.className = "tree-kids";
    box.hidden = !opened;
    (children || []).forEach(function (child) { box.appendChild(child); });
    function openTitle() {
      if (!titleItem) return;
      select(titleItem.id);
      syncToggle();
    }
    function toggleOpen() {
      if (!hasKids) return;
      box.hidden = !box.hidden;
      if (box.hidden) state.treeOpen.delete(key);
      else state.treeOpen.add(key);
    }
    // Name / row: expand when there are children; otherwise open the level card.
    btn.addEventListener("click", function () {
      if (hasKids) toggleOpen();
      else openTitle();
    });
    const thumb = btn.querySelector(".tree-thumb");
    if (thumb && titleItem) {
      thumb.addEventListener("click", function (event) {
        event.stopPropagation();
        openTitle();
      });
    }
    wrap.appendChild(btn);
    if (hasKids) wrap.appendChild(box);
    return wrap;
  }

  function pickNamedCard(list, placeName) {
    const at = list.findIndex(function (item) { return sameText(item.name, placeName); });
    if (at < 0) return null;
    return list.splice(at, 1)[0];
  }

  function cityBranch(cityName, cityItems, forceOpen, parts) {
    const items = cityItems.slice();
    const cityCard = pickNamedCard(items, cityName);
    // One magnet for this city and it is the city itself → single leaf with thumb, no extra nest.
    if (cityCard && !items.length) return row(cityCard);
    const kids = items.map(row);
    const total = (isCountedMagnet(cityCard) ? 1 : 0) + items.filter(isCountedMagnet).length;
    return branch(cityName, kids, forceOpen, cityCard, parts, total);
  }

  function renderTree(magnets, gaps) {
    const order = {};
    (state.places || []).forEach(function (place) {
      if (order[place.continent] == null) order[place.continent] = place.continentOrder;
    });
    const continents = new Map();
    function countryNode(continentName, countryName) {
      if (!continents.has(continentName)) {
        continents.set(continentName, {
          order: order[continentName] == null ? 50 : order[continentName],
          countries: new Map()
        });
      }
      const continent = continents.get(continentName);
      if (!continent.countries.has(countryName)) {
        continent.countries.set(countryName, { item: null, magnets: [], regions: new Map() });
      }
      return continent.countries.get(countryName);
    }
    magnets.forEach(function (item) {
      if (!item.country) return;
      const node = countryNode(item.continent || "Без части света", item.country);
      const region = (item.region || "").trim();
      const city = (item.city || "").trim();
      if (!region && !city) { node.magnets.push(item); return; }
      const regionName = region || city;
      if (!node.regions.has(regionName)) node.regions.set(regionName, { magnets: [], cities: new Map() });
      const regionNode = node.regions.get(regionName);
      if (region && city && city !== region) {
        if (!regionNode.cities.has(city)) regionNode.cities.set(city, []);
        regionNode.cities.get(city).push(item);
      } else regionNode.magnets.push(item);
    });
    gaps.forEach(function (item) {
      countryNode(item.continent || "Без части света", item.country).item = item;
    });
    const opened = !!els.q.value.trim();
    els.list.innerHTML = "";
    Array.from(continents.keys()).sort(function (a, b) {
      return continents.get(a).order - continents.get(b).order || byRu(a, b);
    }).forEach(function (name) {
      const continent = continents.get(name);
      let continentTotal = 0;
      const countries = Array.from(continent.countries.keys()).sort(byRu).map(function (countryName) {
        const node = continent.countries.get(countryName);
        const regionBranches = [];
        let regionsTotal = 0;
        Array.from(node.regions.keys()).sort(byRu).forEach(function (regionName) {
          const region = node.regions.get(regionName);
          const regionMagnets = region.magnets.slice();
          // Region title card: name matches region and city empty (or city repeats the region).
          let regionCard = null;
          const cardAt = regionMagnets.findIndex(function (item) {
            return sameText(item.name, regionName) &&
              (emptyPlace(item.city) || sameText(item.city, regionName));
          });
          if (cardAt >= 0) regionCard = regionMagnets.splice(cardAt, 1)[0];
          let regionTotal = (isCountedMagnet(regionCard) ? 1 : 0) + regionMagnets.filter(isCountedMagnet).length;
          Array.from(region.cities.keys()).forEach(function (city) {
            regionTotal += region.cities.get(city).filter(isCountedMagnet).length;
          });
          regionsTotal += regionTotal;
          const leaves = regionMagnets.map(row);
          Array.from(region.cities.keys()).sort(byRu).forEach(function (city) {
            leaves.push(cityBranch(city, region.cities.get(city), opened, [name, countryName, regionName, city]));
          });
          // Lone region card with no children → leaf.
          if (regionCard && !leaves.length) {
            regionBranches.push(row(regionCard));
            return;
          }
          regionBranches.push(branch(regionName, leaves, opened, regionCard, [name, countryName, regionName], regionTotal));
        });
        const countryMagnets = node.magnets.slice();
        // Matching name → on the country row. Mismatch (Spain / Испания) → first rows inside.
        let countryCard = null;
        const gap = node.item;
        const matchAt = countryMagnets.findIndex(function (item) {
          return emptyPlace(item.region) && emptyPlace(item.city) && sameText(item.name, countryName);
        });
        if (matchAt >= 0) countryCard = countryMagnets.splice(matchAt, 1)[0];
        else if (gap && (gap.placeOnly || normStatus(gap) === "missing") && sameText(gap.name, countryName)) {
          countryCard = gap;
        }
        const countryTotal = (isCountedMagnet(countryCard) ? 1 : 0) +
          countryMagnets.filter(isCountedMagnet).length + regionsTotal;
        continentTotal += countryTotal;
        const insideCountry = countryMagnets.map(row).concat(regionBranches);
        const top = insideCountry;
        if (countryCard && !top.length) return branch(countryName, [], opened, countryCard, [name, countryName], countryTotal);
        return branch(countryName, top, opened, countryCard, [name, countryName], countryTotal);
      });
      const stats = continentCountryStats(name);
      const continentLabel = (stats.have + stats.left) > 0
        ? continentTotal + " · " + stats.have + " · " + stats.left
        : "";
      els.list.appendChild(branch(name, countries, opened, null, [name], continentTotal, continentLabel));
    });
    const loose = magnets.filter(function (item) { return !item.country; });
    if (loose.length) {
      els.list.appendChild(branch("Без места", loose.map(row), opened, null, ["Без места"], loose.filter(isCountedMagnet).length));
    }
    const hint = document.createElement("p");
    hint.className = "tree-count-hint";
    hint.textContent = "у континента: магниты · страны · осталось";
    els.list.appendChild(hint);
  }

  function row(item) {
    const btn = document.createElement("div");
    btn.className = "item" + (item.id === state.selectedId ? " active" : "");
    btn.dataset.id = item.id;
    const src = item.placeOnly ? coatSrc(item) : markerSrc(item, 96);
    const img = src
      ? '<img src="' + escapeAttr(src) + '" alt="">'
      : '<span class="ph">' + (normStatus(item) === "missing" ? "нет" : "") + "</span>";
    const levels = hierarchyLevels(item);
    const count = gallery(item).length;
    btn.innerHTML = img + '<span class="item-main"><b class="item-title">' + escapeHtml(item.name || "Без названия") + "</b>" +
      (levels.length ? '<small class="place-crumbs">' + crumbsHtml(levels) + "</small>" : "") +
      (count > 1 ? "<small>" + count + " фото</small>" : "") + "</span>";
    function openCard() {
      select(item.id);
      syncToggle();
    }
    btn.addEventListener("click", openCard);
    btn.querySelector(".item-title").addEventListener("click", function (event) {
      event.stopPropagation();
      openCard();
    });
    bindCrumbs(btn, item);
    return btn;
  }

  function project(lat, lng, zoom) {
    const scale = 256 * Math.pow(2, zoom);
    const x = (lng + 180) / 360 * scale;
    const sin = Math.min(Math.max(Math.sin(lat * Math.PI / 180), -0.9999), 0.9999);
    const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale;
    return { x: x, y: y };
  }

  function syncMarkers(items) {
    if (!state.map) return;
    const shown = new Set(items.map(function (it) { return it.id; }));
    state.markers.forEach(function (pin, id) { pin.hidden = !shown.has(id); });
    items.forEach(function (item) {
      if (!isFinite(item.lat) || !isFinite(item.lng) || state.markers.has(item.id)) return;
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "magnet-pin" + (normStatus(item) === "missing" ? " missing" : "");
      pin.title = item.name || "";
      const src = markerSrc(item, 96);
      if (src) pin.style.backgroundImage = "url(\"" + src.replace(/"/g, "") + "\")";
      else { pin.classList.add("empty"); pin.textContent = normStatus(item) === "missing" ? "нет" : "•"; }
      pin.addEventListener("click", function (event) {
        event.stopPropagation();
        select(item.id);
        if (window.matchMedia("(max-width: 800px)").matches) {
          els.panel.classList.add("open");
          syncToggle();
        }
      });
      state.map.pins.appendChild(pin);
      state.markers.set(item.id, pin);
    });
    state.map.draw();
  }

  function initMap() {
    const world = document.createElement("div");
    world.className = "map-world";
    const tiles = document.createElement("div");
    const pins = document.createElement("div");
    pins.className = "map-pins";
    world.appendChild(tiles);
    world.appendChild(pins);
    const controls = document.createElement("div");
    controls.className = "map-controls";
    controls.innerHTML = '<button type="button" data-z="1" aria-label="Ближе">+</button><button type="button" data-z="-1" aria-label="Дальше">−</button>';
    const credit = document.createElement("a");
    credit.className = "map-credit";
    credit.href = "https://www.openstreetmap.org/copyright";
    credit.target = "_blank";
    credit.rel = "noopener";
    credit.textContent = "© OpenStreetMap";
    els.map.appendChild(world);
    els.map.appendChild(controls);
    els.map.appendChild(credit);

    const view = { x: project(50, 20, 4).x, y: project(50, 20, 4).y, zoom: 4 };
    function size() { return { w: els.map.clientWidth || 800, h: els.map.clientHeight || 600 }; }
    function draw() {
      const box = size();
      const z = view.zoom;
      const n = Math.pow(2, z);
      const originX = view.x - box.w / 2;
      const originY = view.y - box.h / 2;
      world.style.transform = "translate(" + (-originX) + "px," + (-originY) + "px)";
      const x0 = Math.floor(originX / 256);
      const x1 = Math.floor((originX + box.w) / 256);
      const y0 = Math.max(0, Math.floor(originY / 256));
      const y1 = Math.min(n - 1, Math.floor((originY + box.h) / 256));
      const need = new Set();
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) need.add(x + ":" + y);
      }
      const have = new Map();
      Array.from(tiles.children).forEach(function (img) {
        if (!need.has(img.dataset.k)) img.remove();
        else have.set(img.dataset.k, img);
      });
      need.forEach(function (key) {
        if (have.has(key)) return;
        const parts = key.split(":");
        const x = Number(parts[0]);
        const y = Number(parts[1]);
        const img = document.createElement("img");
        img.className = "map-tile";
        img.alt = "";
        img.draggable = false;
        img.dataset.k = key;
        img.style.left = (x * 256) + "px";
        img.style.top = (y * 256) + "px";
        const wrap = ((x % n) + n) % n;
        const urls = [
          "https://tile.openstreetmap.org/" + z + "/" + wrap + "/" + y + ".png",
          "https://basemaps.cartocdn.com/rastertiles/voyager/" + z + "/" + wrap + "/" + y + ".png"
        ];
        img.src = urls[0];
        img.addEventListener("error", function () {
          if (img.dataset.fallback) return;
          img.dataset.fallback = "1";
          img.src = urls[1];
        });
        tiles.appendChild(img);
      });
      state.markers.forEach(function (pin, id) {
        const item = state.items.find(function (it) { return it.id === id; });
        if (!item) return;
        const point = project(item.lat, item.lng, z);
        pin.style.left = (point.x - 21) + "px";
        pin.style.top = (point.y - 21) + "px";
      });
    }
    function zoomTo(next, anchor) {
      next = Math.max(2, Math.min(16, Math.round(next)));
      if (next === view.zoom) return;
      const box = size();
      const ax = anchor ? anchor.x : box.w / 2;
      const ay = anchor ? anchor.y : box.h / 2;
      const worldX = view.x - box.w / 2 + ax;
      const worldY = view.y - box.h / 2 + ay;
      const scale = Math.pow(2, next - view.zoom);
      view.zoom = next;
      view.x = worldX * scale - ax + box.w / 2;
      view.y = worldY * scale - ay + box.h / 2;
      tiles.innerHTML = "";
      draw();
    }
    function zoomBy(delta, anchor) { zoomTo(view.zoom + delta, anchor); }
    controls.addEventListener("click", function (event) {
      const button = event.target.closest("button");
      if (button) zoomBy(Number(button.dataset.z));
    });
    els.map.addEventListener("wheel", function (event) {
      event.preventDefault();
      const rect = els.map.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? 1 : -1, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    }, { passive: false });
    const pointers = new Map();
    let drag = null;
    let pinch = null;
    function pointerPoint(event) {
      const rect = els.map.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }
    function pinchSpan() {
      const pts = Array.from(pointers.values());
      return {
        dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1,
        cx: (pts[0].x + pts[1].x) / 2,
        cy: (pts[0].y + pts[1].y) / 2
      };
    }
    els.map.addEventListener("pointerdown", function (event) {
      if (event.target.closest(".map-controls, .map-credit")) return;
      if (event.target.closest(".magnet-pin")) return;
      pointers.set(event.pointerId, pointerPoint(event));
      if (pointers.size >= 2) {
        drag = null;
        const span = pinchSpan();
        pinch = { dist: span.dist, zoom: view.zoom, cx: span.cx, cy: span.cy };
        return;
      }
      drag = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, id: event.pointerId };
    });
    els.map.addEventListener("pointermove", function (event) {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, pointerPoint(event));
      if (pointers.size >= 2 && pinch) {
        const span = pinchSpan();
        const ratio = span.dist / pinch.dist;
        if (ratio >= 1.28 || ratio <= 0.78) {
          zoomBy(ratio >= 1.28 ? 1 : -1, { x: span.cx, y: span.cy });
          pinch.dist = span.dist;
        }
        return;
      }
      if (!drag || event.pointerId !== drag.id) return;
      view.x = drag.vx - (event.clientX - drag.x);
      view.y = drag.vy - (event.clientY - drag.y);
      draw();
    });
    function endDrag(event) {
      pointers.delete(event.pointerId);
      pinch = null;
      if (drag && event.pointerId === drag.id) drag = null;
    }
    els.map.addEventListener("pointerup", endDrag);
    els.map.addEventListener("pointercancel", endDrag);
    window.addEventListener("resize", draw);

    const pts = state.items.filter(function (it) { return isFinite(it.lat) && isFinite(it.lng); });
    const box = size();
    let zoom = 4;
    for (let z = 8; z >= 2; z--) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      pts.forEach(function (it) {
        const point = project(it.lat, it.lng, z);
        minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
      });
      if (maxX - minX < box.w - 48 && maxY - minY < box.h - 48) { zoom = z; break; }
    }
    view.zoom = zoom;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(function (it) {
      const point = project(it.lat, it.lng, zoom);
      minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
    });
    if (pts.length) { view.x = (minX + maxX) / 2; view.y = (minY + maxY) / 2; }

    state.map = {
      pins: pins,
      draw: draw,
      focus: function (lat, lng, minZoom) {
        const next = Math.max(view.zoom, minZoom || view.zoom);
        if (next !== view.zoom) { view.zoom = next; tiles.innerHTML = ""; }
        const point = project(lat, lng, view.zoom);
        view.x = point.x;
        view.y = point.y;
        draw();
      }
    };
    renderList();
  }

  function showNote(text) {
    els.note.hidden = false;
    els.note.textContent = text;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c];
    });
  }
  function escapeAttr(value) { return escapeHtml(value).replace(/"/g, "&quot;"); }

  ["input", "change"].forEach(function (type) {
    els.q.addEventListener(type, renderList);
  });
  [els.sort, els.status, els.view].forEach(function (el) {
    el.addEventListener("change", renderList);
  });
  function syncToggle() {
    const mobile = window.matchMedia("(max-width: 800px)").matches;
    const open = els.panel.classList.contains("open");
    els.toggle.textContent = mobile && open ? "Карта" : "Список";
  }
  els.toggle.addEventListener("click", function () {
    els.panel.classList.toggle("open");
    syncToggle();
  });
  syncToggle();
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && !els.detail.hidden) {
      event.preventDefault();
      closeCard();
      return;
    }
    if (event.target && (event.target.tagName === "INPUT" || event.target.tagName === "SELECT")) return;
    const item = findItem(state.selectedId);
    if (!item) return;
    const total = gallery(item).length;
    if (total < 2) return;
    const current = state.slide[item.id] || 0;
    if (event.key === "ArrowRight") state.slide[item.id] = (current + 1) % total;
    else if (event.key === "ArrowLeft") state.slide[item.id] = (current - 1 + total) % total;
    else return;
    event.preventDefault();
    renderDetail(item);
  });
  function closeEditor() {
    state.editing = false;
    els.list.hidden = false;
    els.detail.classList.remove("editor-open");
  }

  function closeCard() {
    closeEditor();
    state.selectedId = null;
    state.markers.forEach(function (pin) { pin.classList.remove("active"); });
    renderDetail(null);
    renderList();
  }

  function countryCenter(code) {
    const place = state.places.find(function (item) { return item.countryCode === code; });
    if (!place || place.lat == null || place.lng == null) return null;
    return { lat: place.lat, lng: place.lng };
  }

  function writeCoord(form, point) {
    form.lat.value = Number(point.lat).toFixed(5);
    form.lng.value = Number(point.lng).toFixed(5);
  }

  function postJson(url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error(data.error || "Не сохранились изменения");
        return data;
      });
    });
  }

  function remember(item) {
    const index = state.items.findIndex(function (it) { return it.id === item.id; });
    if (index >= 0) state.items[index] = item;
    else state.items.push(item);
  }

  function fileToBase64(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(",")[1]); };
      reader.onerror = function () { reject(new Error("Не прочиталось фото")); };
      reader.readAsDataURL(file);
    });
  }

  function countryOptions(selected) {
    const rows = ['<option value="">Страна не выбрана</option>'];
    state.places.forEach(function (place) {
      rows.push('<option value="' + escapeAttr(place.countryCode) + '"' +
        (place.countryCode === selected ? " selected" : "") + ">" + escapeHtml(place.name) + "</option>");
    });
    return rows.join("");
  }

  function fillRegions(select, code, current) {
    select.innerHTML = '<option value="">Регион не выбран</option>';
    if (!code) {
      if (current) select.add(new Option(current, current, true, true));
      return;
    }
    fetch("/api/regions?code=" + encodeURIComponent(code)).then(function (res) {
      return res.json();
    }).then(function (data) {
      const names = (data.regions || []).slice();
      if (current && names.indexOf(current) < 0) names.unshift(current);
      names.forEach(function (name) {
        select.add(new Option(name, name, false, name === current));
      });
    }).catch(function () {
      if (current) select.add(new Option(current, current, true, true));
    });
  }

  function openEditor(item) {
    if (!onThisMachine()) return;
    const card = item || {
      id: "", name: "", status: "owned", countryCode: "", region: "", city: "",
      notes: "", lat: "", lng: "", localPhotos: []
    };
    const countryValue = card.countryCode || (card.crimea ? "RU" : "");
    state.editing = true;
    els.list.hidden = true;
    els.detail.hidden = false;
    els.detail.classList.add("editor-open");
    els.panel.classList.add("open");
    syncToggle();
    const knownCenter = !card.id && !card.lat && !card.lng ? countryCenter(countryValue) : null;
    if (knownCenter) {
      card.lat = knownCenter.lat;
      card.lng = knownCenter.lng;
    }
    els.detail.innerHTML =
      '<div class="detail-tools"><button type="button" class="detail-close" aria-label="Закрыть">×</button></div>' +
      '<form class="editor">' +
        '<label>Название<input name="name" required value="' + escapeAttr(card.name || "") + '"></label>' +
        '<label>Статус<select name="status">' +
          '<option value="owned"' + (card.status === "missing" ? "" : " selected") + ">Есть</option>" +
          '<option value="missing"' + (card.status === "missing" ? " selected" : "") + ">Нет</option>" +
        "</select></label>" +
        '<label>Страна<select name="country">' + countryOptions(countryValue) + "</select></label>" +
        '<label>Регион<select name="region"></select></label>' +
        '<label>Город<input name="city" value="' + escapeAttr(card.city || "") + '"></label>' +
        '<label>Герб (картинка или текст)<input name="coat" value="' + escapeAttr(card.coaWiki || "") + '" placeholder="Ссылка на файл герба или текст"></label>' +
        '<div class="coat-preview"></div>' +
        '<label>Откуда герб (не картинка)<input name="coaSource" value="' + escapeAttr(card.coaSource || "") + '" placeholder="Страница-источник, если не Викисклад"></label>' +
        '<label>Подпись под гербом<input name="coaSourceLabel" value="' + escapeAttr(card.coaSourceLabel || "") + '" placeholder="Викисклад, Геральдикум…"></label>' +
        '<label>Заметка<textarea name="notes" rows="2">' + escapeHtml(card.notes || "") + "</textarea></label>" +
        '<div class="pair">' +
          '<label>Широта<input name="lat" inputmode="decimal" value="' + escapeAttr(card.lat || "") + '"></label>' +
          '<label>Долгота<input name="lng" inputmode="decimal" value="' + escapeAttr(card.lng || "") + '"></label>' +
        "</div>" +
        '<div class="photos"></div>' +
        '<label>Фото с телефона<input name="photo" type="file" accept="image/*" multiple></label>' +
        '<label>Ссылки на фото<textarea name="photoUrl" rows="3" placeholder="Файл с Диска или картинка из интернета. Каждая ссылка с новой строки"></textarea></label>' +
        '<div class="buttons">' +
          '<button type="button" class="geo">Автокоорд</button>' +
          '<button type="submit" class="primary">Сохранить</button>' +
          '<button type="button" class="cancel">Отмена</button>' +
          (card.id ? '<button type="button" class="danger">Удалить карточку</button>' : "") +
        "</div>" +
        '<p class="count form-msg"></p>' +
      "</form>";
    const form = els.detail.querySelector("form");
    const coatPreview = els.detail.querySelector(".coat-preview");
    function drawCoatPreview() {
      const value = form.coat.value.trim();
      coatPreview.innerHTML = "";
      if (!value) return;
      if (coatIsImage(value)) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = coatImageUrl(value);
        coatPreview.appendChild(img);
      } else coatPreview.textContent = value;
    }
    form.coat.addEventListener("input", drawCoatPreview);
    drawCoatPreview();
    let sourceSuggestAt = 0;
    function maybeSuggestSourceLabel(force) {
      const url = form.coaSource.value.trim();
      const labelField = form.coaSourceLabel;
      if (!url) return;
      if (!force && labelField.value.trim()) return;
      const known = sourceHostLabel(url);
      if (known === "Викисклад" || known === "Геральдика" || known === "Геральдикум") {
        if (!labelField.value.trim() || force) labelField.value = known;
        return;
      }
      const stamp = ++sourceSuggestAt;
      fetch("/api/source-title?" + new URLSearchParams({ url: url }).toString()).then(function (res) {
        return res.json().then(function (data) { return { ok: res.ok, data: data }; });
      }).then(function (result) {
        if (stamp !== sourceSuggestAt) return;
        if (!force && labelField.value.trim()) return;
        if (result.data && result.data.label) {
          labelField.value = result.data.label;
          return;
        }
        const title = result.ok ? (result.data.title || "") : "";
        labelField.value = suggestSourceLabel(url, title);
      }).catch(function () {
        if (stamp !== sourceSuggestAt) return;
        if (!force && labelField.value.trim()) return;
        labelField.value = suggestSourceLabel(url, "");
      });
    }
    form.coaSource.addEventListener("change", function () { maybeSuggestSourceLabel(false); });
    form.coaSource.addEventListener("blur", function () { maybeSuggestSourceLabel(false); });
    els.detail.querySelector(".detail-close").addEventListener("click", closeCard);
    const region = form.region;
    fillRegions(region, countryValue, card.region || "");
    form.country.addEventListener("change", function () {
      fillRegions(region, form.country.value, "");
      if (!form.lat.value && !form.lng.value) {
        const point = countryCenter(form.country.value);
        if (point) writeCoord(form, point);
      }
    });
    const photos = els.detail.querySelector(".photos");
    function photoRows() {
      const rows = [];
      const local = card.localPhotos || [];
      const driveList = (card.drivePhotos || []).filter(function (photo) { return photo.id; });
      const onDrive = {};
      driveList.forEach(function (photo) {
        rows.push({
          label: (photo.name || "Фото") + " · Google Drive",
          name: "",
          driveId: photo.id
        });
        if (photo.name) onDrive[photo.name] = true;
        if (photo.sameAs) onDrive[photo.sameAs] = true;
      });
      local.forEach(function (name) {
        if (onDrive[name]) return;
        rows.push({ label: name + " · ещё не на Диске", name: name, driveId: "" });
      });
      return rows;
    }
    function drawPhotos() {
      photos.innerHTML = "";
      photoRows().forEach(function (row) {
        const line = document.createElement("div");
        line.className = "photo-line";
        line.innerHTML = "<span>" + escapeHtml(row.label) + '</span><button type="button">Убрать из карточки</button>';
        line.querySelector("button").addEventListener("click", function () {
          postJson("/api/photo/unlink", { id: card.id, name: row.name, driveId: row.driveId }).then(function (saved) {
            remember(saved);
            card.localPhotos = saved.localPhotos || [];
            card.drivePhotos = saved.drivePhotos || [];
            card.driveFileId = saved.driveFileId || "";
            drawPhotos();
          }).catch(function (error) {
            form.querySelector(".form-msg").textContent = error.message;
          });
        });
        photos.appendChild(line);
      });
    }
    drawPhotos();
    form.querySelector(".geo").addEventListener("click", function () {
      const msg = form.querySelector(".form-msg");
      const code = form.country.value;
      const regionName = form.region.value.trim();
      const cityName = form.city.value.trim();
      if (!code) {
        msg.textContent = "Сначала выберите страну";
        return;
      }
      const params = new URLSearchParams({ code: code, region: regionName, city: cityName });
      msg.textContent = "Ищу центр…";
      fetch("/api/center?" + params.toString()).then(function (res) {
        return res.json().then(function (data) { return { ok: res.ok, data: data }; });
      }).then(function (result) {
        if (!result.ok || result.data.lat == null) {
          throw new Error((result.data && result.data.error) || "Место не нашлось");
        }
        writeCoord(form, result.data);
        msg.textContent = cityName ? "Центр города" : (regionName ? "Центр области" : "Центр страны");
      }).catch(function (error) {
        msg.textContent = error.message || "Центр не нашёлся. Можно вписать координаты вручную";
      });
    });
    form.querySelector(".cancel").addEventListener("click", function () {
      closeEditor();
      renderDetail(findItem(state.selectedId));
    });
    const danger = form.querySelector(".danger");
    if (danger) {
      danger.addEventListener("click", function () {
        if (!window.confirm("Удалить карточку «" + (card.name || "") + "»?")) return;
        postJson("/api/delete", { id: card.id }).then(function () {
          state.items = state.items.filter(function (it) { return it.id !== card.id; });
          closeEditor();
          state.selectedId = null;
          renderDetail(null);
          renderList();
        }).catch(function (error) {
          form.querySelector(".form-msg").textContent = error.message;
        });
      });
    }
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      const msg = form.querySelector(".form-msg");
      msg.textContent = "Сохраняю…";
      const files = Array.from(form.photo.files || []);
      Promise.all(files.map(function (file) {
        return fileToBase64(file).then(function (encoded) {
          return { name: file.name, base64: encoded };
        });
      })).then(function (encodedPhotos) {
        return postJson("/api/save", {
          id: card.id,
          name: form.name.value.trim(),
          status: form.status.value,
          countryCode: form.country.value,
          region: form.region.value,
          city: form.city.value.trim(),
          notes: form.notes.value.trim(),
          coaWiki: form.coat.value.trim(),
          coaSource: form.coaSource.value.trim(),
          coaSourceLabel: form.coaSourceLabel.value.trim(),
          lat: form.lat.value.trim(),
          lng: form.lng.value.trim(),
          photos: encodedPhotos,
          photoUrls: form.photoUrl.value.split(/\s+/).filter(Boolean)
        });
      }).then(function (saved) {
        remember(saved);
        closeEditor();
        renderList();
        select(saved.id);
      }).catch(function (error) {
        msg.textContent = error.message;
      });
    });
  }

  if (onThisMachine()) {
    els.add.hidden = false;
    els.git.hidden = false;
    els.lan.hidden = false;
  } else if (els.git) {
    els.git.remove();
  }
  els.add.addEventListener("click", function () { openEditor(null); });
  function publishStep() {
    return postJson("/api/publish/step", {}).then(function (step) {
      showNote(step.message || "");
      if (!step.done) return publishStep();
      showNote("Отправляю каталог на Git…");
      return postJson("/api/publish", {});
    });
  }

  els.git.addEventListener("click", function () {
    if (state.publishing) return;
    state.publishing = true;
    showNote("Смотрю, что ещё не на Диске…");
    fetch("/api/publish/plan").then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) throw new Error(data.error || "Не удалось начать отправку");
        return data;
      });
    }).then(function (plan) {
      showNote(plan.message || "");
      return publishStep();
    }).then(function (data) {
      showNote((data && data.message) || "Готово");
    }).catch(function (error) {
      showNote(error.message);
    }).then(function () {
      state.publishing = false;
    });
  });
  fetch("/api/info").then(function (res) { return res.json(); }).then(function (data) {
    if (data.lan) els.lan.textContent = "Телефон в этой сети: " + data.lan;
  }).catch(function () {});

  loadData().then(function (loaded) {
    state.items = loaded[0];
    state.places = loaded[1] || [];
    state.coatFiles = loaded[2] || {};
    renderList();
    initMap();
  }).catch(function () {
    showNote("Не получилось загрузить список магнитов.");
  });
})();

window.AppAPI = (() => {
  const cfg = window.APP_CONFIG;
  const ENTITY_IDS_KEY = "ncfu_entity_ids";
  const inFlightWeekMap = new Map();
  const inFlightSearchMap = new Map();

  function normalizeSearchText(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/[\s\-–—_./\\,()[\]"']+/g, "");
  }

  function toIsoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function parseIsoDate(iso) {
    const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
    return new Date(y, (m || 1) - 1, d || 1);
  }

  function getMonday(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const diff = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - diff);
    return d;
  }

  function addDays(date, days) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    d.setDate(d.getDate() + days);
    return d;
  }

  function trimDeep(val) {
    if (typeof val === "string") return val.trim();
    if (Array.isArray(val)) return val.map(trimDeep);
    if (val && typeof val === "object") {
      return Object.fromEntries(Object.entries(val).map(([k, v]) => [k, trimDeep(v)]));
    }
    return val;
  }

  function normalizeSubGroupFilter(value) {
    const raw = String(value ?? "all").trim().toLowerCase();
    if (!raw || raw === "all" || raw === "0" || raw === "все") return "all";
    if (typeof cfg?.SCHEDULE_API?.parseSubGroupValue === "function") {
      const parsed = cfg.SCHEDULE_API.parseSubGroupValue(raw);
      if (parsed) return parsed;
    }
    const m = raw.match(/^([1-9]|1[0-2])$/);
    return m ? m[1] : "all";
  }

  function filterLessonsBySubGroup(lessons, selectedSubGroup = "all") {
    const list = Array.isArray(lessons) ? lessons : [];
    const target = normalizeSubGroupFilter(selectedSubGroup);
    if (target === "all") return list.slice();

    return list.filter((lesson) => {
      if (!lesson || typeof lesson !== "object") return false;
      let lessonSg = "";

      if (Object.prototype.hasOwnProperty.call(lesson, "subGroup")) {
        const rawSg = String(lesson.subGroup ?? "").trim();
        lessonSg = (rawSg && typeof cfg?.SCHEDULE_API?.parseSubGroupValue === "function")
          ? cfg.SCHEDULE_API.parseSubGroupValue(rawSg)
          : rawSg;
      } else if (typeof cfg?.SCHEDULE_API?.parseSubGroupFromText === "function") {
        lessonSg = cfg.SCHEDULE_API.parseSubGroupFromText(lesson.note || "")
          || cfg.SCHEDULE_API.parseSubGroupFromText(lesson.typeName || "")
          || cfg.SCHEDULE_API.parseSubGroupFromText(lesson.subject || "");
      }

      return !lessonSg || lessonSg === target;
    });
  }

  function isValidCachePayload(data) {
    if (data === null || data === undefined) return false;
    if (Array.isArray(data)) return true;
    if (typeof data === "object") return Object.keys(data).length > 0;
    return false;
  }

  function setCache(key, data) {
    if (!isValidCachePayload(data)) return;
    try {
      localStorage.setItem(`ncfu_cache_${key}`, JSON.stringify({ ts: Date.now(), data }));
    } catch {
      // Если localStorage переполнен — игнорируем
    }
  }

  function getCacheEntry(key, ttlMs, allowExpired = false) {
    try {
      const raw = localStorage.getItem(`ncfu_cache_${key}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !("data" in parsed) || typeof parsed.ts !== "number") {
        return null;
      }
      const expired = Boolean(ttlMs && Date.now() - parsed.ts > ttlMs);
      if (expired && !allowExpired) return null;
      return { data: parsed.data, ts: parsed.ts, expired };
    } catch {
      return null;
    }
  }

  function getCache(key, ttlMs, allowExpired = false) {
    const entry = getCacheEntry(key, ttlMs, allowExpired);
    return entry ? entry.data : null;
  }

  function clearAllCaches(includePersonalOnly = false) {
    const toDelete = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith("ncfu_cache_")) continue;
      if (includePersonalOnly) {
        if (k.includes("studies") || k.includes("zachetka") || k.includes("term_")) toDelete.push(k);
      } else {
        toDelete.push(k);
      }
    }
    toDelete.forEach((k) => localStorage.removeItem(k));
  }

  function getResolvedEntityId(type, name) {
    try {
      const map = JSON.parse(localStorage.getItem(ENTITY_IDS_KEY) || "{}");
      return map[`${type}_${normalizeSearchText(name)}`] || "";
    } catch {
      return "";
    }
  }

  function saveResolvedEntityId(type, name, id) {
    if (!name || !id || !/^\d+$/.test(String(id))) return;
    try {
      const map = JSON.parse(localStorage.getItem(ENTITY_IDS_KEY) || "{}");
      map[`${type}_${normalizeSearchText(name)}`] = String(id);
      localStorage.setItem(ENTITY_IDS_KEY, JSON.stringify(map));
    } catch {
      // ignore
    }
  }

  function isWorkerConfigured() {
    return Boolean(cfg.WORKER_BASE && !cfg.WORKER_BASE.includes("ВАШ-ВОРКЕР"));
  }

  function isScheduleConfigured() {
    return isWorkerConfigured() && cfg.SCHEDULE_API.enabled && cfg.SCHEDULE_API.searchUrl && cfg.SCHEDULE_API.weekUrl;
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = cfg.REQUEST_TIMEOUT_MS || 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("Превышено время ожидания сервера");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function parseJsonSafe(res) {
    const text = await res.text();
    if (!text || !text.trim()) return { ok: false, error: "Пустой ответ сервера" };
    try {
      return JSON.parse(text);
    } catch {
      return { ok: false, error: `Некорректный ответ сервера (${res.status})` };
    }
  }

  // ---- Встроенное демо-расписание (если SCHEDULE_API.enabled === false) ----
  const DEMO_ENTITIES = [
    { type: "group", id: "ИНС-Б-О-26-2", name: "ИНС-Б-О-26-2", sub: "Информационные системы и технологии" },
    { type: "group", id: "ПИ-Б-О-26-1", name: "ПИ-Б-О-26-1", sub: "Прикладная информатика" },
    { type: "group", id: "ИВТ-Б-О-25-1", name: "ИВТ-Б-О-25-1", sub: "Информатика и ВТ" },
    { type: "teacher", id: "Мартенс В. Я.", name: "Мартенс В. Я.", sub: "Кафедра физики" },
    { type: "teacher", id: "Орлянский В. В.", name: "Орлянский В. В.", sub: "Кафедра философии" },
    { type: "teacher", id: "Щербинина О. В.", name: "Щербинина О. В.", sub: "Кафедра иностранных языков" },
    { type: "teacher", id: "Любушкина Е. Ю.", name: "Любушкина Е. Ю.", sub: "Кафедра истории" },
    { type: "room", id: "20-314", name: "20-314", sub: "Корпус 20, лекционная" },
    { type: "room", id: "20-408", name: "20-408", sub: "Корпус 20, компьютерный класс" },
    { type: "room", id: "9-215", name: "9-215", sub: "Корпус 9, аудитория" }
  ];

  const DEMO_TEMPLATE = [
    { dow: 1, start: "09:50", end: "11:20", subject: "Алгебра", typeName: "Лекция", category: "lec", teacher: "Мартенс В. Я.", room: "20-314", group: "ИНС-Б-О-26-2" },
    { dow: 1, start: "11:30", end: "13:00", subject: "Введение в DevOps", typeName: "Практика", category: "prac", teacher: "Щербинина О. В.", room: "20-408", group: "ИНС-Б-О-26-2" },
    { dow: 2, start: "08:00", end: "09:30", subject: "Физика", typeName: "Лекция", category: "lec", teacher: "Мартенс В. Я.", room: "20-314", group: "ИНС-Б-О-26-2" },
    { dow: 2, start: "09:50", end: "11:20", subject: "Английский язык", typeName: "Практика", category: "prac", teacher: "Щербинина О. В.", room: "9-215", group: "ИНС-Б-О-26-2" },
    { dow: 2, start: "11:30", end: "13:00", subject: "История России", typeName: "Лекция", category: "lec", teacher: "Любушкина Е. Ю.", room: "20-314", group: "ИНС-Б-О-26-2" },
    { dow: 2, start: "13:20", end: "14:50", subject: "Информационные технологии и программирование", typeName: "Практика", category: "prac", teacher: "Орлянский В. В.", room: "20-408", group: "ИНС-Б-О-26-2" },
    { dow: 3, start: "09:50", end: "11:20", subject: "Философия", typeName: "Лекция", category: "lec", teacher: "Орлянский В. В.", room: "9-215", group: "ИНС-Б-О-26-2" },
    { dow: 4, start: "11:30", end: "13:00", subject: "Введение в DevOps", typeName: "Лекция", category: "lec", teacher: "Мартенс В. Я.", room: "20-314", group: "ИНС-Б-О-26-2" },
    { dow: 4, start: "13:20", end: "14:50", subject: "Алгебра", typeName: "Практика", category: "prac", teacher: "Любушкина Е. Ю.", room: "20-408", group: "ИНС-Б-О-26-2" },
    { dow: 5, start: "09:50", end: "11:20", subject: "Английский язык", typeName: "Практика", category: "prac", teacher: "Щербинина О. В.", room: "9-215", group: "ИНС-Б-О-26-2" },
    { dow: 6, start: "09:50", end: "11:20", subject: "Физическая культура и спорт", typeName: "Практика", category: "prac", teacher: "Орлянский В. В.", room: "9-215", group: "ИНС-Б-О-26-2" },
    { dow: 2, start: "09:50", end: "11:20", subject: "Основы алгоритмизации", typeName: "Практика", category: "prac", teacher: "Любушкина Е. Ю.", room: "20-408", group: "ПИ-Б-О-26-1" },
    { dow: 3, start: "11:30", end: "13:00", subject: "Базы данных", typeName: "Лекция", category: "lec", teacher: "Мартенс В. Я.", room: "20-314", group: "ИВТ-Б-О-25-1" }
  ];

  function buildDemoWeekLessons(entity, mondayDate) {
    const out = [];
    const targetNorm = normalizeSearchText(entity.name || entity.id);
    for (let i = 0; i < 7; i++) {
      const d = addDays(mondayDate, i);
      const dow = d.getDay();
      if (dow === 0) continue;
      const iso = toIsoDate(d);
      DEMO_TEMPLATE.forEach((tpl, idx) => {
        if (tpl.dow !== dow) return;
        const match =
          (entity.type === "group" && normalizeSearchText(tpl.group) === targetNorm) ||
          (entity.type === "teacher" && normalizeSearchText(tpl.teacher) === targetNorm) ||
          (entity.type === "room" && normalizeSearchText(tpl.room) === targetNorm);
        if (!match) return;
        out.push({
          id: `demo_${iso}_${idx}`,
          date: iso,
          startTime: tpl.start,
          endTime: tpl.end,
          subject: tpl.subject,
          typeName: tpl.typeName,
          category: tpl.category,
          teacher: tpl.teacher,
          teacherId: tpl.teacher,
          room: tpl.room,
          roomId: tpl.room,
          groups: [tpl.group],
          groupObjs: [{ id: tpl.group, name: tpl.group }],
          subGroup: "",
          note: ""
        });
      });
    }
    return out;
  }

  function extractBalancedObject(src, startIdx) {
    let depth = 0;
    let inString = false;
    let stringChar = "";
    let escaped = false;

    for (let i = startIdx; i < src.length; i++) {
      const ch = src[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === stringChar) inString = false;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inString = true;
        stringChar = ch;
      } else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return src.slice(startIdx, i + 1);
      }
    }
    return null;
  }

  function extractViewModelFromHtml(html) {
    const marker = /var\s+viewModel\s*=\s*/i.exec(html);
    if (!marker) return null;
    const braceIdx = html.indexOf("{", marker.index + marker[0].length);
    if (braceIdx === -1) return null;
    const rawObj = extractBalancedObject(html, braceIdx);
    if (!rawObj) return null;
    const normalized = rawObj.replace(/JSON\.parse\(("(?:\\.|[^"\\])*")\)/g, (_, strLit) => {
      try {
        return JSON.stringify(JSON.parse(strLit));
      } catch {
        return strLit;
      }
    });
    try {
      return JSON.parse(normalized);
    } catch {
      return null;
    }
  }

  function parseSearchHtml(html) {
    const results = [];
    const seen = new Set();

    const pushItem = (item) => {
      if (!item || !item.name || !item.id) return;
      const key = `${item.type}_${item.id}_${normalizeSearchText(item.name)}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push(item);
      saveResolvedEntityId(item.type, item.name, item.id);
    };

    // 1. Попытка разобрать встроенный var viewModel
    const vm = extractViewModelFromHtml(html);
    if (vm && typeof vm === "object") {
      const scanNode = (node, hintType = "") => {
        if (!node) return;
        if (Array.isArray(node)) {
          node.forEach((child) => scanNode(child, hintType));
          return;
        }
        if (typeof node === "object") {
          const maybeName = node.Name || node.name || node.Title || node.title || node.FullName || node.Text;
          const maybeId = node.Id ?? node.id ?? node.TargetId ?? node.targetId ?? node.Code ?? node.code;
          if (maybeName && maybeId !== undefined && !Array.isArray(node.Lessons)) {
            const norm = cfg.SCHEDULE_API.normalizeSearchItem({ ...node, type: node.type || node.Type || hintType });
            if (norm.name && norm.id && (hintType || node.Type || node.targetType || node.TargetType || node.Url || node.url)) {
              pushItem(norm);
            }
          }
          Object.entries(node).forEach(([k, v]) => {
            if (!v || typeof v !== "object") return;
            const kl = k.toLowerCase();
            let nextHint = hintType;
            if (kl.includes("group")) nextHint = "group";
            else if (kl.includes("teach") || kl.includes("person") || kl.includes("lector")) nextHint = "teacher";
            else if (kl.includes("aud") || kl.includes("room")) nextHint = "room";
            scanNode(v, nextHint);
          });
        }
      };
      scanNode(vm.Model || vm.model || vm);
    }

    // 2. Попытка разобрать ссылки /schedule/person|teacher|group|aud/...
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      doc.querySelectorAll('a[href*="/schedule/"]').forEach((a) => {
        const href = a.getAttribute("href") || "";
        const match = href.match(/\/schedule\/(person|teacher|group|aud|auditory|room)\/([^/?#]+)/i);
        if (!match) return;
        const kindRaw = match[1].toLowerCase();
        const type = (kindRaw === "person" || kindRaw === "teacher")
          ? "teacher"
          : (kindRaw === "aud" || kindRaw === "auditory" || kindRaw === "room")
            ? "room"
            : "group";
        const id = decodeURIComponent(match[2]).trim();
        const name = (a.textContent || "").replace(/\s+/g, " ").trim();
        if (!name || !id) return;
        const subEl = a.parentElement?.querySelector("small, .sub, .muted, .desc");
        const sub = subEl ? subEl.textContent.replace(/\s+/g, " ").trim() : "";
        pushItem({ type, id, name, sub: sub !== name ? sub : "" });
      });
    } catch {
      // ignore DOMParser errors
    }

    return results;
  }

  async function proxyFetch(targetUrl, method = "POST", bodyObj = null, expect = "auto") {
    const proxied = `${cfg.WORKER_BASE}/?url=${encodeURIComponent(targetUrl)}`;
    const headers = {};
    const fetchOptions = { method, headers };

    if (method !== "GET" && method !== "HEAD" && bodyObj !== null) {
      headers["Content-Type"] = "application/json";
      fetchOptions.body = JSON.stringify(bodyObj);
    }

    const res = await fetchWithTimeout(proxied, fetchOptions);
    if (!res.ok) throw new Error(`Ошибка расписания (${res.status})`);

    const rawText = await res.text();
    if (expect === "text") return rawText;

    const trimmed = rawText.trim();
    if (!trimmed) return null;

    if (expect === "json" || trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed);
      } catch {
        if (expect === "json") throw new Error("Некорректный JSON от сервера расписания");
      }
    }
    return rawText;
  }

  async function executeSingleSearch(queryStr) {
    const sApi = cfg.SCHEDULE_API;
    const method = (sApi.searchMethod || "GET").toUpperCase();
    const targetUrl = method === "GET" && typeof sApi.buildSearchUrl === "function"
      ? sApi.buildSearchUrl(queryStr)
      : sApi.searchUrl;

    const payload = await proxyFetch(
      targetUrl,
      method,
      method === "GET" ? null : sApi.buildSearchBody(queryStr, "all"),
      "auto"
    );

    if (typeof payload === "string") {
      return parseSearchHtml(payload);
    }
    const arr = Array.isArray(payload) ? payload : (payload?.items || payload?.results || payload?.data || payload?.Model || []);
    return arr
      .map((item) => sApi.normalizeSearchItem(item))
      .filter((item) => {
        if (item.name && item.id) {
          saveResolvedEntityId(item.type, item.name, item.id);
          return true;
        }
        return false;
      });
  }

  async function searchScheduleEntities(query, type = "all") {
    const rawQ = String(query || "").trim();
    const normQ = normalizeSearchText(rawQ);
    if (!isScheduleConfigured()) {
      return DEMO_ENTITIES.filter((item) => {
        if (type !== "all" && item.type !== type) return false;
        if (!normQ) return true;
        return normalizeSearchText(item.name).includes(normQ) || normalizeSearchText(item.sub).includes(normQ);
      });
    }

    if (!rawQ) return [];

    const dedupeKey = `${normalizeSearchText(rawQ)}__${type}`;
    if (inFlightSearchMap.has(dedupeKey)) {
      return inFlightSearchMap.get(dedupeKey);
    }

    const job = (async () => {
      const filterItems = (items) => items.filter((item) => {
        if (!item.name) return false;
        if (type !== "all" && item.type !== type) return false;
        if (!normQ) return true;
        return normalizeSearchText(item.name).includes(normQ) || normalizeSearchText(item.sub).includes(normQ);
      });

      let list = await executeSingleSearch(rawQ);
      let filtered = filterItems(list);

      // Если пользователь ввёл название группы без дефисов (напр. "инсбо262") — пробуем префикс из букв
      if (!filtered.length && !rawQ.includes("-") && /^[а-яёa-z]{2,}\d/i.test(rawQ)) {
        const prefixMatch = rawQ.match(/^([а-яёa-z]{2,4})/i);
        if (prefixMatch && prefixMatch[1].toLowerCase() !== rawQ.toLowerCase()) {
          list = await executeSingleSearch(prefixMatch[1]);
          filtered = filterItems(list);
        }
      }

      return filtered;
    })();

    inFlightSearchMap.set(dedupeKey, job);
    try {
      return await job;
    } finally {
      inFlightSearchMap.delete(dedupeKey);
    }
  }

  async function resolveGroupEntityByName(groupName) {
    const rawName = String(groupName || "").trim();
    const normTarget = normalizeSearchText(rawName);
    if (!normTarget) return null;

    const normalizedQuery = rawName
      .replace(/[–—]/g, "-")
      .replace(/\s*-\s*/g, "-")
      .replace(/\s+/g, " ")
      .trim();

    const findExact = (items) => {
      if (!Array.isArray(items)) return null;
      return items.find((item) =>
        item &&
        item.type === "group" &&
        item.id &&
        item.name &&
        normalizeSearchText(item.name) === normTarget
      ) || null;
    };

    try {
      let exact = findExact(await searchScheduleEntities(rawName, "group"));

      if (!exact && normalizedQuery && normalizedQuery !== rawName) {
        exact = findExact(await searchScheduleEntities(normalizedQuery, "group"));
      }

      if (!exact) {
        const prefixMatch = normalizedQuery.match(/^([а-яёa-z]{2,6})/i);
        if (prefixMatch && normalizeSearchText(prefixMatch[1]) !== normTarget) {
          exact = findExact(await searchScheduleEntities(prefixMatch[1], "group"));
        }
      }

      if (!exact) return null;

      const entity = {
        type: "group",
        id: String(exact.id).trim(),
        name: String(exact.name).trim()
      };
      saveResolvedEntityId("group", entity.name, entity.id);
      return entity;
    } catch {
      return null;
    }
  }

  async function resolveEntityId(entity) {
    if (!entity || /^\d+$/.test(String(entity.id || "").trim())) return entity;
    const cachedId = getResolvedEntityId(entity.type, entity.name || entity.id);
    if (cachedId) return { ...entity, id: cachedId };

    try {
      const items = await searchScheduleEntities(entity.name || entity.id, entity.type);
      const normTarget = normalizeSearchText(entity.name || entity.id);
      const exact = items.find((i) => normalizeSearchText(i.name) === normTarget) || (items.length === 1 ? items[0] : null);
      if (exact && exact.id) {
        saveResolvedEntityId(entity.type, entity.name, exact.id);
        return { ...entity, id: exact.id };
      }
    } catch {
      // Если поиск не сработал — попробуем отправить исходный объект
    }
    return entity;
  }

  function flattenScheduleResponse(raw, mondayIso) {
    const sApi = cfg.SCHEDULE_API;
    const norm = (item, d) => sApi.normalizeLesson(item, d);
    const list = [];

    const pushDayArray = (arr, fallbackDate) => {
      arr.forEach((item) => {
        if (!item || typeof item !== "object") return;
        const inner = item.Lessons || item.lessons || item.Pairs || item.pairs;
        if (Array.isArray(inner)) {
          const d = sApi.normalizeDateIso(item.Date || item.date || item.DayDate, fallbackDate);
          inner.forEach((l) => list.push(norm(l, d)));
        } else {
          list.push(norm(item, fallbackDate));
        }
      });
    };

    if (Array.isArray(raw)) {
      pushDayArray(raw, mondayIso);
    } else if (raw && typeof raw === "object") {
      const days = raw.Days || raw.days || raw.WeekDays || raw.weekDays || raw.Schedule || raw.schedule || raw.Data || raw.data || raw.Model || raw.model;
      if (Array.isArray(days)) {
        pushDayArray(days, mondayIso);
      } else if (days && typeof days === "object") {
        Object.entries(days).forEach(([k, v]) => {
          const d = sApi.normalizeDateIso(k, mondayIso);
          if (Array.isArray(v)) pushDayArray(v, d);
        });
      } else {
        Object.entries(raw).forEach(([k, v]) => {
          if (Array.isArray(v) && (/^\d{4}-\d{2}-\d{2}/.test(k) || /^\d{2}\.\d{2}\.\d{4}/.test(k))) {
            pushDayArray(v, sApi.normalizeDateIso(k, mondayIso));
          }
        });
      }
    }

    const seen = new Set();
    return list
      .filter((l) => {
        if (!l.date || !/^\d{4}-\d{2}-\d{2}$/.test(l.date)) return false;
        if (parseIsoDate(l.date).getDay() === 0) return false;
        const key = `${l.date}_${l.startTime}_${l.endTime}_${normalizeSearchText(l.subject)}_${normalizeSearchText(l.room)}_${normalizeSearchText(l.subGroup || "")}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => {
        const cmp = `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`);
        if (cmp !== 0) return cmp;
        return String(a.subGroup || "").localeCompare(String(b.subGroup || ""), "ru", { numeric: true });
      });
  }

  async function fetchWeekSchedule(entity, mondayDate, force = false) {
    const mondayIso = toIsoDate(mondayDate);
    const cacheKey = `sched_${entity.type}_${normalizeSearchText(entity.name || entity.id)}_${mondayIso}`;

    if (!force) {
      const cached = getCache(cacheKey, cfg.CACHE_TTL_SCHEDULE_MS, !navigator.onLine);
      if (Array.isArray(cached)) {
        return { lessons: cached, isDemo: !isScheduleConfigured(), isStale: !navigator.onLine };
      }
    }

    if (!isScheduleConfigured()) {
      const demo = buildDemoWeekLessons(entity, mondayDate);
      setCache(cacheKey, demo);
      return { lessons: demo, isDemo: true, isStale: false };
    }

    if (inFlightWeekMap.has(cacheKey)) {
      return inFlightWeekMap.get(cacheKey);
    }

    const job = (async () => {
      try {
        const resolved = await resolveEntityId(entity);
        const sApi = cfg.SCHEDULE_API;
        const raw = await proxyFetch(
          sApi.weekUrl,
          sApi.weekMethod,
          sApi.buildWeekBody(resolved, mondayIso),
          "json"
        );
        const lessons = flattenScheduleResponse(raw, mondayIso);
        if (Array.isArray(lessons)) {
          setCache(cacheKey, lessons);
        }
        return { lessons, isDemo: false, isStale: false, resolvedId: resolved.id };
      } catch (err) {
        const stale = getCache(cacheKey, 0, true);
        if (Array.isArray(stale)) {
          return { lessons: stale, isDemo: false, isStale: true };
        }
        throw err;
      }
    })();

    inFlightWeekMap.set(cacheKey, job);
    try {
      return await job;
    } finally {
      inFlightWeekMap.delete(cacheKey);
    }
  }

  // ---- Авторизация и личный кабинет ----
  async function authInit() {
    const res = await fetchWithTimeout(`${cfg.WORKER_BASE}/auth/init`);
    return parseJsonSafe(res);
  }

  async function authLogin(payload) {
    const res = await fetchWithTimeout(`${cfg.WORKER_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return { status: res.status, data: await parseJsonSafe(res) };
  }

  async function fetchStudies(cookie) {
    const res = await fetchWithTimeout(`${cfg.WORKER_BASE}/api/studies`, {
      headers: { "X-Ecampus-Cookie": cookie }
    });
    return { status: res.status, data: await parseJsonSafe(res) };
  }

  async function fetchCourses(cookie, studentId, termId) {
    const res = await fetchWithTimeout(`${cfg.WORKER_BASE}/api/courses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ecampus-Cookie": cookie },
      body: JSON.stringify({ studentId, termId: Number(termId) })
    });
    return { status: res.status, data: await parseJsonSafe(res) };
  }

  async function fetchLessons(cookie, studentId, lessonTypeId) {
    const res = await fetchWithTimeout(`${cfg.WORKER_BASE}/api/lessons`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ecampus-Cookie": cookie },
      body: JSON.stringify({ studentId, lessonTypeId })
    });
    return { status: res.status, data: await parseJsonSafe(res) };
  }

  async function fetchZachetka(cookie) {
    const res = await fetchWithTimeout(`${cfg.WORKER_BASE}/api/zachetka`, {
      headers: { "X-Ecampus-Cookie": cookie }
    });
    return { status: res.status, data: await parseJsonSafe(res) };
  }

  return {
    normalizeSearchText,
    toIsoDate,
    parseIsoDate,
    getMonday,
    addDays,
    trimDeep,
    setCache,
    getCache,
    getCacheEntry,
    clearAllCaches,
    isWorkerConfigured,
    isScheduleConfigured,
    searchScheduleEntities,
    resolveGroupEntityByName,
    filterLessonsBySubGroup,
    fetchWeekSchedule,
    authInit,
    authLogin,
    fetchStudies,
    fetchCourses,
    fetchLessons,
    fetchZachetka
  };
})();
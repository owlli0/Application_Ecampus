(() => {
  const API = window.AppAPI;
  const CFG = window.APP_CONFIG;
  const systemDarkMq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  const isInitiallyAuth = Boolean(localStorage.getItem("ecampusCookie"));
  const initialMyGroup = isInitiallyAuth
    ? loadJson("ncfu_my_group", null)
    : { ...CFG.DEFAULT_GROUP };
  const initialMySubGroup = normalizeSubGroupChoice(loadJson("ncfu_my_subgroup", "all"));

  const state = {
    isAuth: isInitiallyAuth,
    activeTab: "schedule",
    pendingAuth: { cookie: "", token: "" },
    deferredInstallPrompt: null,

    // Моя группа и подгруппа (Профиль + Главная)
    myGroup: initialMyGroup,
    mySubGroup: initialMySubGroup,

    // Расписание (независимо от подгруппы в Профиле)
    schedEntity: loadJson("ncfu_last_entity", initialMyGroup || { ...CFG.DEFAULT_GROUP }),
    schedFavorites: loadJson("ncfu_favorites", []),
    schedSubGroup: normalizeSubGroupChoice(loadJson("ncfu_sched_subgroup", "all")),
    schedShowPastDays: false,
    schedSelectedDate: new Date(),
    schedCalMonth: new Date(),
    schedCalOpen: false,
    schedLessonsMap: {},
    schedDaysDots: {},
    schedSearchResults: [],
    schedRecent: loadJson("ncfu_recent_entities", []),
    schedReqSeq: 0,
    todayLessons: [],
    homeDisplayDateIso: "",
    homeDisplayLessons: [],
    scheduleIsDemo: !API.isScheduleConfigured(),

    // Учёба
    studies: {
      studentName: "",
      studentGroup: "",
      specialityName: "",
      photoUrl: "",
      studentId: null,
      terms: [],
      selectedTermId: null,
      courses: [],
      termsCache: {},
      filter: "all",
      allExpanded: false
    },

    // Зачётка
    zachetka: null,
    zachetkaFilter: "all",

    // Оформление
    theme: loadJson("ncfu_theme", { ...CFG.DEFAULT_THEME }),
    lastOfflineDataTs: 0,
    liveTimerId: null,
    lastLivePhaseKey: ""
  };

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore
    }
  }

  function normalizeSubGroupChoice(val) {
    const s = String(val ?? "all").trim();
    return ["all", "1", "2"].includes(s) ? s : "all";
  }

  function formatEntityDisplayName(entity, stripDegree = false) {
    if (!entity || !entity.name) return "";
    if (entity.type === "room") {
      return CFG.parseRoomInfo(entity.name).display;
    }
    if (entity.type === "teacher" && stripDegree && typeof CFG.stripAcademicDegree === "function") {
      return CFG.stripAcademicDegree(entity.name);
    }
    return entity.name;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function capitalize(str) {
    const s = String(str || "");
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
  }

  function showToast(text) {
    const el = document.getElementById("toastEl");
    if (!el) return;
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function formatUpdatedAt(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return "";
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return "";
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${dd}.${mm} ${hh}:${min}`;
  }

  function isNetworkError(err) {
    if (!navigator.onLine) return true;
    if (!err) return false;
    if (err.name === "TypeError" || err.name === "AbortError") return true;
    const msg = String(err.message || err).toLowerCase();
    return msg.includes("failed to fetch") || msg.includes("network") || msg.includes("ожидания") || msg.includes("нет подключения");
  }

  function showOfflineBanner(ts = 0) {
    const el = document.getElementById("offlineBanner");
    if (ts && Number.isFinite(Number(ts))) state.lastOfflineDataTs = Number(ts);
    const stamp = formatUpdatedAt(state.lastOfflineDataTs);
    if (el) {
      el.textContent = stamp
        ? `Офлайн-режим • данные от ${stamp}`
        : "Офлайн-режим • показаны сохранённые данные";
      el.classList.remove("hidden");
    }
    setStatus("Офлайн", "warn");
  }

  function hideOfflineBanner() {
    const el = document.getElementById("offlineBanner");
    if (el) el.classList.add("hidden");
  }

  function refreshActiveTabInBackground() {
    if (!navigator.onLine) return;
    if (state.activeTab === "home") {
      loadTodayHomeSchedule(true);
      loadStudiesPortal(true);
    } else if (state.activeTab === "schedule") {
      loadScheduleForSelectedWeek(true);
      if (state.schedCalOpen) loadDotsForCalendarMonth(state.schedCalMonth, true);
    } else if (state.activeTab === "subjects") {
      loadStudiesPortal(true);
    } else if (state.activeTab === "zachetka") {
      loadZachetka(true);
    }
  }

  function setStatus(text, kind = "ok") {
    const sub = document.getElementById("topSubtitleText");
    const dot = document.getElementById("topStatusDot");
    if (sub) sub.textContent = text;
    if (dot) {
      dot.className = "status-dot";
      if (kind !== "ok") dot.classList.add(kind);
    }
  }

  function hexToRgb(hex) {
    const clean = String(hex || "").replace("#", "");
    if (clean.length !== 6) return "56, 189, 248";
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
  }

  function isColorLight(hex) {
    const clean = String(hex || "").replace("#", "");
    if (clean.length !== 6) return false;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 145;
  }

  function resolveEffectivePalette(themeObj) {
    if (themeObj.preset === "system") {
      const prefersDark = systemDarkMq ? systemDarkMq.matches : true;
      const base = prefersDark ? CFG.THEME_PRESETS.dark : CFG.THEME_PRESETS.light;
      return {
        bg: base.bg,
        card: base.card,
        accent: base.accent,
        lecture: base.lecture,
        practice: base.practice,
        text: base.text,
        isLight: !prefersDark,
        isLiquid: false
      };
    }

    const isLight = themeObj.preset === "light" || isColorLight(themeObj.bg);
    return {
      bg: themeObj.bg,
      card: themeObj.card,
      accent: themeObj.accent,
      lecture: themeObj.lecture,
      practice: themeObj.practice,
      text: themeObj.text,
      isLight,
      isLiquid: themeObj.preset === "liquid"
    };
  }

  function applyTheme(themeObj) {
    state.theme = { ...CFG.DEFAULT_THEME, ...themeObj };
    const palette = resolveEffectivePalette(state.theme);

    const r = document.documentElement.style;
    r.setProperty("--bg", palette.bg);
    r.setProperty("--card-bg", palette.card);
    r.setProperty("--accent", palette.accent);
    r.setProperty("--accent-rgb", hexToRgb(palette.accent));
    r.setProperty("--accent-fg", isColorLight(palette.accent) ? "#000000" : "#ffffff");
    r.setProperty("--lecture", palette.lecture);
    r.setProperty("--lecture-rgb", hexToRgb(palette.lecture));
    r.setProperty("--practice", palette.practice);
    r.setProperty("--practice-rgb", hexToRgb(palette.practice));
    r.setProperty("--text", palette.text);
    r.setProperty("--radius", `${state.theme.radius}px`);

    document.body.classList.toggle("light-theme", palette.isLight);
    document.body.classList.toggle("liquid-glass", palette.isLiquid);
    document.body.classList.toggle("compact", state.theme.density === "compact");

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", palette.bg);

    saveJson("ncfu_theme", state.theme);
    syncThemeControls(palette);
  }

  function syncThemeControls(palette = resolveEffectivePalette(state.theme)) {
    const map = {
      pickBg: palette.bg,
      pickCard: palette.card,
      pickAccent: palette.accent,
      pickLec: palette.lecture,
      pickPrac: palette.practice,
      pickText: palette.text
    };
    Object.entries(map).forEach(([id, val]) => {
      const el = document.getElementById(id);
      if (el) el.value = val;
    });
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.preset === state.theme.preset);
    });
    document.querySelectorAll("[data-radius]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.radius === String(state.theme.radius));
    });
    document.querySelectorAll("[data-density]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.density === state.theme.density);
    });
  }

  function entityKeyOf(entity) {
    if (!entity) return "";
    return `${entity.type}_${API.normalizeSearchText(entity.name || entity.id)}`;
  }

  function currentEntityKey() {
    return entityKeyOf(state.schedEntity);
  }

  function isSameGroup(a, b) {
    return Boolean(
      a && b &&
      a.type === "group" && b.type === "group" &&
      API.normalizeSearchText(a.name || a.id) === API.normalizeSearchText(b.name || b.id)
    );
  }

  function hasMyGroup() {
    return Boolean(state.myGroup && state.myGroup.name);
  }

  function getMyGroupLabel() {
    return hasMyGroup() ? state.myGroup.name : (state.isAuth ? "Группа не указана" : CFG.DEFAULT_GROUP.name);
  }

  async function syncMyGroupFromAccount(rawGroupName) {
    const cleanName = String(rawGroupName || "").trim();
    if (!cleanName || !state.isAuth) return;

    const normClean = API.normalizeSearchText(cleanName);
    const sameAsCurrent = hasMyGroup() && API.normalizeSearchText(state.myGroup.name) === normClean;
    const hasNumericId = hasMyGroup() && /^\d+$/.test(String(state.myGroup.id || "").trim());

    if (!sameAsCurrent) {
      state.myGroup = { type: "group", id: cleanName, name: cleanName };
      saveJson("ncfu_my_group", state.myGroup);
      renderProfile();
      renderHomeStats();
    }

    if (!sameAsCurrent || !hasNumericId) {
      const resolved = await API.resolveGroupEntityByName(cleanName);
      if (!state.isAuth) return;
      if (state.myGroup && API.normalizeSearchText(state.myGroup.name) !== normClean) return;
      if (resolved) {
        state.myGroup = resolved;
        saveJson("ncfu_my_group", state.myGroup);
        renderProfile();
        renderHomeStats();
      }
      if (state.activeTab === "home") {
        loadTodayHomeSchedule(false);
      }
    }
  }

  function setMySubGroup(val) {
    const next = normalizeSubGroupChoice(val);
    state.mySubGroup = next;
    saveJson("ncfu_my_subgroup", next);
    renderProfileSubGroupControls();

    state.lastLivePhaseKey = computeLivePhaseKey();
    renderHomeTodayLessons();
  }

  function openMyGroupCurrentWeek() {
    const today = new Date();
    const target = hasMyGroup() ? { ...state.myGroup } : { ...CFG.DEFAULT_GROUP };
    state.schedEntity = target;
    saveJson("ncfu_last_entity", state.schedEntity);
    state.schedSelectedDate = today;
    state.schedCalMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    state.schedShowPastDays = false;
    state.schedLessonsMap = {};
    state.schedDaysDots = {};
    switchTab("schedule");
  }

  // ---- Навигация ----
  const TAB_TITLES = {
    home: "Главная",
    schedule: "Расписание",
    subjects: "Предметы",
    zachetka: "Зачётная книжка",
    profile: "Профиль",
    auth: "Авторизация"
  };

  function updateAuthModeUI() {
    state.isAuth = Boolean(localStorage.getItem("ecampusCookie"));
    document.body.classList.toggle("auth-mode", state.isAuth);
    document.body.classList.toggle("guest-mode", !state.isAuth);

    document.getElementById("navHomeBtn").classList.toggle("hidden", !state.isAuth);
    document.getElementById("navSubjectsBtn").classList.toggle("hidden", !state.isAuth);
    document.getElementById("navZachetkaBtn").classList.toggle("hidden", !state.isAuth);
    document.getElementById("navProfileBtn").classList.toggle("hidden", !state.isAuth);
    document.getElementById("navAuthBtn").classList.toggle("hidden", state.isAuth);
  }

  function switchTab(tabName) {
    if (!state.isAuth && !["schedule", "auth"].includes(tabName)) tabName = "auth";
    if (state.isAuth && tabName === "auth") tabName = "home";

    closeCalendarModal();
    state.activeTab = tabName;
    document.getElementById("topTitle").textContent = TAB_TITLES[tabName] || "СКФУ";
    renderFavoritesBar();

    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    const targetScreen = document.getElementById(`screen-${tabName}`);
    if (targetScreen) targetScreen.classList.add("active");

    document.querySelectorAll(".nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabName);
    });

    if (tabName === "auth") initAuthScreen();
    if (tabName === "schedule") ensureScheduleLoaded(false);
    if (tabName === "home") {
      renderHomeStats();
      loadTodayHomeSchedule(false);
    }
    if (tabName === "zachetka") loadZachetka(false);
    if (tabName === "profile") renderProfile();

    state.lastLivePhaseKey = computeLivePhaseKey();
    history.replaceState(null, "", `#${tabName}`);
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // ---- Авторизация ----
  async function initAuthScreen() {
    const img = document.getElementById("loginCaptchaImg");
    const errBox = document.getElementById("loginErrorBox");
    errBox.style.display = "none";

    if (!API.isWorkerConfigured()) {
      errBox.textContent = "Укажите адрес вашего Cloudflare Worker в файле config.js (WORKER_BASE).";
      errBox.style.display = "block";
      return;
    }

    img.alt = "Загрузка...";
    img.src = "";
    try {
      const data = await API.authInit();
      if (data.ok) {
        state.pendingAuth = { cookie: data.cookie, token: data.token };
        img.src = data.captcha;
      } else {
        errBox.textContent = data.error || "Не удалось загрузить капчу eCampus";
        errBox.style.display = "block";
      }
    } catch (err) {
      errBox.textContent = err.message || "Ошибка соединения с Worker";
      errBox.style.display = "block";
    }
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const login = document.getElementById("loginUsername").value.trim();
    const password = document.getElementById("loginPassword").value;
    const code = document.getElementById("loginCaptchaInput").value.trim();
    const btn = document.getElementById("loginSubmitBtn");
    const errBox = document.getElementById("loginErrorBox");

    errBox.style.display = "none";
    btn.disabled = true;
    btn.textContent = "Вход...";

    try {
      const { data } = await API.authLogin({
        login,
        password,
        code,
        token: state.pendingAuth.token,
        cookie: state.pendingAuth.cookie
      });
      if (data.ok && data.cookie) {
        localStorage.removeItem("ncfu_my_group");
        localStorage.removeItem("ncfu_last_entity");
        API.clearAllCaches(true);
        state.myGroup = null;
        state.studies.studentGroup = "";
        state.todayLessons = [];
        state.homeDisplayDateIso = "";
        state.homeDisplayLessons = [];
        localStorage.setItem("ecampusCookie", data.cookie);
        updateAuthModeUI();
        showToast("Вход выполнен");
        switchTab("home");
        Promise.allSettled([loadZachetka(true), loadStudiesPortal(true)]);
      } else {
        errBox.textContent = data.error || "Неверный логин, пароль или код";
        errBox.style.display = "block";
        document.getElementById("loginCaptchaInput").value = "";
        await initAuthScreen();
      }
    } catch (err) {
      errBox.textContent = err.message || "Ошибка сети при входе";
      errBox.style.display = "block";
    } finally {
      btn.disabled = false;
      btn.textContent = "Войти в аккаунт";
    }
  }

  function handleLogout() {
    localStorage.removeItem("ecampusCookie");
    localStorage.removeItem("ncfu_my_group");
    localStorage.removeItem("ncfu_last_entity");
    API.clearAllCaches(true);
    state.myGroup = { ...CFG.DEFAULT_GROUP };
    state.schedEntity = { ...CFG.DEFAULT_GROUP };
    state.todayLessons = [];
    state.homeDisplayDateIso = "";
    state.homeDisplayLessons = [];
    state.studies.studentGroup = "";
    state.studies.courses = [];
    state.studies.termsCache = {};
    state.studies.photoUrl = "";
    state.zachetka = null;
    updateAuthModeUI();
    showToast("Вы вышли из аккаунта");
    switchTab("schedule");
  }

  // ---- Работа со временем, шторкой карт и карточками пар ----
  function timeToDateOnDay(dateObj, hhmm) {
    const [h, m] = String(hhmm || "00:00").split(":").map(Number);
    return new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), h || 0, m || 0, 0, 0);
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h} ч ${m} мин`;
    if (m > 0) return `${m} мин ${String(s).padStart(2, "0")} с`;
    return `${s} с`;
  }

  function formatMinutesShort(mins) {
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
    }
    return `${mins} мин`;
  }

  function openLocationSheet(rawRoom) {
    const info = CFG.parseRoomInfo(rawRoom);
    document.getElementById("locSheetTitle").textContent = `📍 ${info.display || rawRoom}`;
    document.getElementById("locSheetAddress").textContent = info.addressLine;
    document.getElementById("locSheet2Gis").href = info.twoGisUrl;
    document.getElementById("locSheetGmaps").href = info.gmapsUrl;
    document.getElementById("locationSheetModal").classList.add("open");
  }

  function closeLocationSheet() {
    document.getElementById("locationSheetModal").classList.remove("open");
  }

  function renderScheduleSkeletons(count = 4) {
    return Array.from({ length: count }, () => `
      <div class="skel-lesson">
        <div class="skel" style="width:42%; height:11px;"></div>
        <div class="skel" style="width:76%; height:15px;"></div>
        <div class="skel" style="width:56%; height:12px;"></div>
      </div>
    `).join("");
  }

  function buildDayHeadingHtml(dateIso, options = {}) {
    const d = API.parseIsoDate(dateIso);
    const todayIso = API.toIsoDate(new Date());
    const headingText = options.customLabel || capitalize(d.toLocaleDateString("ru-RU", { weekday: "long" }));
    const dateLabel = d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
    const badgeHtml = dateIso === todayIso
      ? `<span class="today-pill">СЕГОДНЯ</span>`
      : options.badgeText
        ? `<span class="today-pill">${escapeHtml(options.badgeText)}</span>`
        : "";
    return `
      <div class="day-head">
        <div class="day-head-left">
          <span class="day-head-name">${escapeHtml(headingText)}</span>
          ${badgeHtml}
        </div>
        <div class="day-head-right">
          <span class="day-head-date">${escapeHtml(dateLabel)}</span>
          ${options.showFullWeekBtn ? `<button type="button" class="home-week-link" data-open-my-week>Вся неделя ›</button>` : ""}
        </div>
      </div>
    `;
  }

  function buildLessonCardHtml(lesson, isToday, showGroupChips = false, hideTeacher = false) {
    const now = Date.now();
    const dayObj = API.parseIsoDate(lesson.date);
    const hasTimes = Boolean(lesson.startTime && lesson.endTime);
    const startMs = hasTimes ? timeToDateOnDay(dayObj, lesson.startTime).getTime() : 0;
    const endMs = hasTimes ? timeToDateOnDay(dayObj, lesson.endTime).getTime() : 0;

    const isCurrent = isToday && hasTimes && now >= startMs && now < endMs;
    const isPast = isToday && hasTimes && now >= endMs;
    const catClass = lesson.category === "lec" ? "lec" : lesson.category === "prac" ? "prac" : "";
    const badgeClass = lesson.category === "lec" ? "badge-lec" : lesson.category === "prac" ? "badge-prac" : "badge-muted";

    const pairNum = lesson.pairNum || CFG.getPairNumber(lesson.startTime);
    const pairLabel = pairNum ? `${pairNum} пара` : "";
    const timeRange = [lesson.startTime, lesson.endTime].filter(Boolean).join(" - ") || "—";

    const roomInfo = lesson.room ? CFG.parseRoomInfo(lesson.room) : null;

    let liveHtml = "";
    if (isCurrent) {
      const pct = Math.min(100, Math.max(0, ((now - startMs) / Math.max(1, endMs - startMs)) * 100));
      liveHtml = `
        <div class="live-progress-wrap" data-live-start="${startMs}" data-live-end="${endMs}" data-live-kind="lesson">
          <div class="live-progress-head">
            <span class="live-elapsed">Прошло: ${formatDuration(now - startMs)}</span>
            <span class="live-left">Осталось: ${formatDuration(endMs - now)}</span>
          </div>
          <div class="live-track">
            <div class="live-fill" style="width:${pct.toFixed(1)}%"></div>
          </div>
        </div>
      `;
    }

    const groupLinks = [];
    if (showGroupChips) {
      const gList = Array.isArray(lesson.groupObjs) && lesson.groupObjs.length
        ? lesson.groupObjs
        : (lesson.groups || []).map((g) => ({ id: g, name: g }));
      gList.forEach((g) => {
        groupLinks.push(`<button type="button" class="meta-link group-link" data-jump-type="group" data-jump-name="${escapeHtml(g.name)}" data-jump-id="${escapeHtml(g.id || g.name)}">👥 ${escapeHtml(g.name)}</button>`);
      });
    }

    const showTeacherLink = Boolean(lesson.teacher && !hideTeacher);

    const displayNote = lesson.note
      ? String(lesson.note).replace(/Подгруппа\s+([1-9][1-9,\s\-–—/и&]*)/gi, (full, rawSg) => {
        if (typeof CFG?.SCHEDULE_API?.formatSubGroupLabel === "function") {
          return CFG.SCHEDULE_API.formatSubGroupLabel(rawSg) || full;
        }
        return full;
      })
      : "";

    return `
      <div class="lesson-card ${catClass} ${isCurrent ? "is-current" : ""} ${isPast ? "is-past" : ""}">
        <div class="lesson-top-row">
          <div class="lesson-pair-meta">
            ${pairLabel ? `<span class="lesson-pair-num">${escapeHtml(pairLabel)}</span>` : ""}
            <span class="lesson-time-range">${escapeHtml(timeRange)}</span>
            ${isCurrent ? `<span class="live-pill">Идёт сейчас</span>` : ""}
          </div>
          ${roomInfo ? `<button type="button" class="lesson-more-btn" data-open-location="${escapeHtml(lesson.room)}" aria-label="Адрес и карты">⋮</button>` : ""}
        </div>
        <div class="lesson-title">${escapeHtml(lesson.subject)}</div>
        <div class="lesson-tags-row">
          <span class="badge ${badgeClass} badge-caps">${escapeHtml(lesson.typeName)}</span>
          ${roomInfo ? `<button type="button" class="room-chip" data-jump-type="room" data-jump-name="${escapeHtml(lesson.room)}" data-jump-id="${escapeHtml(lesson.roomId || lesson.room)}">📍 ${escapeHtml(roomInfo.display)} ↗</button>` : ""}
          ${displayNote ? `<span class="badge badge-muted">${escapeHtml(displayNote)}</span>` : ""}
        </div>
        ${(showTeacherLink || groupLinks.length) ? `
          <div class="lesson-meta-row">
            ${showTeacherLink ? `<button type="button" class="meta-link" data-jump-type="teacher" data-jump-name="${escapeHtml(lesson.teacher)}" data-jump-id="${escapeHtml(lesson.teacherId || lesson.teacher)}">👤 ${escapeHtml(lesson.teacher)}</button>` : ""}
            ${groupLinks.join("")}
          </div>
        ` : ""}
        ${liveHtml}
      </div>
    `;
  }

  function buildDayTimelineHtml(lessons, dateIso, showGroupChips = false, hideTeacher = false) {
    if (!lessons || !lessons.length) {
      return `<div class="card"><div class="muted-note">В этот день пар нет</div></div>`;
    }
    const todayIso = API.toIsoDate(new Date());
    const isToday = dateIso === todayIso;
    const now = Date.now();
    const dayObj = API.parseIsoDate(dateIso);
    const parts = [];

    if (isToday && lessons[0].startTime) {
      const firstStart = timeToDateOnDay(dayObj, lessons[0].startTime).getTime();
      if (now < firstStart) {
        const dayStart = new Date(dayObj.getFullYear(), dayObj.getMonth(), dayObj.getDate(), 0, 0, 0).getTime();
        const spanStart = Math.max(dayStart, firstStart - 2 * 3600 * 1000);
        const pct = Math.min(100, Math.max(0, ((now - spanStart) / Math.max(1, firstStart - spanStart)) * 100));
        parts.push(`
          <div class="break-card" data-live-start="${spanStart}" data-live-end="${firstStart}" data-live-kind="before">
            <div class="break-row">
              <strong>⏳ До первой пары</strong>
              <span class="live-left">${formatDuration(firstStart - now)}</span>
            </div>
            <div class="live-track"><div class="live-fill" style="width:${pct.toFixed(1)}%"></div></div>
          </div>
        `);
      }
    }

    lessons.forEach((lesson, idx) => {
      parts.push(buildLessonCardHtml(lesson, isToday, showGroupChips, hideTeacher));
      const next = lessons[idx + 1];
      if (!next || !lesson.endTime || !next.startTime) return;

      const endMs = timeToDateOnDay(dayObj, lesson.endTime).getTime();
      const nextStartMs = timeToDateOnDay(dayObj, next.startTime).getTime();
      const diffMins = Math.round((nextStartMs - endMs) / 60000);
      if (diffMins <= 0) return;

      const label = diffMins > 35 ? "Окно" : "Перерыв";
      const inBreak = isToday && now >= endMs && now < nextStartMs;
      if (inBreak) {
        const pct = Math.min(100, Math.max(0, ((now - endMs) / Math.max(1, nextStartMs - endMs)) * 100));
        parts.push(`
          <div class="break-card" data-live-start="${endMs}" data-live-end="${nextStartMs}" data-live-kind="break">
            <div class="break-row">
              <strong>${label} • идёт сейчас</strong>
              <span class="live-left">До пары: ${formatDuration(nextStartMs - now)}</span>
            </div>
            <div class="live-track"><div class="live-fill" style="width:${pct.toFixed(1)}%"></div></div>
          </div>
        `);
      } else {
        parts.push(`<div class="break-divider">${label} ${formatMinutesShort(diffMins)}</div>`);
      }
    });

    if (isToday && lessons[lessons.length - 1].endTime) {
      const lastEnd = timeToDateOnDay(dayObj, lessons[lessons.length - 1].endTime).getTime();
      if (now >= lastEnd) {
        parts.push(`<div class="notice-box" style="text-align:center;">🎉 На сегодня пары закончились</div>`);
      }
    }

    return parts.join("");
  }

  function getFilteredDayLessons(iso) {
    const raw = state.schedLessonsMap[iso] || [];
    if (state.schedEntity.type === "group") {
      return API.filterLessonsBySubGroup(raw, state.schedSubGroup, state.schedEntity);
    }
    return raw;
  }

  function getFilteredHomeTodayLessons() {
    const base = state.homeDisplayLessons.length ? state.homeDisplayLessons : (state.todayLessons || []);
    return API.filterLessonsBySubGroup(base, state.mySubGroup, state.myGroup);
  }

  function computeLivePhaseKey() {
    const todayIso = API.toIsoDate(new Date());
    if (state.activeTab === "home" && state.homeDisplayDateIso && state.homeDisplayDateIso !== todayIso) {
      return `future_${state.homeDisplayDateIso}`;
    }
    const lessons = state.activeTab === "schedule"
      ? getFilteredDayLessons(todayIso)
      : getFilteredHomeTodayLessons();
    if (!lessons.length) return "none";

    const now = Date.now();
    const dayObj = API.parseIsoDate(todayIso);
    for (let i = 0; i < lessons.length; i++) {
      if (!lessons[i].startTime || !lessons[i].endTime) continue;
      const s = timeToDateOnDay(dayObj, lessons[i].startTime).getTime();
      const e = timeToDateOnDay(dayObj, lessons[i].endTime).getTime();
      if (now < s) return i === 0 ? "before_0" : `break_${i}`;
      if (now >= s && now < e) return `lesson_${i}`;
    }
    return "after";
  }

  function startLiveTicker() {
    if (state.liveTimerId) clearInterval(state.liveTimerId);
    state.liveTimerId = setInterval(() => {
      if (state.activeTab !== "home" && state.activeTab !== "schedule") return;
      const key = computeLivePhaseKey();
      if (key !== state.lastLivePhaseKey) {
        state.lastLivePhaseKey = key;
        if (state.activeTab === "home") renderHomeTodayLessons();
        if (state.activeTab === "schedule") {
          const todayIso = API.toIsoDate(new Date());
          if (Object.prototype.hasOwnProperty.call(state.schedLessonsMap, todayIso)) {
            renderScheduleWeekLessons();
          }
        }
        return;
      }

      const liveEls = document.querySelectorAll("[data-live-start][data-live-end]");
      if (!liveEls.length) return;
      const now = Date.now();
      liveEls.forEach((el) => {
        const start = Number(el.dataset.liveStart);
        const end = Number(el.dataset.liveEnd);
        const kind = el.dataset.liveKind;
        const pct = Math.min(100, Math.max(0, ((now - start) / Math.max(1, end - start)) * 100));
        const fill = el.querySelector(".live-fill");
        const elapsedEl = el.querySelector(".live-elapsed");
        const leftEl = el.querySelector(".live-left");
        if (fill) fill.style.width = `${pct.toFixed(1)}%`;
        if (elapsedEl) elapsedEl.textContent = `Прошло: ${formatDuration(now - start)}`;
        if (leftEl) {
          leftEl.textContent = kind === "lesson"
            ? `Осталось: ${formatDuration(end - now)}`
            : kind === "break"
              ? `До пары: ${formatDuration(end - now)}`
              : formatDuration(end - now);
        }
      });
    }, 1000);
  }

  // ---- Главная (компактный вид на весь день) ----
  function renderHomeStats() {
    const stats = computeTermStats(state.studies.courses);
    document.getElementById("homeAttValue").textContent = `${stats.attPercent}%`;
    document.getElementById("homeAttSub").textContent = `${stats.attended} из ${stats.totalPast} • ${getMyGroupLabel()}`;
    document.getElementById("homeMissValue").textContent = `${stats.unexcused + stats.excused}`;
    document.getElementById("homeMissSub").textContent = `Неуваж: ${stats.unexcused} • Уваж: ${stats.excused}`;
  }

  function getAccusativeDayHeading(dateIso) {
    const d = API.parseIsoDate(dateIso);
    const dow = d.getDay();
    const map = {
      1: "Расписание на понедельник",
      2: "Расписание на вторник",
      3: "Расписание на среду",
      4: "Расписание на четверг",
      5: "Расписание на пятницу",
      6: "Расписание на субботу",
      0: "Расписание на воскресенье"
    };
    return map[dow] || capitalize(d.toLocaleDateString("ru-RU", { weekday: "long" }));
  }

  function areAllDayLessonsFinished(lessons, dateObj) {
    if (!Array.isArray(lessons) || !lessons.length) return true;
    const now = Date.now();
    let maxEnd = 0;
    for (const l of lessons) {
      if (!l.endTime) return false;
      const endMs = timeToDateOnDay(dateObj, l.endTime).getTime();
      if (endMs > maxEnd) maxEnd = endMs;
    }
    return maxEnd > 0 && now >= maxEnd;
  }

  async function loadTodayHomeSchedule(force = false) {
    const today = new Date();
    const todayIso = API.toIsoDate(today);
    const initialDate = today.getDay() === 0 ? API.addDays(today, 1) : today;
    const initialIso = API.toIsoDate(initialDate);

    if (!hasMyGroup()) {
      state.todayLessons = [];
      state.homeDisplayDateIso = initialIso;
      state.homeDisplayLessons = [];
      document.getElementById("homeTodayList").innerHTML =
        buildDayHeadingHtml(initialIso, { showFullWeekBtn: true }) +
        `<div class="card"><div class="muted-note">Определяем вашу группу из eCampus... Если она не подтянулась автоматически, откройте «Расписание» и найдите её вручную.</div></div>`;
      return;
    }

    const cachedInitial = API.getCachedWeekSchedule(state.myGroup, initialDate);
    if (cachedInitial && !force) {
      state.todayLessons = cachedInitial.lessons.filter((l) => l.date === todayIso);
      const cachedRaw = cachedInitial.lessons.filter((l) => l.date === initialIso);
      state.homeDisplayDateIso = initialIso;
      state.homeDisplayLessons = cachedRaw;
      state.lastOfflineDataTs = cachedInitial.updatedAt || state.lastOfflineDataTs;
      renderHomeTodayLessons();
      if (!navigator.onLine) {
        showOfflineBanner(cachedInitial.updatedAt);
        return;
      }
    } else if (!state.homeDisplayLessons.length || force) {
      const opts = initialIso !== todayIso
        ? { showFullWeekBtn: true, customLabel: getAccusativeDayHeading(initialIso) }
        : { showFullWeekBtn: true };
      document.getElementById("homeTodayList").innerHTML =
        buildDayHeadingHtml(initialIso, opts) + renderScheduleSkeletons(3);
    }

    try {
      const weekCache = new Map();
      let isDemo = state.scheduleIsDemo;
      let isStale = false;
      let latestUpdatedAt = 0;

      const getWeekLessons = async (dateObj) => {
        const mon = API.getMonday(dateObj);
        const monIso = API.toIsoDate(mon);
        if (weekCache.has(monIso)) return weekCache.get(monIso);
        const res = await API.fetchWeekSchedule(state.myGroup, mon, force);
        isDemo = res.isDemo;
        isStale = isStale || res.isStale;
        if (res.updatedAt) latestUpdatedAt = Math.max(latestUpdatedAt, res.updatedAt);
        weekCache.set(monIso, res.lessons);
        return res.lessons;
      };

      const initialWeek = await getWeekLessons(initialDate);
      state.todayLessons = initialWeek.filter((l) => l.date === todayIso);

      let chosenIso = initialIso;
      let chosenRaw = initialWeek.filter((l) => l.date === initialIso);
      const chosenFiltered = API.filterLessonsBySubGroup(chosenRaw, state.mySubGroup, state.myGroup);

      const needNextDay = chosenIso === todayIso
        ? (!chosenFiltered.length || areAllDayLessonsFinished(chosenFiltered, today))
        : !chosenFiltered.length;

      if (needNextDay) {
        for (let offset = 1; offset <= 7; offset++) {
          const candDate = API.addDays(initialDate, offset);
          if (candDate.getDay() === 0) continue;
          const candIso = API.toIsoDate(candDate);
          const candWeek = await getWeekLessons(candDate);
          const candRaw = candWeek.filter((l) => l.date === candIso);
          const candFiltered = API.filterLessonsBySubGroup(candRaw, state.mySubGroup, state.myGroup);
          if (candFiltered.length) {
            chosenIso = candIso;
            chosenRaw = candRaw;
            break;
          }
        }
      }

      state.scheduleIsDemo = isDemo;
      state.homeDisplayDateIso = chosenIso;
      state.homeDisplayLessons = chosenRaw;
      if (isSameGroup(state.schedEntity, state.myGroup)) {
        state.schedLessonsMap[todayIso] = state.todayLessons;
        if (chosenIso !== todayIso) state.schedLessonsMap[chosenIso] = chosenRaw;
      }
      state.lastLivePhaseKey = computeLivePhaseKey();
      renderHomeTodayLessons();
      if (isStale) {
        showOfflineBanner(latestUpdatedAt);
      } else {
        hideOfflineBanner();
        setStatus(isDemo ? "Демо-режим" : "Актуально", isDemo ? "warn" : "ok");
      }
    } catch (err) {
      if (state.homeDisplayLessons.length || isNetworkError(err)) {
        showOfflineBanner(cachedInitial?.updatedAt || state.lastOfflineDataTs);
      }
      if (!state.homeDisplayLessons.length) {
        document.getElementById("homeTodayList").innerHTML =
          buildDayHeadingHtml(initialIso, { showFullWeekBtn: true }) +
          `<div class="card"><div class="muted-note" style="color:var(--danger);">${escapeHtml(err.message)}</div></div>`;
      }
    }
  }

  function renderHomeTodayLessons() {
    const todayIso = API.toIsoDate(new Date());
    const displayIso = state.homeDisplayDateIso || todayIso;
    const filtered = getFilteredHomeTodayLessons();
    const headingOpts = displayIso !== todayIso
      ? { showFullWeekBtn: true, customLabel: getAccusativeDayHeading(displayIso) }
      : { showFullWeekBtn: true };
    document.getElementById("homeTodayList").innerHTML =
      buildDayHeadingHtml(displayIso, headingOpts) + buildDayTimelineHtml(filtered, displayIso, false, false);
  }

  // ---- Расписание ----
  function isEntityFavorite(entity) {
    const key = entityKeyOf(entity);
    return state.schedFavorites.some((item) => entityKeyOf(item) === key);
  }

  function toggleCurrentFavorite() {
    if (!["group", "teacher"].includes(state.schedEntity.type)) return;
    const key = currentEntityKey();
    const exists = state.schedFavorites.some((item) => entityKeyOf(item) === key);

    if (exists) {
      state.schedFavorites = state.schedFavorites.filter((item) => entityKeyOf(item) !== key);
      showToast("Удалено из избранного");
    } else {
      state.schedFavorites = [
        {
          type: state.schedEntity.type,
          id: state.schedEntity.id || state.schedEntity.name,
          name: state.schedEntity.name
        },
        ...state.schedFavorites
      ].slice(0, 16);
      showToast("Добавлено в избранное");
    }

    saveJson("ncfu_favorites", state.schedFavorites);
    renderEntityBar();
    renderFavoritesBar();
  }

  function renderFavoritesBar() {
    const bar = document.getElementById("schedFavBar");
    const titleEl = document.getElementById("topTitle");
    if (!bar || !titleEl) return;

    const list = (state.schedFavorites || []).filter((item) => item && item.name && ["group", "teacher"].includes(item.type));
    const showInTopbar = state.activeTab === "schedule" && list.length > 0;

    if (!showInTopbar) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      titleEl.classList.remove("hidden");
      return;
    }

    const activeKey = currentEntityKey();
    titleEl.classList.add("hidden");
    bar.classList.remove("hidden");
    bar.innerHTML = list.map((item) => {
      const isActive = entityKeyOf(item) === activeKey;
      const label = formatEntityDisplayName(item, true);
      return `
        <button type="button" class="fav-chip ${isActive ? "active" : ""}" data-jump-type="${escapeHtml(item.type)}" data-jump-name="${escapeHtml(item.name)}" data-jump-id="${escapeHtml(item.id || item.name)}">
          <span class="fav-chip-star">★</span>
          <span>${escapeHtml(label)}</span>
        </button>
      `;
    }).join("");
  }

  function renderSubGroupControls() {
    const sgWrap = document.getElementById("schedSubGroupWrap");
    if (!sgWrap) return;
    const isGroup = state.schedEntity.type === "group";
    sgWrap.classList.toggle("hidden", !isGroup);
    sgWrap.querySelectorAll("[data-subgroup]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.subgroup === String(state.schedSubGroup));
    });
  }

  function setSubGroup(val) {
    const next = normalizeSubGroupChoice(val);
    state.schedSubGroup = next;
    saveJson("ncfu_sched_subgroup", next);
    renderSubGroupControls();
    state.lastLivePhaseKey = computeLivePhaseKey();
    renderScheduleWeekLessons();
    if (state.schedCalOpen) renderCalendarGrid();
  }

  async function ensureScheduleLoaded(force = false) {
    document.getElementById("demoBanner").classList.toggle("hidden", API.isScheduleConfigured());
    renderEntityBar();
    renderFavoritesBar();
    renderSubGroupControls();
    await loadScheduleForSelectedWeek(force);
    if (state.schedCalOpen) {
      loadDotsForCalendarMonth(state.schedCalMonth, force);
    }
  }

  function renderEntityBar() {
    const displayName = formatEntityDisplayName(state.schedEntity, true);
    document.getElementById("schedEntityName").textContent = displayName;

    const favBtn = document.getElementById("schedFavBtn");
    const canFav = state.schedEntity.type === "group" || state.schedEntity.type === "teacher";
    favBtn.classList.toggle("hidden", !canFav);
    if (canFav) {
      const fav = isEntityFavorite(state.schedEntity);
      favBtn.textContent = fav ? "★" : "☆";
      favBtn.classList.toggle("is-fav", fav);
      favBtn.title = fav ? "Убрать из избранного" : "Добавить в избранное";
    }
  }

  function jumpToSchedule(type, name, id) {
    if (!name) return;
    const nextEntity = { type, name, id: id || name };
    state.schedEntity = nextEntity;
    saveJson("ncfu_last_entity", state.schedEntity);
    state.schedLessonsMap = {};
    state.schedDaysDots = {};
    addRecentEntity(state.schedEntity);
    document.getElementById("schedSearchInput").value = "";
    document.getElementById("schedSearchClear").classList.remove("show");
    document.getElementById("schedSearchDropdown").classList.remove("open");

    if (state.activeTab !== "schedule") switchTab("schedule");
    else ensureScheduleLoaded(false);
  }

  function addRecentEntity(entity) {
    const key = entityKeyOf(entity);
    state.schedRecent = [entity, ...state.schedRecent.filter((e) => entityKeyOf(e) !== key)].slice(0, 6);
    saveJson("ncfu_recent_entities", state.schedRecent);
  }

  function scrollToDaySection(iso) {
    const target = document.querySelector(`#schedWeekLessons .day-section[data-day-iso="${iso}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    }
    return false;
  }

  function openCalendarModal() {
    state.schedCalOpen = true;
    const modal = document.getElementById("schedCalendarModal");
    modal.classList.add("open");
    modal.setAttribute("aria-hidden", "false");
    document.getElementById("schedCalToggle").classList.add("active");
    renderCalendarGrid();
    loadDotsForCalendarMonth(state.schedCalMonth, false);
  }

  function closeCalendarModal() {
    if (!state.schedCalOpen) return;
    state.schedCalOpen = false;
    const modal = document.getElementById("schedCalendarModal");
    if (modal) {
      modal.classList.remove("open");
      modal.setAttribute("aria-hidden", "true");
    }
    const toggleBtn = document.getElementById("schedCalToggle");
    if (toggleBtn) toggleBtn.classList.remove("active");
  }

  async function loadScheduleForSelectedWeek(force = false, scrollToIso = "") {
    const seq = ++state.schedReqSeq;
    const entitySnap = currentEntityKey();
    const monday = API.getMonday(state.schedSelectedDate);
    const sunday = API.addDays(monday, 6);
    document.getElementById("schedWeekLabel").textContent =
      `${monday.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })} – ${sunday.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}`;

    const mondayIso = API.toIsoDate(monday);
    const hasWeekInMem = Object.prototype.hasOwnProperty.call(state.schedLessonsMap, mondayIso);
    const cachedWeek = API.getCachedWeekSchedule(state.schedEntity, monday);

    if (cachedWeek && !hasWeekInMem) {
      for (let i = 0; i < 7; i++) {
        const d = API.addDays(monday, i);
        const iso = API.toIsoDate(d);
        const dayItems = cachedWeek.lessons.filter((l) => l.date === iso);
        state.schedLessonsMap[iso] = dayItems;
        state.schedDaysDots[iso] = d.getDay() === 0 ? 0 : dayItems.length;
      }
      state.lastOfflineDataTs = cachedWeek.updatedAt || state.lastOfflineDataTs;
      renderScheduleWeekLessons();
      if (state.schedCalOpen) renderCalendarGrid();
    } else if (!hasWeekInMem && !cachedWeek) {
      document.getElementById("schedWeekLessons").innerHTML = renderScheduleSkeletons(4);
    }

    if (!navigator.onLine) {
      showOfflineBanner(cachedWeek?.updatedAt || state.lastOfflineDataTs);
      return;
    }

    setStatus("Обновление...", "busy");
    try {
      const { lessons, isDemo, isStale, updatedAt } = await API.fetchWeekSchedule(state.schedEntity, monday, force || Boolean(cachedWeek));
      if (seq !== state.schedReqSeq || entitySnap !== currentEntityKey()) return;

      state.scheduleIsDemo = isDemo;
      for (let i = 0; i < 7; i++) {
        const d = API.addDays(monday, i);
        const iso = API.toIsoDate(d);
        const dayItems = lessons.filter((l) => l.date === iso);
        state.schedLessonsMap[iso] = dayItems;
        state.schedDaysDots[iso] = d.getDay() === 0 ? 0 : dayItems.length;
      }
      state.lastLivePhaseKey = computeLivePhaseKey();
      renderScheduleWeekLessons();
      if (state.schedCalOpen) renderCalendarGrid();

      if (scrollToIso) {
        requestAnimationFrame(() => {
          if (!scrollToDaySection(scrollToIso)) {
            showToast("В выбранный день пар нет");
          }
        });
      }

      if (isStale) {
        showOfflineBanner(updatedAt || cachedWeek?.updatedAt || state.lastOfflineDataTs);
      } else {
        hideOfflineBanner();
        if (isDemo) setStatus("Демо-режим", "warn");
        else setStatus("Актуально", "ok");
      }
    } catch (err) {
      if (seq !== state.schedReqSeq || entitySnap !== currentEntityKey()) return;
      if (hasWeekInMem || cachedWeek || isNetworkError(err)) {
        showOfflineBanner(cachedWeek?.updatedAt || state.lastOfflineDataTs);
      } else {
        setStatus("Ошибка", "err");
      }
      if (!hasWeekInMem && !cachedWeek) {
        document.getElementById("schedWeekLessons").innerHTML =
          `<div class="card"><div class="muted-note" style="color:var(--danger);">${escapeHtml(err.message)}</div></div>`;
      }
    }
  }

  async function loadDotsForCalendarMonth(monthDate, force = false) {
    const entitySnap = currentEntityKey();
    const firstOfMonth = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
    const lastOfMonth = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0);
    const gridStart = API.getMonday(firstOfMonth);
    const gridEnd = API.addDays(API.getMonday(lastOfMonth), 6);

    const mondays = [];
    for (let d = new Date(gridStart); d <= gridEnd; d = API.addDays(d, 7)) {
      mondays.push(new Date(d));
    }

    await Promise.allSettled(mondays.map(async (mon) => {
      try {
        const { lessons } = await API.fetchWeekSchedule(state.schedEntity, mon, force);
        if (entitySnap !== currentEntityKey()) return;
        for (let i = 0; i < 7; i++) {
          const day = API.addDays(mon, i);
          const iso = API.toIsoDate(day);
          const dayItems = lessons.filter((l) => l.date === iso);
          state.schedLessonsMap[iso] = dayItems;
          state.schedDaysDots[iso] = day.getDay() === 0 ? 0 : dayItems.length;
        }
      } catch {
        // Игнорируем единичные ошибки недель
      }
    }));

    if (entitySnap !== currentEntityKey()) return;
    renderCalendarGrid();
  }

  function renderScheduleWeekLessons() {
    const wrap = document.getElementById("schedWeekLessons");
    const monday = API.getMonday(state.schedSelectedDate);
    const today = new Date();
    const todayIso = API.toIsoDate(today);
    const isCurrentWeek = API.toIsoDate(monday) === API.toIsoDate(API.getMonday(today));
    const showGroupChips = state.schedEntity.type !== "group";
    const hideTeacher = state.schedEntity.type === "teacher";

    let pastDaysWithLessons = 0;
    const sections = [];

    for (let i = 0; i < 7; i++) {
      const d = API.addDays(monday, i);
      const iso = API.toIsoDate(d);
      const dayItems = getFilteredDayLessons(iso);
      if (!dayItems.length) continue;

      if (isCurrentWeek && iso < todayIso) {
        pastDaysWithLessons++;
        if (!state.schedShowPastDays) continue;
      }

      sections.push(`
        <div class="day-section" data-day-iso="${iso}">
          ${buildDayHeadingHtml(iso)}
          ${buildDayTimelineHtml(dayItems, iso, showGroupChips, hideTeacher)}
        </div>
      `);
    }

    const pastBtn = document.getElementById("schedPastToggleBtn");
    const showPastToggle = isCurrentWeek && pastDaysWithLessons > 0;
    if (pastBtn) {
      pastBtn.classList.toggle("hidden", !showPastToggle);
      pastBtn.classList.toggle("active", state.schedShowPastDays);
      pastBtn.textContent = state.schedShowPastDays ? "Скрыть" : "Прошедшие";
    }

    if (sections.length) {
      wrap.innerHTML = sections.join("");
    } else if (isCurrentWeek && !state.schedShowPastDays && pastDaysWithLessons > 0) {
      wrap.innerHTML = `<div class="card"><div class="muted-note">На оставшиеся дни недели пар нет</div></div>`;
    } else {
      wrap.innerHTML = `<div class="card"><div class="muted-note">На этой неделе пар нет</div></div>`;
    }
  }

  function renderCalendarGrid() {
    const mDate = state.schedCalMonth;
    document.getElementById("calMonthLabel").textContent =
      mDate.toLocaleDateString("ru-RU", { month: "long", year: "numeric" });

    const first = new Date(mDate.getFullYear(), mDate.getMonth(), 1);
    const last = new Date(mDate.getFullYear(), mDate.getMonth() + 1, 0);
    const gridStart = API.getMonday(first);
    const gridEnd = API.addDays(API.getMonday(last), 6);

    const selMon = API.toIsoDate(API.getMonday(state.schedSelectedDate));
    const selSun = API.toIsoDate(API.addDays(API.getMonday(state.schedSelectedDate), 6));
    const selIso = API.toIsoDate(state.schedSelectedDate);
    const todayIso = API.toIsoDate(new Date());

    const cells = [];
    for (let d = new Date(gridStart); d <= gridEnd; d = API.addDays(d, 1)) {
      const iso = API.toIsoDate(d);
      const dow = d.getDay();
      const col = (dow + 6) % 7;
      const isSunday = dow === 0;
      const inWeek = iso >= selMon && iso <= selSun;
      const hasLessons = !isSunday && (state.schedDaysDots[iso] > 0);
      const classes = [
        "cal-cell",
        d.getMonth() !== mDate.getMonth() ? "other-month" : "",
        isSunday ? "is-sunday" : "",
        inWeek ? "in-selected-week" : "",
        inWeek && col === 0 ? "week-start" : "",
        inWeek && col === 6 ? "week-end" : "",
        iso === selIso ? "is-selected" : "",
        iso === todayIso ? "is-today" : "",
        hasLessons ? "has-lessons" : ""
      ].filter(Boolean).join(" ");

      cells.push(`
        <button type="button" class="${classes}" data-select-date="${iso}">
          <span class="cal-num">${d.getDate()}</span>
          <span class="cal-dot"></span>
        </button>
      `);
    }
    document.getElementById("calGrid").innerHTML = cells.join("");
  }

  function selectScheduleDate(iso) {
    const newDate = API.parseIsoDate(iso);
    const today = new Date();
    const todayIso = API.toIsoDate(today);
    const oldMon = API.toIsoDate(API.getMonday(state.schedSelectedDate));
    const newMon = API.toIsoDate(API.getMonday(newDate));
    const curMon = API.toIsoDate(API.getMonday(today));

    if (newMon === curMon && iso < todayIso) {
      state.schedShowPastDays = true;
    }

    state.schedSelectedDate = newDate;
    state.schedCalMonth = new Date(newDate.getFullYear(), newDate.getMonth(), 1);
    closeCalendarModal();

    if (oldMon !== newMon || !Object.prototype.hasOwnProperty.call(state.schedLessonsMap, newMon)) {
      loadScheduleForSelectedWeek(false, iso);
    } else {
      state.lastLivePhaseKey = computeLivePhaseKey();
      renderScheduleWeekLessons();
      if (!scrollToDaySection(iso)) {
        showToast("В выбранный день пар нет");
      }
    }
  }

  let searchTimer = null;
  function handleSearchInput(val) {
    document.getElementById("schedSearchClear").classList.toggle("show", Boolean(val));
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runDynamicSearch(val), 220);
  }

  async function runDynamicSearch(query) {
    const dd = document.getElementById("schedSearchDropdown");
    try {
      const items = query.trim()
        ? await API.searchScheduleEntities(query, "all")
        : state.schedRecent;

      state.schedSearchResults = items;
      if (!items.length) {
        const msg = query.trim() ? "Ничего не найдено" : "Начните вводить группу, преподавателя или аудиторию";
        dd.innerHTML = `<div class="muted-note" style="padding:12px;">${msg}</div>`;
      } else {
        const badges = { group: "Группа", teacher: "Препод.", room: "Аудитория" };
        dd.innerHTML = items.map((item) => {
          const displayName = formatEntityDisplayName(item, true);
          return `
            <div class="search-item" data-jump-type="${escapeHtml(item.type)}" data-jump-name="${escapeHtml(item.name)}" data-jump-id="${escapeHtml(item.id)}">
              <div class="search-item-main">
                <div class="search-item-name">${escapeHtml(displayName)}</div>
                ${item.sub ? `<div class="search-item-sub">${escapeHtml(item.sub)}</div>` : ""}
              </div>
              <span class="badge badge-muted">${badges[item.type] || ""}</span>
            </div>
          `;
        }).join("");
      }
      dd.classList.add("open");
    } catch (err) {
      dd.innerHTML = `<div class="muted-note" style="color:var(--danger); padding:12px;">${escapeHtml(err.message)}</div>`;
      dd.classList.add("open");
    }
  }

  // ---- Предметы и журнал ----
  function renderSubjectSkeletons(count = 4) {
    document.getElementById("subjNotice").innerHTML = "";
    document.getElementById("subjList").innerHTML = Array.from({ length: count }, () => `
      <div class="skel-card">
        <div class="skel" style="width:62%; height:16px;"></div>
        <div class="skel" style="width:45%; height:20px;"></div>
        <div class="skel" style="width:100%; height:5px;"></div>
      </div>
    `).join("");
  }

  function detectAttestationForm(course, termObj) {
    const directCandidates = [
      course.Attestation, course.AttestationForm, course.ControlForm,
      course.ControlType, course.ExamType, course.Assessment, course.AttestationName
    ];
    for (const c of directCandidates) {
      if (typeof c === "string" && c.trim()) return c.trim();
    }

    const ltList = course.rawLessonTypes || course.LessonTypes || [];
    for (const lt of ltList) {
      const n = String(lt?.Name || "").trim();
      if (/экзамен|дифф|диф\.?\s*зач|зач[её]т|курсов|проект|аттестац/i.test(n)) return n;
    }

    const zachRow = findZachetkaRowForCourse(course.name || course.Name, termObj);
    if (zachRow) return zachRow._kind;

    if (course.parentName && /экзамен|зач[её]т|диф|курсов/i.test(course.parentName)) {
      return course.parentName;
    }
    return "";
  }

  function enrichCoursesAttestationFromZachetka() {
    if (!state.studies.courses.length || !state.zachetka?.educationDetails?.length) return;
    const termObj = state.studies.terms.find((t) => String(t.id) === String(state.studies.selectedTermId));
    let changed = false;
    state.studies.courses.forEach((c) => {
      if (!c.attestation) {
        const next = detectAttestationForm(c, termObj);
        if (next) {
          c.attestation = next;
          changed = true;
        }
      }
    });
    if (changed) renderSubjectsList();
  }

  function findZachetkaRowForCourse(discName, termObj) {
    const details = state.zachetka?.educationDetails;
    if (!discName || !termObj || !Array.isArray(details) || !details.length) return null;
    const match = String(termObj.name || "").match(/(\d+)\s*семестр.*?(\d+)\s*курс/i);
    if (!match) return null;
    const edu = details[0];
    const year = (edu.StudyYears || []).find((y) => String(y.Name || "").startsWith(match[2]));
    const term = year && (year.Terms || []).find((t) => String(t.Name || "").startsWith(match[1]));
    if (!term) return null;

    const normTarget = API.normalizeSearchText(discName);
    const all = [
      ...(term.Exams || []).map((r) => ({ ...r, _kind: "Экзамен" })),
      ...(term.Zachets || []).map((r) => ({ ...r, _kind: (r.Kod_v_name || "Зачёт").trim() })),
      ...(term.Other || []).map((r) => ({ ...r, _kind: (r.Kod_v_name || "Работа").trim() }))
    ];
    return all.find((r) => API.normalizeSearchText(extractZachetkaDiscName(r)) === normTarget) || null;
  }

  function extractZachetkaDiscName(row) {
    if (!row || typeof row !== "object") return "";
    const keys = [row.Discipline, row.DisciplineName, row.SubjectName, row.CourseName, row.Name, row.Title, row.DisName];
    for (const val of keys) {
      if (typeof val === "string" && val.trim()) return val.trim();
    }
    return "";
  }

  function getZachetkaFallbackForTerm(termObj) {
    const details = state.zachetka?.educationDetails;
    if (!termObj || !Array.isArray(details) || !details.length) return [];
    const match = String(termObj.name || "").match(/(\d+)\s*семестр.*?(\d+)\s*курс/i);
    if (!match) return [];
    const edu = details[0];
    const year = (edu.StudyYears || []).find((y) => String(y.Name || "").startsWith(match[2]));
    const term = year && (year.Terms || []).find((t) => String(t.Name || "").startsWith(match[1]));
    if (!term) return [];

    const rows = [
      ...(term.Exams || []).map((r) => ({ ...r, _kind: "Экзамен" })),
      ...(term.Zachets || []).map((r) => ({ ...r, _kind: (r.Kod_v_name || "Зачёт").trim() })),
      ...(term.Other || []).map((r) => ({ ...r, _kind: (r.Kod_v_name || "Работа").trim() }))
    ];

    const seen = new Set();
    return rows.reduce((acc, r) => {
      const name = extractZachetkaDiscName(r);
      const key = API.normalizeSearchText(name);
      if (!name || seen.has(key)) return acc;
      seen.add(key);
      acc.push({
        id: `zach_${termObj.id}_${acc.length}`,
        name,
        parentName: r._kind,
        attestation: r._kind,
        isFallback: true,
        currentRating: 0,
        maxRating: 0,
        lessons: [],
        expanded: false,
        mark: (r.Mark || "").trim()
      });
      return acc;
    }, []);
  }

  async function loadStudiesPortal(force = false) {
    const cookie = localStorage.getItem("ecampusCookie");
    if (!cookie || !API.isWorkerConfigured()) return;

    const entry = API.getCacheEntry("studies_snapshot", CFG.CACHE_TTL_TERM_MS, true);
    if (entry && entry.data && Array.isArray(entry.data.courses)) {
      state.studies = { ...state.studies, ...entry.data, termsCache: entry.data.termsCache || {} };
      if (!hasMyGroup() && state.studies.studentGroup) {
        syncMyGroupFromAccount(state.studies.studentGroup);
      }
      renderSubjectsUI();
      renderHomeStats();
      renderProfile();
      if (!force && !entry.expired) {
        setStatus("Актуально (кэш)", "ok");
        return;
      }
    } else {
      renderSubjectSkeletons(4);
    }

    if (!navigator.onLine) {
      showOfflineBanner(entry?.updatedAt || state.lastOfflineDataTs);
      return;
    }

    setStatus("Обновление...", "busy");
    try {
      const { status, data } = await API.fetchStudies(cookie);
      if (status === 401) {
        handleLogout();
        showToast("Сессия истекла — войдите заново");
        return;
      }
      if (!data.ok || !data.viewModel) throw new Error(data.error || "Ошибка портала");
      hideOfflineBanner();

      if (data.studentGroup) {
        state.studies.studentGroup = data.studentGroup;
        syncMyGroupFromAccount(data.studentGroup);
      }

      const spec = data.viewModel.specialities?.[0];
      if (!spec) throw new Error("Не найдена специальность");

      const terms = [];
      let currentTermId = null;
      let initialCourses = [];

      (spec.AcademicYears || []).forEach((year) => {
        (year.Terms || []).forEach((term) => {
          terms.push({
            id: term.Id,
            name: `${term.Name} семестр (${year.Name} курс)`,
            isCurrent: Boolean(term.IsCurrent),
            courses: term.Courses || []
          });
          if (term.IsCurrent && !currentTermId) {
            currentTermId = term.Id;
            initialCourses = term.Courses || [];
          }
        });
      });

      if (!currentTermId && terms.length) {
        const picked = terms.find((t) => t.courses.length) || terms[0];
        currentTermId = picked.id;
        initialCourses = picked.courses;
      }

      state.studies.studentName = data.studentName || "Студент СКФУ";
      state.studies.specialityName = spec.Name || "";
      state.studies.photoUrl = data.avatar || data.photoUrl || data.photo || state.studies.photoUrl || "";
      state.studies.studentId = spec.Id;
      state.studies.terms = terms;
      state.studies.selectedTermId = currentTermId;

      renderProfile();
      renderTermsScroller();

      if (initialCourses.length) await loadCoursesDetails(initialCourses, currentTermId);
      else if (currentTermId) await selectTerm(currentTermId, true);
    } catch (err) {
      if (entry || isNetworkError(err)) {
        showOfflineBanner(entry?.updatedAt || state.lastOfflineDataTs);
      } else {
        setStatus("Ошибка", "err");
      }
      if (!entry) {
        document.getElementById("subjList").innerHTML = `<div class="card"><div class="muted-note" style="color:var(--danger);">${escapeHtml(err.message)}</div></div>`;
      }
    }
  }

  async function selectTerm(termId, force = false) {
    const cookie = localStorage.getItem("ecampusCookie");
    if (!cookie) return;

    state.studies.selectedTermId = termId;
    state.studies.allExpanded = false;
    document.getElementById("subjExpandAllBtn").textContent = "Развернуть все";
    renderTermsScroller();

    const termObj = state.studies.terms.find((t) => String(t.id) === String(termId));
    const cacheKey = `term_${state.studies.studentId}_${termId}`;
    const noticeEl = document.getElementById("subjNotice");

    if (!force) {
      const mem = state.studies.termsCache?.[termId];
      const disk = API.getCache(cacheKey, CFG.CACHE_TTL_TERM_MS, !navigator.onLine);
      const valid = Array.isArray(disk) && disk.length ? disk : mem;
      if (Array.isArray(valid) && valid.length) {
        state.studies.courses = valid;
        noticeEl.innerHTML = "";
        renderSubjectsUI();
        renderHomeStats();
        return;
      }
    }

    setStatus("Загрузка семестра...", "busy");
    renderSubjectSkeletons(4);

    try {
      const { status, data } = await API.fetchCourses(cookie, state.studies.studentId, termId);
      if (status === 401) return handleLogout();
      if (!data.ok) throw new Error(data.error || "Ошибка дисциплин");

      let courses = Array.isArray(data.courses) ? data.courses : [];
      if (!courses.length && Array.isArray(data.electives) && data.electives.length) {
        const seen = new Set();
        courses = data.electives.reduce((acc, el) => {
          const name = String(el.Name || "").trim();
          const key = API.normalizeSearchText(name);
          if (!name || seen.has(key)) return acc;
          seen.add(key);
          acc.push({ Id: el.Kod_ch ?? el.Id, Name: name, ParentName: el.NameParent || "", LessonTypes: [], isFallback: true });
          return acc;
        }, []);
      }

      if (!courses.length) {
        const fallback = getZachetkaFallbackForTerm(termObj);
        state.studies.courses = fallback;
        state.studies.termsCache[termId] = fallback;
        renderSubjectsKpi();
        renderHomeStats();
        if (fallback.length) {
          noticeEl.innerHTML = `<div class="notice-box">В журнале eCampus занятия на этот семестр ещё не распределены — показан список дисциплин из зачётной книжки.</div>`;
          renderSubjectsList();
        } else {
          noticeEl.innerHTML = "";
          document.getElementById("subjList").innerHTML = `<div class="card"><div class="muted-note">Дисциплины на этот семестр ещё не назначены в eCampus</div></div>`;
        }
        setStatus("Актуально", "ok");
        return;
      }

      noticeEl.innerHTML = "";
      await loadCoursesDetails(courses, termId);
    } catch (err) {
      setStatus("Ошибка", "err");
      document.getElementById("subjList").innerHTML = `<div class="card"><div class="muted-note" style="color:var(--danger);">${escapeHtml(err.message)}</div></div>`;
    }
  }

  async function loadCoursesDetails(courses, termId) {
    const cookie = localStorage.getItem("ecampusCookie");
    const termObj = state.studies.terms.find((t) => String(t.id) === String(termId));
    setStatus("Сбор оценок...", "busy");
    if (!state.studies.courses.length) {
      renderSubjectSkeletons(Math.min(Math.max(courses.length, 2), 6));
    }

    const enriched = await Promise.all(courses.map(async (course) => {
      const rawTypes = course.LessonTypes || [];
      const types = rawTypes.filter((lt) => lt.LessonType !== 23);
      const batches = await Promise.all(types.map(async (lt) => {
        let category = "other";
        if (lt.LessonType === 1) category = "lec";
        else if (lt.LessonType === 2 || lt.LessonType === 3) category = "prac";
        try {
          const { data } = await API.fetchLessons(cookie, state.studies.studentId, lt.Id);
          const arr = Array.isArray(data.lessons) ? data.lessons : [];
          return arr.map((item) => ({ ...item, _category: category, _typeName: lt.Name || item.Name || "Занятие" }));
        } catch {
          return [];
        }
      }));

      const lessons = batches.flat().sort((a, b) => (a.Date ? new Date(a.Date).getTime() : 0) - (b.Date ? new Date(b.Date).getTime() : 0));
      return {
        id: course.Id,
        name: String(course.Name || "Дисциплина").trim(),
        parentName: String(course.ParentName || "").trim(),
        rawLessonTypes: rawTypes,
        attestation: detectAttestationForm({ ...course, rawLessonTypes: rawTypes }, termObj),
        isFallback: Boolean(course.isFallback),
        currentRating: course.CurrentRating || 0,
        maxRating: course.MaxRating || 0,
        lessons,
        expanded: false
      };
    }));

    state.studies.courses = enriched;
    state.studies.termsCache[termId] = enriched;
    API.setCache(`term_${state.studies.studentId}_${termId}`, enriched);
    API.setCache("studies_snapshot", {
      studentName: state.studies.studentName,
      studentGroup: state.studies.studentGroup || (hasMyGroup() ? state.myGroup.name : ""),
      specialityName: state.studies.specialityName,
      photoUrl: state.studies.photoUrl,
      studentId: state.studies.studentId,
      terms: state.studies.terms,
      selectedTermId: state.studies.selectedTermId,
      courses: enriched,
      termsCache: state.studies.termsCache
    });

    renderSubjectsUI();
    renderHomeStats();
    setStatus("Актуально", "ok");
  }

  function computeTermStats(courses) {
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    let totalPast = 0, attended = 0, unexcused = 0, excused = 0, grades = 0, score = 0;

    (courses || []).forEach((c) => {
      (c.lessons || []).forEach((l) => {
        const d = l.Date ? new Date(l.Date) : null;
        const isPast = d && !Number.isNaN(d.getTime()) && d <= todayEnd;
        if (l._category === "lec" || l._category === "prac") {
          if (isPast || l.Attendance !== 1) {
            totalPast++;
            if (l.Attendance === 1 || l.Attendance === 3) attended++;
            else if (l.Attendance === 2) excused++;
            else unexcused++;
          }
        }
        if ((l.GradeText && l.GradeText.trim()) || l.Grade > 0) grades++;
        if (l.GainedScore) score += Number(l.GainedScore);
      });
    });

    return {
      totalPast,
      attended,
      unexcused,
      excused,
      grades,
      score,
      attPercent: totalPast > 0 ? Math.round((attended / totalPast) * 100) : 100
    };
  }

  function renderTermsScroller() {
    document.getElementById("subjTermsScroller").innerHTML = state.studies.terms.map((t) => `
      <button class="chip ${String(t.id) === String(state.studies.selectedTermId) ? "active" : ""}" data-select-term="${escapeHtml(t.id)}">${escapeHtml(t.name)}</button>
    `).join("");
  }

  function renderSubjectsKpi() {
    const s = computeTermStats(state.studies.courses);
    document.getElementById("subjKpiAtt").textContent = `${s.attPercent}%`;
    document.getElementById("subjKpiAttSub").textContent = `${s.attended} / ${s.totalPast}`;
    document.getElementById("subjKpiMiss").textContent = `${s.unexcused + s.excused}`;
    document.getElementById("subjKpiMissSub").textContent = `Н: ${s.unexcused} • У: ${s.excused}`;
    document.getElementById("subjKpiGrades").textContent = `${s.grades}`;
    document.getElementById("subjKpiGradesSub").textContent = `${state.studies.courses.length} предм.`;
    document.getElementById("subjKpiScore").textContent = s.score > 0 ? s.score.toFixed(1) : "—";
    document.getElementById("subjKpiScoreSub").textContent = s.score > 0 ? "Баллы" : "Нет баллов";
  }

  function buildGroupedGradesHtml(lessons) {
    let c5 = 0, c4 = 0, c3 = 0, c2 = 0;
    const other = [];
    (lessons || []).forEach((l) => {
      const raw = (l.GradeText && l.GradeText.trim()) ? l.GradeText.trim().toLowerCase() : (l.Grade > 0 ? String(l.Grade) : "");
      if (!raw) return;
      if (raw === "5" || raw.includes("отл")) c5++;
      else if (raw === "4" || raw.includes("хор")) c4++;
      else if (raw === "3" || raw.includes("удов")) c3++;
      else if (raw === "2" || raw.includes("неуд")) c2++;
      else other.push(l.GradeText ? l.GradeText.trim() : String(l.Grade));
    });
    const out = [];
    if (c5) out.push(`<span class="badge grade-pill-5">★ ${c5}</span>`);
    if (c4) out.push(`<span class="badge grade-pill-4">■ ${c4}</span>`);
    if (c3) out.push(`<span class="badge grade-pill-3">▲ ${c3}</span>`);
    if (c2) out.push(`<span class="badge grade-pill-2">неуд. ${c2}</span>`);
    other.forEach((g) => out.push(`<span class="badge">${escapeHtml(g)}</span>`));
    return out.join("");
  }

  function renderSubjectsUI() {
    renderTermsScroller();
    renderSubjectsKpi();
    renderSubjectsList();
  }

  function renderSubjectsList() {
    const container = document.getElementById("subjList");
    if (!state.studies.courses.length) {
      container.innerHTML = `<div class="card"><div class="muted-note">Нет данных по дисциплинам</div></div>`;
      return;
    }

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    container.innerHTML = state.studies.courses.map((course) => {
      if (course.isFallback) {
        return `
          <div class="subject-card">
            <div class="subject-header static">
              <div>
                <div class="subject-title">${escapeHtml(course.name)}</div>
                <div class="subject-badges">
                  ${course.attestation ? `<span class="badge">🎓 ${escapeHtml(course.attestation)}</span>` : ""}
                  ${course.mark ? `<span class="badge badge-lec">${escapeHtml(course.mark)}</span>` : ""}
                </div>
              </div>
            </div>
          </div>
        `;
      }

      const lessons = course.lessons || [];
      const lec = lessons.filter((l) => l._category === "lec");
      const prac = lessons.filter((l) => l._category === "prac");
      const count = (arr) => {
        let past = 0, ok = 0, miss = 0;
        arr.forEach((l) => {
          const d = l.Date ? new Date(l.Date) : null;
          if ((d && !Number.isNaN(d.getTime()) && d <= todayEnd) || l.Attendance !== 1) {
            past++;
            if (l.Attendance === 1 || l.Attendance === 3) ok++;
            else miss++;
          }
        });
        return { total: arr.length, past, ok, miss };
      };
      const ls = count(lec);
      const ps = count(prac);
      const misses = ls.miss + ps.miss;
      const totalPast = ls.past + ps.past;
      const lecW = totalPast > 0 ? Math.round((ls.ok / totalPast) * 100) : 0;
      const pracW = totalPast > 0 ? Math.round((ps.ok / totalPast) * 100) : 0;

      let filtered = lessons;
      if (state.studies.filter === "lec") filtered = lec;
      else if (state.studies.filter === "prac") filtered = prac;
      else if (state.studies.filter === "marked") {
        filtered = lessons.filter((l) => l.Attendance !== 1 || (l.GradeText && l.GradeText.trim()) || l.Grade > 0 || l.GainedScore > 0 || l.PenaltyScore > 0);
      }

      let timeline = "";
      if (course.expanded) {
        if (!filtered.length) {
          timeline = `<div class="subject-timeline"><div class="muted-note" style="padding:4px 0;">Нет записей под выбранный фильтр</div></div>`;
        } else {
          timeline = `<div class="subject-timeline">${filtered.map((l) => {
            const dObj = l.Date ? new Date(l.Date) : null;
            const validDate = dObj && !Number.isNaN(dObj.getTime());
            const dStr = validDate ? dObj.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "—";
            const isPast = validDate && dObj <= todayEnd;
            let rowCls = "j-other", typeCls = "j-type-other", shortType = l._typeName;
            if (l._category === "lec") { rowCls = "j-lec"; typeCls = "j-type-lec"; shortType = "Лекция"; }
            else if (l._category === "prac") {
              rowCls = "j-prac"; typeCls = "j-type-prac";
              shortType = String(l._typeName || "").toLowerCase().includes("лаб") ? "Лаб." : "Практика";
            }

            let att = "";
            if (l.Attendance === 0) att = `<span class="att-miss">н</span>`;
            else if (l.Attendance === 2) att = `<span class="att-excused">у</span>`;
            else if (l.Attendance === 3) att = `<span class="att-ok">своб.</span>`;
            else if (isPast && (l._category === "lec" || l._category === "prac")) att = `<span class="att-ok">✓</span>`;

            const gradeStr = (l.GradeText && l.GradeText.trim()) ? l.GradeText.trim() : (l.Grade > 0 ? String(l.Grade) : "");
            const gradeHtml = gradeStr ? `<span class="grade-chip">${escapeHtml(gradeStr)}</span>` : "";
            const scoreHtml = l.GainedScore > 0 ? `<span class="score-chip">+${l.GainedScore}</span>` : "";
            const cleanTheme = (l.Theme && l.Theme.trim() && l.Theme.trim().toLowerCase() !== String(l._typeName).toLowerCase()) ? l.Theme.trim() : "";

            return `
              <div class="journal-row ${rowCls}">
                <span class="j-date">${dStr}${l.IsCheckpoint ? " 🎯" : ""}</span>
                <span class="j-type ${typeCls}">${escapeHtml(shortType)}</span>
                <span class="j-theme" title="${escapeHtml(cleanTheme)}">${escapeHtml(cleanTheme)}</span>
                <div class="j-status">${gradeHtml}${scoreHtml}${att}</div>
              </div>
            `;
          }).join("")}</div>`;
        }
      }

      return `
        <div class="subject-card">
          <div class="subject-header" data-toggle-course="${escapeHtml(course.id)}">
            <div style="flex:1; min-width:0;">
              <div class="subject-title">${escapeHtml(course.name)}</div>
              <div class="subject-badges">
                ${course.attestation ? `<span class="badge">🎓 ${escapeHtml(course.attestation)}</span>` : ""}
                ${lec.length ? `<span class="badge badge-lec">Лек: ${ls.ok}/${ls.past} (всего ${ls.total})</span>` : ""}
                ${prac.length ? `<span class="badge badge-prac">Прак: ${ps.ok}/${ps.past} (всего ${ps.total})</span>` : ""}
                ${misses > 0 ? `<span class="badge badge-danger">Пропусков: ${misses}</span>` : ""}
                ${buildGroupedGradesHtml(lessons)}
                ${course.maxRating > 0 ? `<span class="badge">Рейтинг: ${course.currentRating}/${course.maxRating}</span>` : ""}
              </div>
            </div>
            <span style="color:var(--text-muted); font-size:0.8rem;">${course.expanded ? "▲" : "▼"}</span>
          </div>
          ${totalPast > 0 ? `<div class="att-track"><div class="att-bar-lec" style="width:${lecW}%"></div><div class="att-bar-prac" style="width:${pracW}%"></div></div>` : ""}
          ${timeline}
        </div>
      `;
    }).join("");
  }

  // ---- Зачётка ----
  async function loadZachetka(force = false) {
    const cookie = localStorage.getItem("ecampusCookie");
    if (!cookie || !API.isWorkerConfigured()) return;

    const entry = API.getCacheEntry("zachetka_snapshot", CFG.CACHE_TTL_TERM_MS, true);
    if (entry && entry.data && Array.isArray(entry.data.educationDetails)) {
      state.zachetka = API.trimDeep(entry.data);
      renderZachetka();
      enrichCoursesAttestationFromZachetka();
      if (!force && !entry.expired) return;
    }

    if (!navigator.onLine) {
      showOfflineBanner(entry?.updatedAt || state.lastOfflineDataTs);
      return;
    }

    try {
      const { status, data } = await API.fetchZachetka(cookie);
      if (status === 401) return handleLogout();
      if (!data.ok || !Array.isArray(data.educationDetails)) throw new Error(data.error || "Ошибка зачётки");
      hideOfflineBanner();
      if (data.studentGroup && !state.studies.studentGroup) {
        syncMyGroupFromAccount(data.studentGroup);
      }
      state.zachetka = API.trimDeep({ studentName: data.studentName || "Студент СКФУ", educationDetails: data.educationDetails });
      if (data.avatar || data.photoUrl || data.photo) {
        state.studies.photoUrl = data.avatar || data.photoUrl || data.photo;
      }
      API.setCache("zachetka_snapshot", state.zachetka);
      renderZachetka();
      renderProfile();
      enrichCoursesAttestationFromZachetka();
    } catch (err) {
      if (state.zachetka || isNetworkError(err)) {
        showOfflineBanner(entry?.updatedAt || state.lastOfflineDataTs);
      }
      if (!state.zachetka) {
        document.getElementById("zachContent").innerHTML = `<div class="card"><div class="muted-note" style="color:var(--danger);">${escapeHtml(err.message)}</div></div>`;
      }
    }
  }

  function formatZachDate(raw) {
    if (!raw) return "—";
    const cleaned = String(raw).trim().replace(/^["']+|["']+$/g, "");
    if (!cleaned) return "—";
    const d = new Date(cleaned);
    if (Number.isNaN(d.getTime())) return cleaned;
    const dPart = d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
    const hasTime = /(?:T|\s)\d{2}:\d{2}/.test(cleaned);
    if (!hasTime || (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0)) return dPart;
    const tPart = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    return `${dPart}, ${tPart}`;
  }

  function zachMarkClass(text) {
    const t = String(text || "").toLowerCase();
    if (!t) return "";
    if (t.includes("отл") || t.includes("зач") || t === "5" || t === "4") return "good";
    if (t.includes("неуд") || t.includes("не зач") || t === "2") return "bad";
    return "";
  }

  function renderZachetka() {
    const details = state.zachetka?.educationDetails || [];
    const metaEl = document.getElementById("zachMetaGrid");
    const filtersEl = document.getElementById("zachFilters");
    const contentEl = document.getElementById("zachContent");

    if (!details.length) {
      filtersEl.innerHTML = "";
      metaEl.innerHTML = "";
      contentEl.innerHTML = `<div class="card"><div class="muted-note">Записи зачётной книжки отсутствуют</div></div>`;
      return;
    }

    const edu = details[0];
    metaEl.innerHTML = `
      <div class="zach-meta-item"><div class="zach-meta-label">Направление</div><div class="zach-meta-val">${escapeHtml(edu.Specialty || "")} — ${escapeHtml(edu.SpecialtyName || "")}</div></div>
      <div class="zach-meta-item"><div class="zach-meta-label">Уровень и форма</div><div class="zach-meta-val">${escapeHtml(edu.EducationLevel || "—")} • ${escapeHtml(edu.StudyForm || "—")}</div></div>
      <div class="zach-meta-item"><div class="zach-meta-label">Курс / Поступление</div><div class="zach-meta-val">${escapeHtml(edu.Course || "—")} курс (с ${escapeHtml(edu.EntranceYear || "—")} г.)</div></div>
    `;

    const allTerms = [];
    (edu.StudyYears || []).forEach((y) => {
      (y.Terms || []).forEach((t) => {
        const key = `${y.Name}__${t.Name}`;
        allTerms.push({ key, label: `${t.Name} • ${y.Name}`, yearName: y.Name, term: t });
      });
    });

    filtersEl.innerHTML = [
      `<button class="chip ${state.zachetkaFilter === "all" ? "active" : ""}" data-zach-filter="all">Вся зачётка</button>`,
      ...allTerms.map((item) => `
        <button class="chip ${state.zachetkaFilter === item.key ? "active" : ""}" data-zach-filter="${escapeHtml(item.key)}">${escapeHtml(item.label)}</button>
      `)
    ].join("");

    const renderBlock = (title, rows) => {
      if (!Array.isArray(rows) || !rows.length) return "";
      return `
        <div class="zach-block-title">${title}</div>
        ${rows.map((r) => {
          const disc = extractZachetkaDiscName(r) || "Дисциплина";
          const mark = String(r.Mark || r.AttName || "—").trim();
          const hours = r.Hours ? `${r.Hours} ч.` : "—";
          const dateStr = formatZachDate(r.Date);
          const teacher = String(r.Teacher || r.TeacherName || "").trim();
          return `
            <div class="zach-row">
              <div class="zach-main">
                <div class="zach-name">${escapeHtml(disc)}</div>
                <div class="zach-sub">
                  <span>${escapeHtml(hours)}</span>
                  <span>• ${escapeHtml(dateStr)}</span>
                  ${teacher ? `<button type="button" class="link-chip" data-jump-type="teacher" data-jump-name="${escapeHtml(teacher)}" data-jump-id="${escapeHtml(teacher)}">👤 ${escapeHtml(teacher)}</button>` : ""}
                </div>
              </div>
              <span class="zach-mark ${zachMarkClass(mark)}">${escapeHtml(mark)}</span>
            </div>
          `;
        }).join("")}
      `;
    };

    const selected = state.zachetkaFilter === "all"
      ? allTerms
      : allTerms.filter((t) => t.key === state.zachetkaFilter);

    let html = selected.map(({ yearName, term }) => {
      const exams = term.Exams || [];
      const allZ = term.Zachets || [];
      const diffZ = allZ.filter((r) => /дифф|диф/i.test(String(r.Kod_v_name || "")));
      const regZ = allZ.filter((r) => !/дифф|диф/i.test(String(r.Kod_v_name || "")));
      const other = term.Other || [];

      const blocks = [
        renderBlock("Экзамены", exams),
        renderBlock("Зачёты", regZ),
        renderBlock("Дифференцированные зачёты", diffZ),
        renderBlock("Другие виды работ", other)
      ].filter(Boolean).join("");

      return `
        <div class="card">
          <div class="card-header">
            <span class="card-title">${escapeHtml(yearName)} • ${escapeHtml(term.Name || "Семестр")}</span>
          </div>
          ${blocks || `<div class="muted-note" style="padding:8px 0;">Записей за семестр нет</div>`}
        </div>
      `;
    }).join("");

    if (state.zachetkaFilter === "all" && Array.isArray(edu.OVZ) && edu.OVZ.length) {
      html += `<div class="card"><div class="card-title">Отчётные виды работ (ОВЗ)</div>${renderBlock("Список работ", edu.OVZ)}</div>`;
    }

    contentEl.innerHTML = html;
  }

  // ---- Профиль и PWA ----
  function renderProfileSubGroupControls() {
    const wrap = document.getElementById("profSubGroupWrap");
    if (!wrap) return;
    wrap.querySelectorAll("[data-my-subgroup]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mySubgroup === String(state.mySubGroup));
    });
  }

  function renderProfile() {
    const name = state.studies.studentName || state.zachetka?.studentName || "Студент СКФУ";
    document.getElementById("profName").textContent = name;
    document.getElementById("profSpec").textContent = state.studies.specialityName || "eCampus СКФУ";
    const groupLabel = getMyGroupLabel();
    document.getElementById("profGroupBadge").textContent = groupLabel;
    document.getElementById("profMyGroupText").textContent = groupLabel;
    renderProfileSubGroupControls();

    const initials = name.split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase() || "СК";
    const fallback = document.getElementById("profAvatarFallback");
    const img = document.getElementById("profAvatarImg");
    fallback.textContent = initials;

    const desiredSrc = state.studies.photoUrl || "icons/avatar-default.png";
    if (img.dataset.currentSrc !== desiredSrc) {
      img.dataset.currentSrc = desiredSrc;
      img.style.display = "block";
      fallback.style.display = "none";
      img.onerror = () => {
        img.style.display = "none";
        fallback.style.display = "block";
      };
      img.src = desiredSrc;
    }

    updatePwaUI();
  }

  function isStandaloneMode() {
    return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  }

  function isIosSafari() {
    const ua = navigator.userAgent;
    return /iPhone|iPad|iPod/i.test(ua) && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  }

  function updatePwaUI() {
    const status = document.getElementById("profPwaStatus");
    const btn = document.getElementById("profInstallBtn");
    const banner = document.getElementById("installBanner");
    if (isStandaloneMode()) {
      status.textContent = "Установлено";
      status.className = "badge badge-lec";
      btn.textContent = "✅ Приложение установлено";
      btn.disabled = true;
      banner.classList.remove("show");
    } else if (state.deferredInstallPrompt) {
      status.textContent = "Доступна установка";
      status.className = "badge";
      btn.textContent = "⬇️ Скачать и установить";
      btn.disabled = false;
      if (!sessionStorage.getItem("ncfu_install_dismissed")) banner.classList.add("show");
    } else if (isIosSafari()) {
      status.textContent = "Установка через Safari";
      status.className = "badge badge-warn";
      btn.textContent = "📲 Как установить на iPhone";
      btn.disabled = false;
    } else {
      status.textContent = "Откройте через HTTPS";
      status.className = "badge badge-muted";
      btn.textContent = "⬇️ Установить приложение";
      btn.disabled = false;
    }
  }

  async function triggerInstallPwa() {
    if (isStandaloneMode()) return;
    if (state.deferredInstallPrompt) {
      state.deferredInstallPrompt.prompt();
      const { outcome } = await state.deferredInstallPrompt.userChoice;
      if (outcome === "accepted") {
        showToast("Приложение устанавливается...");
        document.getElementById("installBanner").classList.remove("show");
      }
      state.deferredInstallPrompt = null;
      updatePwaUI();
      return;
    }
    if (isIosSafari()) {
      document.getElementById("iosInstallModal").classList.add("open");
      return;
    }
    showToast("В меню браузера выберите «Установить приложение»");
  }

  function openThemeModal() {
    syncThemeControls();
    document.getElementById("themeModal").classList.add("open");
  }

  function closeThemeModal() {
    document.getElementById("themeModal").classList.remove("open");
  }

  function registerServiceWorker() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  // ---- Инициализация и события ----
  function bindEvents() {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    if (systemDarkMq) {
      const onSystemThemeChange = () => {
        if (state.theme.preset === "system") {
          applyTheme(state.theme);
        }
      };
      if (typeof systemDarkMq.addEventListener === "function") {
        systemDarkMq.addEventListener("change", onSystemThemeChange);
      } else if (typeof systemDarkMq.addListener === "function") {
        systemDarkMq.addListener(onSystemThemeChange);
      }
    }

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.schedCalOpen) {
        closeCalendarModal();
      }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-box-wrap")) {
        document.getElementById("schedSearchDropdown").classList.remove("open");
      }

      if (e.target.closest("[data-open-my-week]")) {
        openMyGroupCurrentWeek();
        return;
      }

      const locBtn = e.target.closest("[data-open-location]");
      if (locBtn) {
        e.preventDefault();
        e.stopPropagation();
        openLocationSheet(locBtn.dataset.openLocation);
        return;
      }

      const jumpEl = e.target.closest("[data-jump-type]");
      if (jumpEl) {
        e.preventDefault();
        e.stopPropagation();
        jumpToSchedule(jumpEl.dataset.jumpType, jumpEl.dataset.jumpName, jumpEl.dataset.jumpId);
        return;
      }

      const mySgEl = e.target.closest("[data-my-subgroup]");
      if (mySgEl) {
        setMySubGroup(mySgEl.dataset.mySubgroup);
        return;
      }

      const sgEl = e.target.closest("[data-subgroup]");
      if (sgEl) {
        setSubGroup(sgEl.dataset.subgroup);
        return;
      }

      const dateEl = e.target.closest("[data-select-date]");
      if (dateEl) {
        selectScheduleDate(dateEl.dataset.selectDate);
        return;
      }

      const termEl = e.target.closest("[data-select-term]");
      if (termEl) {
        const raw = termEl.dataset.selectTerm;
        const parsed = Number.isFinite(Number(raw)) ? Number(raw) : raw;
        selectTerm(parsed);
        return;
      }

      const courseEl = e.target.closest("[data-toggle-course]");
      if (courseEl) {
        const courseId = courseEl.dataset.toggleCourse;
        const c = state.studies.courses.find((x) => String(x.id) === String(courseId));
        if (c && !c.isFallback) {
          c.expanded = !c.expanded;
          renderSubjectsList();
        }
        return;
      }

      const zachEl = e.target.closest("[data-zach-filter]");
      if (zachEl) {
        state.zachetkaFilter = zachEl.dataset.zachFilter;
        renderZachetka();
        return;
      }

      const presetEl = e.target.closest("[data-preset]");
      if (presetEl && presetEl.closest("#profThemePresets")) {
        const key = presetEl.dataset.preset;
        const p = CFG.THEME_PRESETS[key];
        if (p) applyTheme({ ...state.theme, ...p, preset: key });
      }
    });

    // Закрытие плавающего календаря кликом по фону или кнопке ✕
    const calOverlay = document.getElementById("schedCalendarModal");
    calOverlay.addEventListener("click", (e) => {
      if (e.target === calOverlay) closeCalendarModal();
    });
    document.getElementById("calCloseBtn").addEventListener("click", closeCalendarModal);

    // Закрытие модалок кликом по фону
    ["locationSheetModal", "themeModal", "iosInstallModal"].forEach((id) => {
      const overlay = document.getElementById(id);
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.classList.remove("open");
      });
    });
    document.getElementById("locSheetClose").addEventListener("click", closeLocationSheet);
    document.getElementById("profOpenThemeBtn").addEventListener("click", openThemeModal);
    document.getElementById("themeModalClose").addEventListener("click", closeThemeModal);
    document.getElementById("themeModalDone").addEventListener("click", closeThemeModal);
    document.getElementById("iosModalClose").addEventListener("click", () => {
      document.getElementById("iosInstallModal").classList.remove("open");
    });

    document.getElementById("topRefreshBtn").addEventListener("click", () => {
      if (state.activeTab === "home") {
        loadTodayHomeSchedule(true);
        loadStudiesPortal(true);
      } else if (state.activeTab === "schedule") {
        loadScheduleForSelectedWeek(true);
        if (state.schedCalOpen) loadDotsForCalendarMonth(state.schedCalMonth, true);
      } else if (state.activeTab === "subjects") {
        selectTerm(state.studies.selectedTermId, true);
      } else if (state.activeTab === "zachetka") {
        loadZachetka(true);
      } else {
        showToast("Готово");
      }
    });

    document.getElementById("loginForm").addEventListener("submit", handleLoginSubmit);
    document.getElementById("loginCaptchaImg").addEventListener("click", initAuthScreen);
    document.getElementById("profLogoutBtn").addEventListener("click", handleLogout);
    document.getElementById("profClearCacheBtn").addEventListener("click", () => {
      API.clearAllCaches(false);
      state.studies.termsCache = {};
      state.schedLessonsMap = {};
      state.schedDaysDots = {};
      showToast("Кэш очищен");
    });

    // Поиск по всему вузу
    const searchInput = document.getElementById("schedSearchInput");
    searchInput.addEventListener("input", (e) => handleSearchInput(e.target.value));
    searchInput.addEventListener("focus", () => runDynamicSearch(searchInput.value));
    document.getElementById("schedSearchClear").addEventListener("click", () => {
      searchInput.value = "";
      document.getElementById("schedSearchClear").classList.remove("show");
      runDynamicSearch("");
      searchInput.focus();
    });

    document.getElementById("schedFavBtn").addEventListener("click", toggleCurrentFavorite);

    document.getElementById("schedPastToggleBtn").addEventListener("click", () => {
      state.schedShowPastDays = !state.schedShowPastDays;
      renderScheduleWeekLessons();
    });

    document.getElementById("schedPrevWeek").addEventListener("click", () => {
      state.schedSelectedDate = API.addDays(state.schedSelectedDate, -7);
      state.schedCalMonth = new Date(state.schedSelectedDate.getFullYear(), state.schedSelectedDate.getMonth(), 1);
      loadScheduleForSelectedWeek(false);
    });
    document.getElementById("schedNextWeek").addEventListener("click", () => {
      state.schedSelectedDate = API.addDays(state.schedSelectedDate, 7);
      state.schedCalMonth = new Date(state.schedSelectedDate.getFullYear(), state.schedSelectedDate.getMonth(), 1);
      loadScheduleForSelectedWeek(false);
    });
    document.getElementById("schedTodayBtn").addEventListener("click", () => {
      const today = new Date();
      const todayIso = API.toIsoDate(today);
      const oldMon = API.toIsoDate(API.getMonday(state.schedSelectedDate));
      const newMon = API.toIsoDate(API.getMonday(today));
      state.schedSelectedDate = today;
      state.schedCalMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      if (oldMon !== newMon) {
        loadScheduleForSelectedWeek(false, todayIso);
      } else if (!scrollToDaySection(todayIso)) {
        showToast("На сегодня пар нет");
      }
    });

    document.getElementById("schedCalToggle").addEventListener("click", () => {
      if (state.schedCalOpen) closeCalendarModal();
      else openCalendarModal();
    });
    document.getElementById("calPrevMonth").addEventListener("click", () => {
      state.schedCalMonth = new Date(state.schedCalMonth.getFullYear(), state.schedCalMonth.getMonth() - 1, 1);
      renderCalendarGrid();
      loadDotsForCalendarMonth(state.schedCalMonth, false);
    });
    document.getElementById("calNextMonth").addEventListener("click", () => {
      state.schedCalMonth = new Date(state.schedCalMonth.getFullYear(), state.schedCalMonth.getMonth() + 1, 1);
      renderCalendarGrid();
      loadDotsForCalendarMonth(state.schedCalMonth, false);
    });

    // Фильтры предметов
    document.querySelectorAll("[data-subj-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.studies.filter = btn.dataset.subjFilter;
        document.querySelectorAll("[data-subj-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderSubjectsList();
      });
    });
    document.getElementById("subjExpandAllBtn").addEventListener("click", () => {
      state.studies.allExpanded = !state.studies.allExpanded;
      state.studies.courses.forEach((c) => { if (!c.isFallback) c.expanded = state.studies.allExpanded; });
      document.getElementById("subjExpandAllBtn").textContent = state.studies.allExpanded ? "Свернуть все" : "Развернуть все";
      renderSubjectsList();
    });

    // Настройки темы
    document.getElementById("profThemePresets").innerHTML = Object.entries(CFG.THEME_PRESETS).map(([key, p]) => `
      <button type="button" class="chip" data-preset="${key}">${p.label}</button>
    `).join("");

    const colorBind = {
      pickBg: "bg",
      pickCard: "card",
      pickAccent: "accent",
      pickLec: "lecture",
      pickPrac: "practice",
      pickText: "text"
    };
    Object.entries(colorBind).forEach(([id, prop]) => {
      document.getElementById(id).addEventListener("input", (e) => {
        const eff = resolveEffectivePalette(state.theme);
        applyTheme({
          ...state.theme,
          bg: eff.bg,
          card: eff.card,
          accent: eff.accent,
          lecture: eff.lecture,
          practice: eff.practice,
          text: eff.text,
          preset: "custom",
          [prop]: e.target.value
        });
      });
    });
    document.querySelectorAll("[data-radius]").forEach((btn) => {
      btn.addEventListener("click", () => applyTheme({ ...state.theme, radius: btn.dataset.radius }));
    });
    document.querySelectorAll("[data-density]").forEach((btn) => {
      btn.addEventListener("click", () => applyTheme({ ...state.theme, density: btn.dataset.density }));
    });
    document.getElementById("profResetThemeBtn").addEventListener("click", () => {
      applyTheme({ ...CFG.DEFAULT_THEME });
      showToast("Оформление сброшено");
    });

    window.addEventListener("offline", () => {
      showOfflineBanner(state.lastOfflineDataTs);
    });
    window.addEventListener("online", () => {
      hideOfflineBanner();
      setStatus("Обновление...", "busy");
      refreshActiveTabInBackground();
    });

    // PWA события
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      updatePwaUI();
    });
    window.addEventListener("appinstalled", () => {
      state.deferredInstallPrompt = null;
      updatePwaUI();
      showToast("Приложение установлено");
    });
    document.getElementById("installBannerBtn").addEventListener("click", triggerInstallPwa);
    document.getElementById("profInstallBtn").addEventListener("click", triggerInstallPwa);
    document.getElementById("installBannerClose").addEventListener("click", () => {
      sessionStorage.setItem("ncfu_install_dismissed", "1");
      document.getElementById("installBanner").classList.remove("show");
    });
  }

  window.App = {
    selectScheduleDate,
    jumpToSchedule,
    openLocationSheet,
    selectTerm,
    toggleCourse(courseId) {
      const c = state.studies.courses.find((x) => String(x.id) === String(courseId));
      if (c && !c.isFallback) {
        c.expanded = !c.expanded;
        renderSubjectsList();
      }
    },
    setZachetkaFilter(val) {
      state.zachetkaFilter = val;
      renderZachetka();
    },
    applyPreset(key) {
      const p = CFG.THEME_PRESETS[key];
      if (p) applyTheme({ ...state.theme, ...p, preset: key });
    }
  };

  function init() {
    applyTheme(state.theme);
    updateAuthModeUI();
    bindEvents();
    registerServiceWorker();
    startLiveTicker();
    if (!navigator.onLine) {
      showOfflineBanner(0);
    }

    const hashTab = location.hash.replace("#", "");
    if (state.isAuth) {
      const start = ["home", "schedule", "subjects", "zachetka", "profile"].includes(hashTab) ? hashTab : "home";
      switchTab(start);
      Promise.allSettled([loadZachetka(false), loadStudiesPortal(false)]);
    } else {
      const start = hashTab === "auth" ? "auth" : "schedule";
      switchTab(start);
    }
    updatePwaUI();
  }

  document.addEventListener("DOMContentLoaded", init);
})();

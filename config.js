window.APP_CONFIG = {
  // Адрес вашего развёрнутого Cloudflare Worker (без "/" на конце)
  WORKER_BASE: "https://morning-cloud-895b.balavensydbu.workers.dev",

  // Таймаут сетевых запросов (мс)
  REQUEST_TIMEOUT_MS: 12000,

  // Группа по умолчанию до авторизации (гостевой режим)
  DEFAULT_GROUP: {
    type: "group",
    id: "ИНС-Б-О-26-2",
    name: "ИНС-Б-О-26-2"
  },

  // Время жизни локального кэша (мс)
  CACHE_TTL_TERM_MS: 20 * 60 * 1000,
  CACHE_TTL_SCHEDULE_MS: 15 * 60 * 1000,

  // Справочник адресов корпусов СКФУ
  BUILDINGS: {
    "9": {
      address: "просп. Кулакова, 2",
      note: "ИПИнж, ФМКН, Нефтегаз",
      query: "Ставрополь, просп. Кулакова, 2"
    }
  },

  // Сетка звонков СКФУ для определения номера пары по времени начала
  PAIR_TIMES: [
    { num: 1, starts: ["08:00", "08:30"] },
    { num: 2, starts: ["09:40", "09:50"] },
    { num: 3, starts: ["11:20", "11:30"] },
    { num: 4, starts: ["13:00", "13:20"] },
    { num: 5, starts: ["14:40", "15:00"] },
    { num: 6, starts: ["16:20", "16:40"] },
    { num: 7, starts: ["18:00", "18:20"] },
    { num: 8, starts: ["19:40", "20:00"] }
  ],

  stripAcademicDegree(rawName) {
    let s = String(rawName || "").replace(/\s+/g, " ").trim();
    if (!s) return "";

    const prefixRe = /^(?:(?:к|д)\.(?:[а-яё-]+\.)+|проф\.|доц\.|ст\.?\s*преп\.?|преп\.|асс\.|акад\.|чл\.?-?\s*корр\.?|зав\.?\s*каф\.?)\s*,?\s*/i;
    while (prefixRe.test(s)) {
      s = s.replace(prefixRe, "").trim();
    }

    const suffixRe = /\s*,?\s*(?:(?:к|д)\.(?:[а-яё-]+\.)+|проф\.|доц\.|ст\.?\s*преп\.?|преп\.|асс\.)$/i;
    while (suffixRe.test(s)) {
      s = s.replace(suffixRe, "").trim();
    }

    return s.replace(/^[,.\s-]+|[,.\s-]+$/g, "").trim() || String(rawName || "").trim();
  },

  getPairNumber(startTime, rawPairNum = null) {
    const n = Number(rawPairNum);
    if (Number.isInteger(n) && n >= 1 && n <= 12) return n;

    const m = String(startTime || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const mins = Number(m[1]) * 60 + Number(m[2]);

    for (const p of this.PAIR_TIMES) {
      if (p.starts.includes(`${m[1].padStart(2, "0")}:${m[2]}`)) return p.num;
    }

    let best = null;
    let bestDiff = 25;
    for (const p of this.PAIR_TIMES) {
      for (const s of p.starts) {
        const [ph, pm] = s.split(":").map(Number);
        const diff = Math.abs(mins - (ph * 60 + pm));
        if (diff <= bestDiff) {
          bestDiff = diff;
          best = p.num;
        }
      }
    }
    return best;
  },

  parseRoomInfo(rawRoom) {
    const clean = String(rawRoom || "").trim();
    if (!clean) {
      return {
        raw: "",
        display: "",
        building: "",
        aud: "",
        addressLine: "Адрес не указан",
        twoGisUrl: "https://2gis.ru/stavropol/search/" + encodeURIComponent("СКФУ Ставрополь"),
        gmapsUrl: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent("СКФУ Ставрополь")
      };
    }

    let building = "";
    let aud = "";
    let display = clean;

    const fullMatch = clean.match(/корп(?:ус|\.)?\s*(\d+[а-яa-z]?)\s*[,; ]*\s*(?:ауд(?:\.|итория)?\s*)?(.+)/i);
    const dashMatch = clean.match(/^(\d+[а-яa-z]?)\s*[-–/]\s*(.+)$/i);

    if (fullMatch) {
      building = fullMatch[1];
      aud = fullMatch[2].trim();
      display = aud ? `Корпус ${building}, Ауд. ${aud}` : `Корпус ${building}`;
    } else if (dashMatch) {
      building = dashMatch[1];
      aud = dashMatch[2].trim();
      display = `Корпус ${building}, Ауд. ${aud}`;
    }

    const bKey = String(building).replace(/[^\d]/g, "");
    const info = (building && (this.BUILDINGS[building] || this.BUILDINGS[bKey])) || null;

    const addressLine = info
      ? [info.address, info.note].filter(Boolean).join(" • ")
      : building
        ? `Ставрополь, СКФУ • Корпус ${building}`
        : `Ставрополь, СКФУ • ${clean}`;

    const mapQuery = info?.query
      || (building ? `Ставрополь, СКФУ корпус ${building}` : `Ставрополь, СКФУ ${clean}`);

    return {
      raw: clean,
      display,
      building,
      aud,
      addressLine,
      twoGisUrl: `https://2gis.ru/stavropol/search/${encodeURIComponent(mapQuery)}`,
      gmapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`
    };
  },

  // Эндпоинты публичного расписания (вызываются через WORKER_BASE/?url=...)
  SCHEDULE_API: {
    enabled: true,
    searchMethod: "GET",
    searchUrl: "https://ecampus.ncfu.ru/schedule/search",
    weekMethod: "POST",
    weekUrl: "https://ecampus.ncfu.ru/schedule/GetSchedule",

    getTargetType(type) {
      if (type === "teacher") return 1;
      if (type === "room") return 3;
      return 2; // group
    },

    buildSearchUrl(query) {
      return `${this.searchUrl}?q=${encodeURIComponent(String(query || "").trim())}`;
    },

    buildSearchBody(query, type) {
      return { q: query, query, type };
    },

    buildWeekBody(entity, mondayIso) {
      const rawId = entity?.id ?? entity?.name ?? "";
      const numId = Number(rawId);
      const id = String(rawId).trim() !== "" && Number.isFinite(numId) ? numId : rawId;
      return {
        date: mondayIso,
        Id: id,
        targetType: this.getTargetType(entity?.type)
      };
    },

    pickText(val, keys = ["Name", "name", "Title", "title", "Text", "text", "ShortName"]) {
      if (typeof val === "string") return val.trim();
      if (typeof val === "number") return String(val);
      if (val && typeof val === "object") {
        for (const k of keys) {
          if (typeof val[k] === "string" && val[k].trim()) return val[k].trim();
        }
      }
      return "";
    },

    pickId(val, fallback = "") {
      if (typeof val === "number" || typeof val === "string") {
        const s = String(val).trim();
        if (s) return s;
      }
      if (val && typeof val === "object") {
        const cand = val.Id ?? val.id ?? val.Code ?? val.code ?? val.Kod ?? val.Value ?? val.value;
        if (cand !== undefined && cand !== null && String(cand).trim() !== "") {
          return String(cand).trim();
        }
      }
      return String(fallback || "").trim();
    },

    normalizeDateIso(raw, fallbackDateIso = "") {
      const src = String(raw || "").trim();
      if (!src) return String(fallbackDateIso || "").slice(0, 10);

      const dotNet = src.match(/\/Date\((-?\d+)\)\//i);
      if (dotNet) {
        const d = new Date(Number(dotNet[1]));
        if (!Number.isNaN(d.getTime())) {
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, "0");
          const day = String(d.getDate()).padStart(2, "0");
          return `${y}-${m}-${day}`;
        }
      }

      const iso = src.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

      const ru = src.match(/^(\d{2})\.(\d{2})\.(\d{4})/);
      if (ru) return `${ru[3]}-${ru[2]}-${ru[1]}`;

      return String(fallbackDateIso || "").slice(0, 10);
    },

    normalizeTime(raw) {
      const src = String(raw || "").trim();
      if (!src) return "";

      const dotNet = src.match(/\/Date\((-?\d+)\)\//i);
      if (dotNet) {
        const d = new Date(Number(dotNet[1]));
        if (!Number.isNaN(d.getTime())) {
          return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        }
      }

      const isoTime = src.match(/T(\d{1,2}):(\d{2})/);
      if (isoTime) return `${isoTime[1].padStart(2, "0")}:${isoTime[2]}`;

      const hm = src.match(/(\d{1,2}):(\d{2})/);
      if (hm) return `${hm[1].padStart(2, "0")}:${hm[2]}`;

      return "";
    },

    parseSubGroupFromText(text) {
      const s = String(text || "").trim();
      if (!s) return "";

      if (/(?:обе\s+подгрупп|все\s+подгрупп|(?:^|[^\dа-яёa-z])[1-9]\s*(?:,|и|&|-|–|—|\/)\s*[1-9]\s*(?:подгрупп|подгр|подг|п\.?\s*\/?\s*гр?\.?|п\.?\s*г\.|пг(?![а-яёa-z]))|(?:подгрупп(?:а|ы|е|у|ой)?|подгр\.?|подг\.?|п\.?\s*\/\s*гр?\.?|п\.г\.?|п\.\s*г\.|пг\.?)\s*(?:№|#)?\s*[1-9]\s*(?:,|и|&|-|–|—|\/)\s*[1-9])/i.test(s)) {
        return "";
      }

      const kwAfterRe = /(?:^|[^\dа-яёa-z])([1-9]|1[0-2])\s*(?:[-–—]?\s*(?:я|ая|ей|ой|й|ую))?\s*(?:подгрупп(?:а|ы|е|у|ой)?|подгр\.?|подг\.?|п\.?\s*\/\s*гр?\.?|п\.г\.?|п\.\s*г\.|пг\.?|sub[\s-]?group)(?![а-яёa-z])/gi;
      let match;
      while ((match = kwAfterRe.exec(s)) !== null) {
        const prefix = s.slice(Math.max(0, match.index - 12), match.index + 1);
        if (/(?:корп(?:ус)?\.?|ауд\.?|каб\.?|комн\.?|пара|стр\.?|дом)\s*$/i.test(prefix)) {
          continue;
        }
        return match[1];
      }

      const kwBeforeRe = /(?:^|[^а-яёa-z])(?:подгрупп(?:а|ы|е|у|ой)?|подгр\.?|подг\.?|п\.?\s*\/\s*гр?\.?|п\.г\.?|п\.\s*г\.|пг\.?|sub[\s-]?group)\s*(?:№|#|-|–|—|:)?\s*([1-9]|1[0-2])(?![\d:а-яёa-z])/gi;
      while ((match = kwBeforeRe.exec(s)) !== null) {
        const suffix = s.slice(match.index + match[0].length);
        if (/^\s*(?:пар[аыуе]|ауд|корп|каб|комн|мин|час|эт)/i.test(suffix)) {
          continue;
        }
        return match[1];
      }

      return "";
    },

    parseSubGroupDigitsList(rawVal) {
      if (rawVal === undefined || rawVal === null) return [];
      if (typeof rawVal === "object") {
        const numCand = rawVal.Number ?? rawVal.number ?? rawVal.Num ?? rawVal.num;
        if (numCand !== undefined && numCand !== null && String(numCand).trim() !== "") {
          return this.parseSubGroupDigitsList(numCand);
        }
        const text = this.pickText(rawVal, ["Name", "name", "Title", "title", "Text", "text", "ShortName", "Value", "value"]);
        return text ? this.parseSubGroupDigitsList(text) : [];
      }
      const s = String(rawVal).trim();
      if (!s || s === "0" || /^(?:нет|общ(?:ая|ий|ее)|вс[ея]|вся\s+группа|all|none)$/i.test(s)) {
        return [];
      }
      const found = s.match(/[1-9]/g);
      return found ? Array.from(new Set(found)).sort((a, b) => Number(a) - Number(b)) : [];
    },

    formatSubGroupLabel(rawVal) {
      const list = this.parseSubGroupDigitsList(rawVal);
      if (!list.length) return "";
      if (list.length === 1) return `Подгруппа ${list[0]}`;
      return `Подгруппы ${list.join(", ")}`;
    },

    parseSubGroupValue(rawVal) {
      if (rawVal === undefined || rawVal === null) return "";
      if (typeof rawVal === "object") {
        const numCand = rawVal.Number ?? rawVal.number ?? rawVal.Num ?? rawVal.num;
        if (numCand !== undefined && numCand !== null && String(numCand).trim() !== "") {
          return this.parseSubGroupValue(numCand);
        }
        const text = this.pickText(rawVal, ["Name", "name", "Title", "title", "Text", "text", "ShortName", "Value", "value"]);
        return text ? this.parseSubGroupValue(text) : "";
      }
      const s = String(rawVal).trim();
      if (!s || s === "0" || /^(?:нет|общ(?:ая|ий|ее)|вс[ея]|вся\s+группа|all|none)$/i.test(s)) {
        return "";
      }
      const list = this.parseSubGroupDigitsList(s);
      if (list.length) {
        return list.join(", ");
      }
      return this.parseSubGroupFromText(s);
    },

    normalizeSearchItem(raw) {
      if (!raw || typeof raw !== "object") return { type: "group", id: "", name: "", sub: "" };

      let type = "group";
      const targetNum = Number(raw.targetType ?? raw.TargetType ?? raw.Type ?? raw.type);
      if (targetNum === 1) type = "teacher";
      else if (targetNum === 3) type = "room";
      else if (targetNum === 2) type = "group";
      else {
        const typeRaw = String(raw.type || raw.Type || raw.kind || raw.Kind || raw.Url || raw.url || raw.href || "").toLowerCase();
        if (typeRaw.includes("teach") || typeRaw.includes("person") || typeRaw.includes("преп")) type = "teacher";
        else if (typeRaw.includes("room") || typeRaw.includes("aud") || typeRaw.includes("ауд")) type = "room";
      }

      const name = this.pickText(raw.name ?? raw.Name ?? raw.title ?? raw.Title ?? raw.Text ?? raw.text ?? raw.DisplayName ?? "");
      const id = this.pickId(raw.id ?? raw.Id ?? raw.TargetId ?? raw.targetId ?? raw.code ?? raw.Code, name);
      const sub = this.pickText(
        raw.sub ?? raw.Sub ?? raw.Description ?? raw.description ?? raw.faculty ?? raw.Faculty ?? raw.department ?? raw.Department ?? raw.building ?? raw.Building ?? ""
      );

      return { type, id, name, sub };
    },

    normalizeLesson(raw, fallbackDateIso) {
      const dateStr = this.normalizeDateIso(raw.Date || raw.date || raw.DayDate || raw.dayDate, fallbackDateIso);
      const startTime = this.normalizeTime(raw.TimeBegin || raw.timeBegin || raw.StartTime || raw.startTime || raw.TimeStart || raw.begin || raw.BeginTime);
      const endTime = this.normalizeTime(raw.TimeEnd || raw.timeEnd || raw.EndTime || raw.endTime || raw.TimeEndStr || raw.end);

      const typeStr = this.pickText(
        raw.LessonType || raw.lessonType || raw.Type || raw.type || raw.Kind || raw.kind || raw.DisciplineType || raw.PairType || raw.LoadType
      );
      const lower = typeStr.toLowerCase();
      let category = "other";
      if (lower.includes("лекц") || lower === "л" || lower === "лек") category = "lec";
      else if (lower.includes("прак") || lower.includes("лаб") || lower.includes("семин") || lower === "пз" || lower === "лр") category = "prac";

      const rawRoom = raw.Auditory ?? raw.auditory ?? raw.Room ?? raw.room ?? raw.Aud ?? raw.aud ?? raw.Location;
      const roomName = this.pickText(rawRoom, ["Name", "name", "Number", "number", "AuditoryName", "Title"]);
      const roomId = this.pickId(raw.AuditoryId ?? raw.auditoryId ?? raw.RoomId ?? raw.roomId ?? rawRoom, roomName);

      const rawTeacher = raw.Teacher ?? raw.teacher ?? raw.TeacherName ?? raw.teacherName ?? raw.Lecturer;
      const teacherName = this.pickText(rawTeacher, ["Name", "name", "FullName", "fullName", "ShortName", "FIO"]);
      const teacherId = this.pickId(raw.TeacherId ?? raw.teacherId ?? rawTeacher, teacherName);

      const rawGroups = raw.Groups ?? raw.groups ?? (raw.Group ?? raw.group ? [raw.Group ?? raw.group] : []);
      const groupArr = Array.isArray(rawGroups) ? rawGroups : [rawGroups];
      const groupObjs = groupArr
        .map((g) => {
          const gName = this.pickText(g, ["Name", "name", "GroupName", "Title"]);
          const gId = this.pickId(g, gName);
          const rawGrpSg = (g && typeof g === "object")
            ? (g.Subgroup ?? g.SubGroup ?? g.subgroup ?? g.subGroup ?? g.SubgroupNumber ?? g.SubGroupNumber ?? "")
            : "";
          const gSg = this.parseSubGroupValue(rawGrpSg);
          return gName ? { id: gId || gName, name: gName, subGroup: gSg } : null;
        })
        .filter(Boolean);
      const groups = groupObjs.map((g) => g.name);

      const subject = this.pickText(raw.Discipline ?? raw.discipline ?? raw.Subject ?? raw.subject ?? raw.Name ?? raw.name) || "Занятие";
      const pairNum = window.APP_CONFIG.getPairNumber(
        startTime,
        raw.PairNumberStart ?? raw.PairNumber ?? raw.pairNumber ?? raw.LessonNumber ?? raw.lessonNumber ?? raw.Number ?? raw.number ?? raw.Pair ?? raw.pair
      );

      const noteCandidates = [raw.Note, raw.note, raw.Comment, raw.comment, raw.Description, raw.description];
      let note = "";
      for (const c of noteCandidates) {
        const txt = this.pickText(c);
        if (txt) {
          note = txt;
          break;
        }
      }

      const subGroupCandidates = [
        raw.SubGroup,
        raw.subGroup,
        raw.Subgroup,
        raw.subgroup,
        raw.SubGroupName,
        raw.subGroupName,
        raw.SubGroupNumber,
        raw.subGroupNumber,
        raw.SubgroupNumber,
        raw.SubGroupNum,
        raw.subGroupNum
      ];

      let subGroup = "";
      for (const cand of subGroupCandidates) {
        if (cand === undefined || cand === null) continue;
        const parsed = this.parseSubGroupValue(cand);
        if (parsed) {
          subGroup = parsed;
          break;
        }
      }

      if (!subGroup && groupObjs.length) {
        const withSg = groupObjs.find((g) => g.subGroup);
        if (withSg) subGroup = withSg.subGroup;
      }

      if (!subGroup) {
        for (const c of noteCandidates) {
          const txt = this.pickText(c);
          if (!txt) continue;
          const parsed = this.parseSubGroupFromText(txt);
          if (parsed) {
            subGroup = parsed;
            if (!this.parseSubGroupFromText(note)) {
              note = note ? `${note} • ${txt}` : txt;
            }
            break;
          }
        }
      }

      if (!subGroup && typeStr) {
        subGroup = this.parseSubGroupFromText(typeStr);
      }
      if (!subGroup && subject) {
        subGroup = this.parseSubGroupFromText(subject);
      }

      if (subGroup && !this.parseSubGroupFromText(note)) {
        const subGroupLabel = this.formatSubGroupLabel(subGroup);
        if (subGroupLabel) {
          note = note ? `${note} • ${subGroupLabel}` : subGroupLabel;
        }
      }

      return {
        id: String(raw.Id || raw.id || `${dateStr}_${startTime}_${subject}${subGroup ? `_sg${subGroup}` : ""}`),
        date: dateStr,
        startTime,
        endTime,
        pairNum,
        subject,
        typeName: typeStr || (category === "lec" ? "Лекция" : category === "prac" ? "Практика" : "Занятие"),
        category,
        teacher: teacherName,
        teacherId: teacherId || teacherName,
        room: roomName,
        roomId: roomId || roomName,
        groups,
        groupObjs,
        subGroup,
        note
      };
    }
  },

  DEFAULT_THEME: {
    preset: "system",
    bg: "#070a12",
    card: "#111827",
    accent: "#38bdf8",
    lecture: "#22c55e",
    practice: "#f97316",
    text: "#f1f5f9",
    radius: "16",
    density: "normal"
  },

  THEME_PRESETS: {
    system: {
      label: "🖥️ Системная"
    },
    liquid: {
      label: "🫧 Жидкое стекло",
      bg: "#0b1224",
      card: "#16233f",
      accent: "#60a5fa",
      lecture: "#34d399",
      practice: "#fb923c",
      text: "#f8fafc"
    },
    dark: {
      label: "🌙 Тёмная",
      bg: "#070a12",
      card: "#111827",
      accent: "#38bdf8",
      lecture: "#22c55e",
      practice: "#f97316",
      text: "#f1f5f9"
    },
    light: {
      label: "☀️ Светлая",
      bg: "#f1f5f9",
      card: "#ffffff",
      accent: "#0284c7",
      lecture: "#16a34a",
      practice: "#ea580c",
      text: "#0f172a"
    },
    oled: {
      label: "🖤 OLED",
      bg: "#000000",
      card: "#0b0d12",
      accent: "#38bdf8",
      lecture: "#34d399",
      practice: "#fb923c",
      text: "#f8fafc"
    },
    neon: {
      label: "💜 Индиго",
      bg: "#0b0918",
      card: "#17142b",
      accent: "#a78bfa",
      lecture: "#2dd4bf",
      practice: "#fb7185",
      text: "#f5f3ff"
    },
    forest: {
      label: "🌲 Изумруд",
      bg: "#06110e",
      card: "#0f1f1a",
      accent: "#34d399",
      lecture: "#4ade80",
      practice: "#fbbf24",
      text: "#ecfdf5"
    }
  }
};

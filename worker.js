const ECAMPUS_BASE = "https://ecampus.ncfu.ru";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Ecampus-Cookie, X-Requested-With"
};

const GROUP_KEY_PRIORITY = [
  "academicgroupname",
  "academicgroup",
  "studentgroupname",
  "studentgroup",
  "studygroupname",
  "studygroup",
  "groupname",
  "grouptitle",
  "groupcode",
  "edugroup",
  "group"
];

const SKIP_VM_KEYS = new Set([
  "lessons",
  "exams",
  "zachets",
  "other",
  "ovz",
  "electives"
]);

const EXCLUDED_HTML_GROUP_ATTR = /(?:sub[\s_-]?group|form-group|btn-group|input-group|list-group|control-group|panel-group|card-group|nav-group|modal-group|radio-group|checkbox-group|toggle-group|button-group|tab-group|menu-group|group-item|group-header|group-title|group-list|group-wrap|group-container|group-box|group-addon)/i;

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" }
  });
}

function mergeCookies(existingCookieStr, headers) {
  const jar = new Map();

  if (existingCookieStr) {
    existingCookieStr.split(";").forEach(pair => {
      const idx = pair.indexOf("=");
      if (idx > 0) {
        jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
      }
    });
  }

  let setCookies = [];
  if (typeof headers.getSetCookie === "function") {
    setCookies = headers.getSetCookie();
  } else {
    const raw = headers.get("set-cookie");
    if (raw) setCookies = raw.split(/,(?=\s*[^;=]+=[^;]+)/);
  }

  for (const sc of setCookies) {
    const firstPart = sc.split(";")[0].trim();
    const idx = firstPart.indexOf("=");
    if (idx > 0) {
      const name = firstPart.slice(0, idx).trim();
      const val = firstPart.slice(idx + 1).trim();
      if (val && val !== '""') {
        jar.set(name, val);
      }
    }
  }

  return Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
}

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function cleanStrings(val) {
  if (typeof val === "string") return val.trim();
  if (Array.isArray(val)) return val.map(cleanStrings);
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = cleanStrings(v);
    }
    return out;
  }
  return val;
}

function extractBalancedObject(src, startIdx) {
  let depth = 0;
  let inString = false;
  let stringChar = "";
  let escaped = false;

  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === stringChar) {
        inString = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      stringChar = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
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

function isLoginPageHtml(html) {
  return html.includes('name="Login"') && html.includes('name="Password"');
}

function extractStudentName(html) {
  const userMatch = html.match(/class="username"[^>]*>([^<]+)</i);
  return userMatch ? userMatch[1].trim() : "Студент СКФУ";
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&laquo;|&raquo;/gi, "")
    .replace(/\u00a0/g, " ");
}

function normalizeGroupCandidate(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    const keys = [
      "GroupName",
      "groupName",
      "AcademicGroup",
      "academicGroup",
      "Name",
      "name",
      "Title",
      "title",
      "Text",
      "text",
      "ShortName",
      "shortName",
      "Code",
      "code"
    ];
    for (const k of keys) {
      if (typeof val[k] === "string" && val[k].trim()) {
        return decodeHtmlEntities(val[k]).replace(/\s+/g, " ").trim();
      }
    }
    return "";
  }
  if (typeof val !== "string") return "";
  return decodeHtmlEntities(val).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function isValidGroupName(str, strict = false) {
  const s = String(str || "").trim();
  if (!s || s.length < 3 || s.length > 40) return false;
  if (/[<>{};@]/.test(s)) return false;
  if (s.split(/\s+/).length > 3) return false;
  if (!/[а-яёa-z]/i.test(s) || !/\d/.test(s)) return false;
  if (/(?:курс|семестр|учебн|подгрупп|п\/г|кафедр|факультет|институт|зач[её]т|экзамен|рейтинг|http|www|null|undefined|не\s+указан|очная|заочная|бакалавр|магистр|специалит)/i.test(s)) {
    return false;
  }
  if (strict) {
    return /^[а-яёa-z0-9.]{1,10}(?:(?:\s*[-–—/]\s*)[а-яёa-z0-9.]{1,10}){1,6}(?:\s*\([а-яёa-z0-9]{1,6}\))?$/i.test(s);
  }
  return /^[а-яёa-z0-9][а-яёa-z0-9\s\-–—/.()]{2,39}$/i.test(s);
}

function extractGroupFromObjectKeys(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  const lowerMap = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const kl = k.toLowerCase();
    if (!lowerMap.has(kl)) lowerMap.set(kl, v);
  }
  for (const key of GROUP_KEY_PRIORITY) {
    if (!lowerMap.has(key)) continue;
    const candidate = normalizeGroupCandidate(lowerMap.get(key));
    if (isValidGroupName(candidate, false)) return candidate;
  }
  return "";
}

function extractGroupFromViewModel(vm) {
  if (!vm || typeof vm !== "object") return "";

  const direct = extractGroupFromObjectKeys(vm);
  if (direct) return direct;

  const priorityContainers = [
    vm.specialities,
    vm.Specialities,
    vm.EducationDetails,
    vm.educationDetails,
    vm.student,
    vm.Student,
    vm.profile,
    vm.Profile,
    vm.user,
    vm.User,
    vm.Model,
    vm.model
  ];

  for (const container of priorityContainers) {
    if (!container) continue;
    if (Array.isArray(container)) {
      for (const item of container) {
        const found = extractGroupFromObjectKeys(item);
        if (found) return found;
      }
    } else if (typeof container === "object") {
      const found = extractGroupFromObjectKeys(container);
      if (found) return found;
    }
  }

  const visited = new WeakSet();
  const queue = [{ node: vm, depth: 0 }];
  visited.add(vm);

  while (queue.length > 0) {
    const { node, depth } = queue.shift();
    if (!node || typeof node !== "object" || depth > 7) continue;

    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === "object" && !visited.has(item)) {
          visited.add(item);
          queue.push({ node: item, depth: depth + 1 });
        }
      }
      continue;
    }

    if (depth > 0) {
      const found = extractGroupFromObjectKeys(node);
      if (found) return found;
    }

    for (const [k, v] of Object.entries(node)) {
      if (!v || typeof v !== "object") continue;
      if (SKIP_VM_KEYS.has(k.toLowerCase())) continue;
      if (!visited.has(v)) {
        visited.add(v);
        queue.push({ node: v, depth: depth + 1 });
      }
    }
  }

  return "";
}

function extractGroupFromHtml(html) {
  if (!html || typeof html !== "string") return "";

  const cleanedHtml = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  // 1. Ссылка на расписание группы (/schedule/group/...)
  const schedLinkRe = /<a[^>]+href=["'][^"']*\/schedule\/group\/[^"']*["'][^>]*>([^<]{3,60})<\/a>/gi;
  let m;
  while ((m = schedLinkRe.exec(cleanedHtml)) !== null) {
    const candidate = normalizeGroupCandidate(m[1]);
    if (isValidGroupName(candidate, true)) return candidate;
  }

  // 2. Пары тегов метка -> значение (<dt>Группа</dt><dd>...</dd>, <th>Академическая группа</th><td>...</td>)
  const labelTagRe = /<(?:dt|th|td|label|span|div|p|strong|b)[^>]*>([^<]{0,36})<\/(?:dt|th|td|label|span|div|p|strong|b)>\s*(?:<[^>]+>\s*)*([^<]{3,60})/gi;
  while ((m = labelTagRe.exec(cleanedHtml)) !== null) {
    const labelText = decodeHtmlEntities(m[1] || "").trim();
    if (!/(?:^|[\s;"'(])(?:академическая\s+|учебная\s+)?групп[аы]\s*:?$/i.test(labelText)) continue;
    const candidate = normalizeGroupCandidate(m[2]);
    if (isValidGroupName(candidate, true)) return candidate;
  }

  // 3. Встроенные подписи в видимом тексте ("Группа: ИНС-Б-О-26-2", "студент группы ИНС-Б-О-26-2")
  const visibleText = decodeHtmlEntities(cleanedHtml.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
  const inlineRe = /(?:^|[\s;,."'(])(?:академическая\s+|учебная\s+)?групп[аы]\s*(?::|—|–|-)?\s*([а-яёa-z0-9.]{1,10}(?:(?:\s*[-–—/]\s*)[а-яёa-z0-9.]{1,10}){1,6}(?:\s*\([а-яёa-z0-9]{1,6}\))?)/gi;
  while ((m = inlineRe.exec(visibleText)) !== null) {
    const candidate = normalizeGroupCandidate(m[1]);
    if (isValidGroupName(candidate, true)) return candidate;
  }

  // 4. Выбранный option внутри select, относящегося к группе
  const selectRe = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  while ((m = selectRe.exec(cleanedHtml)) !== null) {
    const attrs = m[1] || "";
    if (!/(?:name|id)=["'][^"']*group[^"']*["']/i.test(attrs) || EXCLUDED_HTML_GROUP_ATTR.test(attrs)) continue;
    const optMatch = m[2].match(/<option[^>]*\bselected\b[^>]*>([^<]{3,60})<\/option>/i);
    if (optMatch) {
      const candidate = normalizeGroupCandidate(optMatch[1]);
      if (isValidGroupName(candidate, true)) return candidate;
    }
  }

  // 5. Атрибуты data-group, data-bind и class/id с group (без служебных классов Bootstrap)
  const dataAttrRe = /\bdata-(?:student-?|academic-?)?group\s*=\s*["']([^"']{3,60})["']/gi;
  while ((m = dataAttrRe.exec(cleanedHtml)) !== null) {
    const candidate = normalizeGroupCandidate(m[1]);
    if (isValidGroupName(candidate, true)) return candidate;
  }

  const dataBindRe = /data-bind\s*=\s*["'][^"']*(?:AcademicGroup|GroupName|StudentGroup|StudyGroup|Group\.Name)[^"']*["'][^>]*>([^<]{3,60})</gi;
  while ((m = dataBindRe.exec(cleanedHtml)) !== null) {
    const candidate = normalizeGroupCandidate(m[1]);
    if (isValidGroupName(candidate, true)) return candidate;
  }

  const groupElRe = /<(?:span|div|p|strong|b|dd|td|a)\b([^>]*)>([^<]{3,60})<\/(?:span|div|p|strong|b|dd|td|a)>/gi;
  while ((m = groupElRe.exec(cleanedHtml)) !== null) {
    const attrs = m[1] || "";
    const classOrId = (attrs.match(/\b(?:class|id)=["']([^"']*)["']/gi) || []).join(" ");
    if (!classOrId || !/group/i.test(classOrId) || EXCLUDED_HTML_GROUP_ATTR.test(classOrId)) continue;
    const candidate = normalizeGroupCandidate(m[2]);
    if (isValidGroupName(candidate, true)) return candidate;
  }

  return "";
}

function extractStudentGroup(vm, html) {
  return extractGroupFromViewModel(vm) || extractGroupFromHtml(html) || "";
}

function extractGroupFromMyScheduleViewModel(vm) {
  if (!vm || typeof vm !== "object" || !Array.isArray(vm.weekdays)) {
    return { name: "", id: null };
  }

  const counts = new Map();
  for (const day of vm.weekdays) {
    if (!day || !Array.isArray(day.Lessons)) continue;
    for (const lesson of day.Lessons) {
      if (!lesson || !Array.isArray(lesson.Groups)) continue;
      for (const grp of lesson.Groups) {
        if (!grp || typeof grp !== "object") continue;
        const name = normalizeGroupCandidate(grp.Name ?? grp.name ?? "");
        const rawId = Number(grp.Id ?? grp.id);
        const id = Number.isInteger(rawId) && rawId > 0 ? rawId : null;
        if (!name || !id) continue;
        const key = `${id}__${name.toLowerCase()}`;
        const prev = counts.get(key);
        if (prev) {
          prev.count++;
        } else {
          counts.set(key, { name, id, count: 1 });
        }
      }
    }
  }

  let best = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }

  return best ? { name: best.name, id: best.id } : { name: "", id: null };
}

async function fetchGroupFromMySchedule(cookie) {
  if (!cookie) return { name: "", id: null };
  try {
    const res = await fetch(`${ECAMPUS_BASE}/schedule/my/student`, {
      headers: {
        "User-Agent": UA,
        "Cookie": cookie,
        "Referer": `${ECAMPUS_BASE}/studies`
      },
      redirect: "manual"
    });
    if (res.status !== 200) return { name: "", id: null };
    const html = await res.text();
    if (!html || isLoginPageHtml(html)) return { name: "", id: null };
    const vm = extractViewModelFromHtml(html);
    if (!vm) return { name: "", id: null };
    return extractGroupFromMyScheduleViewModel(cleanStrings(vm));
  } catch {
    return { name: "", id: null };
  }
}

async function fetchGroupFallbackFromDetails(cookie, refererPath = "/studies") {
  if (!cookie) return "";
  try {
    const res = await fetch(`${ECAMPUS_BASE}/details`, {
      headers: {
        "User-Agent": UA,
        "Cookie": cookie,
        "Referer": `${ECAMPUS_BASE}${refererPath}`
      },
      redirect: "manual"
    });
    if (res.status !== 200) return "";
    const html = await res.text();
    if (!html || isLoginPageHtml(html)) return "";
    const vm = extractViewModelFromHtml(html);
    return extractStudentGroup(vm ? cleanStrings(vm) : null, html);
  } catch {
    return "";
  }
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;

    try {
      // 1. Токен формы входа и капча
      if (pathname === "/auth/init") {
        const loginPageRes = await fetch(`${ECAMPUS_BASE}/Account/Login`, {
          headers: { "User-Agent": UA },
          redirect: "manual"
        });
        const html = await loginPageRes.text();
        let cookieStr = mergeCookies("", loginPageRes.headers);

        const tokenMatch = html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/i);
        const verificationToken = tokenMatch ? tokenMatch[1] : "";

        const captchaRes = await fetch(`${ECAMPUS_BASE}/Captcha/Captcha?t=${Date.now()}`, {
          headers: {
            "User-Agent": UA,
            "Cookie": cookieStr,
            "Referer": `${ECAMPUS_BASE}/Account/Login`
          }
        });
        cookieStr = mergeCookies(cookieStr, captchaRes.headers);
        const captchaBuf = await captchaRes.arrayBuffer();
        const captchaBase64 = `data:image/png;base64,${arrayBufferToBase64(captchaBuf)}`;

        return jsonResponse({
          ok: true,
          cookie: cookieStr,
          token: verificationToken,
          captcha: captchaBase64
        });
      }

      // 2. Авторизация с RememberMe=true
      if (pathname === "/auth/login" && request.method === "POST") {
        const body = await request.json();
        const { login, password, code, token, cookie } = body;

        const formData = new URLSearchParams();
        formData.append("__RequestVerificationToken", token || "");
        formData.append("Login", login || "");
        formData.append("Password", password || "");
        formData.append("Code", code || "");
        formData.append("RememberMe", "true");

        const loginRes = await fetch(`${ECAMPUS_BASE}/Account/Login`, {
          method: "POST",
          headers: {
            "User-Agent": UA,
            "Content-Type": "application/x-www-form-urlencoded",
            "Cookie": cookie || "",
            "Origin": ECAMPUS_BASE,
            "Referer": `${ECAMPUS_BASE}/Account/Login`
          },
          body: formData.toString(),
          redirect: "manual"
        });

        const updatedCookie = mergeCookies(cookie || "", loginRes.headers);

        if (loginRes.status === 302) {
          return jsonResponse({ ok: true, cookie: updatedCookie });
        }

        const respHtml = await loginRes.text();
        const errMatch = respHtml.match(/validation-summary-errors[^>]*>[\s\S]*?<li>([^<]+)<\/li>/i);
        const errorText = errMatch ? errMatch[1].trim() : "Неверный логин, пароль или код с картинки";

        return jsonResponse({ ok: false, error: errorText }, 401);
      }

      // 3. Данные страницы /studies
      if (pathname === "/api/studies") {
        const cookie = request.headers.get("X-Ecampus-Cookie") || "";
        if (!cookie) {
          return jsonResponse({ ok: false, error: "Требуется авторизация" }, 401);
        }

        const res = await fetch(`${ECAMPUS_BASE}/studies`, {
          headers: { "User-Agent": UA, "Cookie": cookie },
          redirect: "manual"
        });

        if (res.status === 302 || res.status === 401 || res.status === 403) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const html = await res.text();
        if (isLoginPageHtml(html)) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const vm = extractViewModelFromHtml(html);
        if (!vm) {
          return jsonResponse({ ok: false, error: "Требуется повторный вход" }, 401);
        }

        const cleanedVm = cleanStrings(vm);
        const mySchedGroup = await fetchGroupFromMySchedule(cookie);
        let studentGroup = mySchedGroup.name || extractStudentGroup(cleanedVm, html);
        const studentGroupId = mySchedGroup.id;
        if (!studentGroup) {
          studentGroup = await fetchGroupFallbackFromDetails(cookie, "/studies");
        }

        return jsonResponse({
          ok: true,
          studentName: extractStudentName(html),
          studentGroup,
          studentGroupId,
          viewModel: cleanedVm
        });
      }

      // 4. Дисциплины выбранного семестра (+ фолбэк на electives)
      if (pathname === "/api/courses" && request.method === "POST") {
        const cookie = request.headers.get("X-Ecampus-Cookie") || "";
        if (!cookie) {
          return jsonResponse({ ok: false, error: "Требуется авторизация" }, 401);
        }

        const reqData = await request.json();

        const res = await fetch(`${ECAMPUS_BASE}/studies/GetCourses`, {
          method: "POST",
          headers: {
            "User-Agent": UA,
            "Content-Type": "application/json; charset=utf-8",
            "Cookie": cookie,
            "Origin": ECAMPUS_BASE,
            "Referer": `${ECAMPUS_BASE}/studies`,
            "X-Requested-With": "XMLHttpRequest"
          },
          body: JSON.stringify({
            studentId: reqData.studentId,
            termId: reqData.termId
          }),
          redirect: "manual"
        });

        if (res.status === 302 || res.status === 401 || res.status === 403) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const rawText = await res.text();
        if (!res.ok) {
          return jsonResponse({ ok: false, error: `Ошибка портала (${res.status})` }, res.status);
        }
        if (!rawText || !rawText.trim()) {
          return jsonResponse({ ok: true, courses: [], electives: [] });
        }

        try {
          const parsed = JSON.parse(rawText);
          if (Array.isArray(parsed)) {
            return jsonResponse({ ok: true, courses: cleanStrings(parsed), electives: [] });
          }
          const courses = Array.isArray(parsed?.Courses) ? parsed.Courses : [];
          const electives = Array.isArray(parsed?.Electives) ? parsed.Electives : [];
          return jsonResponse({
            ok: true,
            courses: cleanStrings(courses),
            electives: cleanStrings(electives)
          });
        } catch {
          return jsonResponse({ ok: true, courses: [], electives: [] });
        }
      }

      // 5. Занятия, оценки и посещаемость по виду нагрузки
      if (pathname === "/api/lessons" && request.method === "POST") {
        const cookie = request.headers.get("X-Ecampus-Cookie") || "";
        if (!cookie) {
          return jsonResponse({ ok: false, error: "Требуется авторизация" }, 401);
        }

        const payload = await request.text();
        if (!payload || !payload.trim()) {
          return jsonResponse({ ok: true, lessons: [] });
        }

        const res = await fetch(`${ECAMPUS_BASE}/studies/GetLessons`, {
          method: "POST",
          headers: {
            "User-Agent": UA,
            "Content-Type": "application/json; charset=utf-8",
            "Cookie": cookie,
            "Origin": ECAMPUS_BASE,
            "Referer": `${ECAMPUS_BASE}/studies`,
            "X-Requested-With": "XMLHttpRequest"
          },
          body: payload,
          redirect: "manual"
        });

        if (res.status === 302 || res.status === 401 || res.status === 403) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const rawText = await res.text();
        if (!res.ok || !rawText || !rawText.trim()) {
          return jsonResponse({ ok: true, lessons: [] });
        }

        try {
          const data = JSON.parse(rawText);
          return jsonResponse({ ok: true, lessons: Array.isArray(data) ? cleanStrings(data) : [] });
        } catch {
          return jsonResponse({ ok: true, lessons: [] });
        }
      }

      // 6. Электронная зачётная книжка (/details/zachetka)
      if (pathname === "/api/zachetka" && request.method === "GET") {
        const cookie = request.headers.get("X-Ecampus-Cookie") || "";
        if (!cookie) {
          return jsonResponse({ ok: false, error: "Требуется авторизация" }, 401);
        }

        const res = await fetch(`${ECAMPUS_BASE}/details/zachetka`, {
          headers: {
            "User-Agent": UA,
            "Cookie": cookie,
            "Referer": `${ECAMPUS_BASE}/details`
          },
          redirect: "manual"
        });

        if (res.status === 302 || res.status === 401 || res.status === 403) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const html = await res.text();
        if (isLoginPageHtml(html)) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const vm = extractViewModelFromHtml(html);
        const cleanedVm = vm ? cleanStrings(vm) : null;
        const rawDetails = cleanedVm && Array.isArray(cleanedVm.EducationDetails) ? cleanedVm.EducationDetails : [];
        const mySchedGroup = await fetchGroupFromMySchedule(cookie);
        let studentGroup = mySchedGroup.name || extractStudentGroup(cleanedVm, html);
        const studentGroupId = mySchedGroup.id;
        if (!studentGroup) {
          studentGroup = await fetchGroupFallbackFromDetails(cookie, "/details/zachetka");
        }

        return jsonResponse({
          ok: true,
          studentName: extractStudentName(html),
          studentGroup,
          studentGroupId,
          educationDetails: rawDetails
        });
      }

      // 6b. Личное расписание студента (/schedule/my/student)
      if (pathname === "/api/my-schedule" && request.method === "GET") {
        const cookie = request.headers.get("X-Ecampus-Cookie") || "";
        if (!cookie) {
          return jsonResponse({ ok: false, error: "Требуется авторизация" }, 401);
        }

        const res = await fetch(`${ECAMPUS_BASE}/schedule/my/student`, {
          headers: {
            "User-Agent": UA,
            "Cookie": cookie,
            "Referer": `${ECAMPUS_BASE}/studies`
          },
          redirect: "manual"
        });

        if (res.status === 302 || res.status === 401 || res.status === 403) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const html = await res.text();
        if (isLoginPageHtml(html)) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const vm = extractViewModelFromHtml(html);
        if (!vm) {
          return jsonResponse({ ok: false, error: "Сессия истекла" }, 401);
        }

        const cleanedVm = cleanStrings(vm);
        const mySchedGroup = extractGroupFromMyScheduleViewModel(cleanedVm);

        return jsonResponse({
          ok: true,
          studentName: extractStudentName(html),
          studentGroup: mySchedGroup.name,
          studentGroupId: mySchedGroup.id,
          viewModel: cleanedVm
        });
      }

      // 7. Прокси для публичного расписания (/?url=https://ecampus.ncfu.ru/...)
      const targetUrl = url.searchParams.get("url");
      if (!targetUrl) {
        return new Response("Missing url param", { status: 400, headers: CORS_HEADERS });
      }

      let parsedTarget;
      try {
        parsedTarget = new URL(targetUrl);
      } catch {
        return new Response("Invalid url param", { status: 400, headers: CORS_HEADERS });
      }

      if (parsedTarget.protocol !== "https:" || parsedTarget.hostname !== "ecampus.ncfu.ru") {
        return new Response("Forbidden target host", { status: 403, headers: CORS_HEADERS });
      }

      const reqBody = (request.method !== "GET" && request.method !== "HEAD")
        ? await request.arrayBuffer()
        : undefined;

      const forwardHeaders = {
        "User-Agent": UA,
        "Origin": ECAMPUS_BASE,
        "Referer": `${ECAMPUS_BASE}/schedule`
      };

      const incomingCt = request.headers.get("Content-Type");
      if (incomingCt) forwardHeaders["Content-Type"] = incomingCt;
      else if (reqBody !== undefined) forwardHeaders["Content-Type"] = "application/json";

      const incomingXrw = request.headers.get("X-Requested-With");
      if (incomingXrw) forwardHeaders["X-Requested-With"] = incomingXrw;

      const incomingCookie = request.headers.get("X-Ecampus-Cookie");
      if (incomingCookie) forwardHeaders["Cookie"] = incomingCookie;

      const response = await fetch(parsedTarget.toString(), {
        method: request.method,
        headers: forwardHeaders,
        body: reqBody,
        redirect: "follow"
      });

      const respHeaders = new Headers(response.headers);
      Object.entries(CORS_HEADERS).forEach(([k, v]) => respHeaders.set(k, v));

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: respHeaders
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 500);
    }
  }
};
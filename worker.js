const ECAMPUS_BASE = "https://ecampus.ncfu.ru";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Ecampus-Cookie, X-Requested-With"
};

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

        return jsonResponse({
          ok: true,
          studentName: extractStudentName(html),
          viewModel: cleanStrings(vm)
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
        const rawDetails = vm && Array.isArray(vm.EducationDetails) ? vm.EducationDetails : [];

        return jsonResponse({
          ok: true,
          studentName: extractStudentName(html),
          educationDetails: cleanStrings(rawDetails)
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
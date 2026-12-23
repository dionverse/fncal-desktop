'use strict';

// Minimal CalDAV client tailored to FnCal: discovery, raw calendar-query,
// local recurrence expansion and whole-resource PUT/DELETE. Recurring instances
// are expanded locally because FnCal's server-side <C:expand> serializes
// all-day dates in UTC and shifts them one day back in UTC+8.

const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  normalizeCalendarColor, normalizeManualColor, extractComponents, parseICS,
  propOf, getValue, unescapeText, addDaysToKey, parseDateTimeValue,
} = require('./ics.cjs');

const APP_UA = 'FnCal-Desktop/0.2 (+local widget)';
const DAV_TIMEOUT_MS = 18000;
// Diagnostic counters for the single CalDAV transport. Read-only browsing of
// the local snapshot must leave these untouched; manual refresh and background
// task uploads advance them. Nothing here records URLs or credentials.
const transportStats = { requests: 0, byMethod: Object.create(null), lastRequestAt: 0 };

function getTransportStats() {
  return { requests: transportStats.requests, byMethod: { ...transportStats.byMethod }, lastRequestAt: transportStats.lastRequestAt };
}

function resetTransportStats() {
  transportStats.requests = 0;
  transportStats.byMethod = Object.create(null);
  transportStats.lastRequestAt = 0;
}

let vendorPromise = null;
function loadVendor() {
  if (!vendorPromise) {
    const dir = path.join(__dirname, 'vendor', 'ical');
    vendorPromise = Promise.all([
      import(pathToFileURL(path.join(dir, 'ics.js')).href),
      import(pathToFileURL(path.join(dir, 'recurrence.js')).href),
    ]).then(([ics, recurrence]) => ({ ics, recurrence }));
  }
  return vendorPromise;
}

class CalDavError extends Error {
  constructor(message, code = 'ERROR', status = 0) {
    super(message);
    this.name = 'CalDavError';
    this.code = code;
    this.status = status;
  }
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[ch]));
}

function decodeXmlEntities(value) {
  return String(value).replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (whole, entity) => {
    switch (entity.toLowerCase()) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        const n = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
        if (!Number.isFinite(n)) return whole;
        try { return String.fromCodePoint(n); } catch { return whole; }
      }
    }
  });
}

const PREFIX = '(?:[A-Za-z_][A-Za-z0-9_.-]*:)?';

function tagBlock(xml, localName) {
  const re = new RegExp(`<${PREFIX}${localName}\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}${localName}>`, 'i');
  const m = String(xml || '').match(re);
  return m ? m[1] : null;
}

function allTagBlocks(xml, localName) {
  const re = new RegExp(`<${PREFIX}${localName}\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}${localName}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(String(xml || '')))) out.push(m[1]);
  return out;
}

function firstHrefOf(block) {
  const inner = tagBlock(block, 'href');
  return inner === null ? null : decodeXmlEntities(inner.trim());
}

function normalizeServerUrl(input) {
  let value = String(input || '').trim();
  if (!value) throw new CalDavError('请填写 FnCal 地址', 'CONFIG');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
  let url;
  try { url = new URL(value); } catch { throw new CalDavError('FnCal 地址格式不正确，需要类似 https://nas.example.com:10086/', 'CONFIG'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new CalDavError('FnCal 地址只支持 http:// 或 https://', 'CONFIG');
  url.hash = '';
  url.search = '';
  url.username = '';
  url.password = '';
  return url.toString();
}

function basicAuthHeader(username, password) {
  return 'Basic ' + Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
}

function describeNetworkError(err) {
  const text = String(err && (err.message || err.code || err) || '');
  if (/certificate|self[- ]signed|unable to verify|CERT_|ERR_TLS|SELF_SIGNED/i.test(text)) {
    return new CalDavError('HTTPS 证书校验失败。可以给 NAS 配置受信任的证书，或在设置中开启“忽略证书校验（仅内网）”。', 'TLS');
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(text)) return new CalDavError('找不到这个服务器地址，请检查域名或网络（DNS 解析失败）。', 'NETWORK');
  if (/ECONNREFUSED/i.test(text)) return new CalDavError('服务器拒绝连接，请确认 FnCal 已运行、端口正确且已开放。', 'NETWORK');
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|timeout/i.test(text)) return new CalDavError('连接超时，请检查 NAS 是否在线以及地址和端口是否正确。', 'TIMEOUT');
  if (/ECONNRESET|socket hang up/i.test(text)) return new CalDavError('连接被服务器中断，请确认地址指向 FnCal 的 HTTPS/HTTP 端口（而不是反代后台）。', 'NETWORK');
  return new CalDavError('网络请求失败：' + text, 'NETWORK');
}

function statusError(status) {
  if (status === 401) return new CalDavError('用户名或密码不正确（HTTP 401）。', 'AUTH', status);
  if (status === 403) return new CalDavError('账号没有访问权限，或该功能被服务器禁止（HTTP 403）。', 'FORBIDDEN', status);
  if (status === 404) return new CalDavError('未找到 CalDAV 服务（HTTP 404）。请填写 FnCal 的访问根地址，例如 https://nas.example.com:10086/ 。', 'NOT_FOUND', status);
  if (status === 405) return new CalDavError('服务器不接受 CalDAV 请求（HTTP 405）。请确认填写的是 FnCal 地址，而不是其它服务。', 'PROTOCOL', status);
  if (status === 412) return new CalDavError('服务器上的数据已被其它设备修改，请先刷新后重试。', 'CONFLICT', status);
  if (status >= 500) return new CalDavError(`服务器暂时出错（HTTP ${status}），请稍后重试或查看 FnCal 日志。`, 'SERVER', status);
  return new CalDavError(`服务器返回异常状态（HTTP ${status}）。`, 'HTTP', status);
}

function writeStatusError(status) {
  if (status === 403) return new CalDavError('没有权限修改或删除该事项（可能是只读日历、外部订阅或该账号只读）。', 'FORBIDDEN', status);
  if (status === 400 || status === 422) return new CalDavError('服务器拒绝了事项内容，请检查标题、日期等输入后重试（HTTP ' + status + '）。', 'INVALID', status);
  if (status === 413) return new CalDavError('事项内容过大，服务器拒绝保存。', 'TOO_LARGE', status);
  if (status === 404) return new CalDavError('目标事项或日历不存在，可能已在其它设备删除，请刷新后重试。', 'NOT_FOUND', status);
  return statusError(status);
}

/**
 * Perform one HTTP(S) request. Redirects are followed manually so that PROPFIND
 * and REPORT are preserved. `insecure` only relaxes TLS verification for this
 * dedicated widget's own requests (self-signed NAS certificates on a LAN).
 */
function httpRequest(urlString, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  transportStats.requests += 1;
  transportStats.byMethod[method] = (transportStats.byMethod[method] || 0) + 1;
  transportStats.lastRequestAt = Date.now();
  const body = options.body === undefined || options.body === null ? null : Buffer.from(String(options.body), 'utf8');
  const timeoutMs = options.timeoutMs || DAV_TIMEOUT_MS;
  const insecure = Boolean(options.insecure);
  const redirectsLeft = options.redirectsLeft ?? 4;
  const headers = { 'User-Agent': APP_UA, ...(options.headers || {}) };
  if (body) {
    headers['Content-Length'] = String(body.length);
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/xml; charset=utf-8';
  }
  headers.Connection = 'close';

  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(urlString); } catch (e) { reject(new CalDavError('无效的 URL：' + urlString, 'CONFIG')); return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') { reject(new CalDavError('仅支持 HTTP/HTTPS 的 CalDAV 地址', 'CONFIG')); return; }
    const lib = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
    let req;
    try {
      req = lib.request(url, { method, headers, rejectUnauthorized: !insecure, timeout: timeoutMs }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 20 * 1024 * 1024) { req.destroy(new CalDavError('服务器响应过大', 'PROTOCOL')); return; }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode || 0;
          const location = res.headers.location;
          if ([301, 302, 303, 307, 308].includes(status) && location && redirectsLeft > 0) {
            const nextUrl = new URL(location, urlString).toString();
            const nextMethod = status === 303 || ((status === 301 || status === 302) && method === 'POST') ? 'GET' : method;
            const nextHeaders = { ...headers };
            if (new URL(nextUrl).origin !== url.origin) {
              delete nextHeaders.Authorization;
              delete nextHeaders.authorization;
            }
            if (nextMethod === 'GET') { delete nextHeaders['Content-Length']; delete nextHeaders['Content-Type']; }
            httpRequest(nextUrl, { method: nextMethod, headers: nextHeaders, body: nextMethod === 'GET' ? null : body, timeoutMs, insecure, redirectsLeft: redirectsLeft - 1 })
              .then((r) => finish(resolve, r), (e) => finish(reject, e));
            return;
          }
          finish(resolve, { status, headers: res.headers, text, url: urlString });
        });
        res.on('error', (err) => finish(reject, describeNetworkError(err)));
      });
    } catch (err) {
      finish(reject, describeNetworkError(err));
      return;
    }
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (err) => {
      if (err instanceof CalDavError) finish(reject, err);
      else finish(reject, describeNetworkError(err));
    });
    if (body) req.write(body);
    req.end();
  });
}

function authConfig(config) {
  const serverUrl = normalizeServerUrl(config.serverUrl);
  const username = String(config.username || '').trim();
  if (!username) throw new CalDavError('请填写 CalDAV 用户名', 'CONFIG');
  if (!config.password) throw new CalDavError('请填写 CalDAV 密码', 'CONFIG');
  return {
    serverUrl,
    username,
    password: String(config.password),
    insecure: Boolean(config.allowInsecure),
    timeoutMs: Number(config.timeoutMs) || DAV_TIMEOUT_MS,
  };
}

async function davRequest(auth, url, { method, depth, body }) {
  const headers = {
    Authorization: basicAuthHeader(auth.username, auth.password),
    Depth: depth === undefined ? '0' : String(depth),
    Accept: 'application/xml, text/xml, */*',
  };
  if (body) headers['Content-Type'] = 'application/xml; charset=utf-8';
  const res = await httpRequest(url, { method, headers, body, insecure: auth.insecure, timeoutMs: auth.timeoutMs });
  if (res.status !== 200 && res.status !== 207 && res.status !== 201 && res.status !== 204 && res.status !== 301 && res.status !== 302) {
    throw statusError(res.status);
  }
  return res;
}

function propfindBody(innerProps) {
  return `<?xml version="1.0" encoding="utf-8"?>\n<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:IC="http://apple.com/ns/ical/"><D:prop>${innerProps}</D:prop></D:propfind>`;
}

async function discoverCalendars(config, maybeOptions = {}) {
  const auth = authConfig({ ...config, ...maybeOptions });
  const base = auth.serverUrl;

  // 1. Current user principal.
  const principalRes = await davRequest(auth, base, {
    method: 'PROPFIND', depth: 0,
    body: propfindBody('<D:current-user-principal/><D:principal-URL/><D:displayname/><D:resourcetype/>'),
  });
  if (principalRes.status !== 207) {
    if (principalRes.status === 200) {
      // A plain 200 to PROPFIND is unusual; treat as wrong endpoint.
      throw new CalDavError('该地址没有返回 CalDAV 资源。请确认填写的是 FnCal 的根地址。', 'PROTOCOL');
    }
  }
  let principalHref = null;
  const principalBlock = allTagBlocks(principalRes.text, 'response')[0] || principalRes.text;
  for (const prop of ['current-user-principal', 'principal-URL']) {
    const propXml = tagBlock(principalBlock, prop);
    if (propXml) {
      principalHref = firstHrefOf(propXml);
      if (principalHref) break;
    }
  }
  if (!principalHref) {
    throw new CalDavError('服务器已响应，但没有找到 CalDAV 用户入口。请确认地址和端口指向 FnCal，并已开启 CalDAV。', 'PROTOCOL');
  }
  const principalUrl = new URL(principalHref, base).toString();

  // 2. Calendar home set on the principal.
  const homeRes = await davRequest(auth, principalUrl, {
    method: 'PROPFIND', depth: 0,
    body: propfindBody('<C:calendar-home-set/><D:displayname/>'),
  });
  const homeBlock = allTagBlocks(homeRes.text, 'response')[0] || homeRes.text;
  const homeSetXml = tagBlock(homeBlock, 'calendar-home-set');
  const homeHref = homeSetXml ? firstHrefOf(homeSetXml) : null;
  if (!homeHref) {
    throw new CalDavError('这个账号没有日历主目录（calendar-home-set）。请确认使用 FnCal 的 CalDAV 账号登录，而不是第三方账号。', 'PROTOCOL');
  }
  const homeUrl = new URL(homeHref, base).toString();

  // 3. Calendar collections under the home set.
  const homeListRes = await davRequest(auth, homeUrl, {
    method: 'PROPFIND', depth: 1,
    body: propfindBody('<D:resourcetype/><D:displayname/><C:supported-calendar-component-set/><D:getctag/><D:sync-token/><IC:calendar-color/><IC:calendar-order/><C:calendar-description/>'),
  });
  const responses = allTagBlocks(homeListRes.text, 'response');
  const calendars = [];
  let index = 0;
  for (const block of responses) {
    const hrefRaw = firstHrefOf(block);
    if (!hrefRaw) continue;
    const rtXml = tagBlock(block, 'resourcetype') || '';
    if (!new RegExp(`<${PREFIX}calendar\\b[^>]*>(?:<\\/${PREFIX}calendar>|\\s*\\/>)`, 'i').test(rtXml) && !new RegExp(`<${PREFIX}calendar\\b[^>]*\\/>`, 'i').test(rtXml)) continue;
    const nameRaw = tagBlock(block, 'displayname');
    const displayName = nameRaw ? decodeXmlEntities(nameRaw).trim() || '未命名日历' : '未命名日历';
    const colorRaw = tagBlock(block, 'calendar-color');
    const color = normalizeCalendarColor(colorRaw ? decodeXmlEntities(colorRaw).trim() : '');
    const orderRaw = tagBlock(block, 'calendar-order');
    const orderNum = orderRaw !== null ? Number(decodeXmlEntities(orderRaw).trim()) : NaN;
    const compSetXml = tagBlock(block, 'supported-calendar-component-set') || '';
    const comps = [...compSetXml.matchAll(new RegExp(`<${PREFIX}comp\\b[^>]*\\bname\\s*=\\s*["']([^"']+)["']`, 'gi'))].map((m) => m[1].toUpperCase());
    const components = comps.length ? [...new Set(comps)].filter((c) => c === 'VEVENT' || c === 'VTODO') : ['VEVENT'];
    const href = hrefRaw;
    let url;
    try { url = new URL(href, base).toString(); } catch { continue; }
    const descXml = tagBlock(block, 'calendar-description');
    calendars.push({
      id: String(href),
      href,
      url,
      displayName,
      color,
      order: Number.isFinite(orderNum) ? orderNum : 999 + index,
      components,
      description: descXml ? decodeXmlEntities(descXml).trim() : '',
    });
    index++;
  }
  calendars.sort((a, b) => a.order - b.order || a.displayName.localeCompare(b.displayName, 'zh-Hans-CN'));
  if (!calendars.length) {
    throw new CalDavError('已连接账号，但没有找到可用的日历或任务列表。', 'EMPTY');
  }
  return calendars;
}

function formatUtcCompact(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

async function reportCollection(auth, calendar, component, range) {
  // Always fetch the raw resource. FnCal's server-side <C:expand> formats
  // all-day starts in UTC and shifts them back one day in UTC+8; it also drops
  // fields. Expanding from the raw RRULE locally keeps dates/fields intact.
  // With no time-range at all FnCal returns every resource of the collection;
  // that is what the one-shot startup sync stores in the local cache.
  const rangeFilter = range
    ? `<C:time-range start="${formatUtcCompact(range.startMs)}" end="${formatUtcCompact(range.endMs)}"/>`
    : '';
  const body = `<?xml version="1.0" encoding="utf-8"?>\n<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="${component}">${rangeFilter}</C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`;
  const res = await davRequest(auth, calendar.url, { method: 'REPORT', depth: 1, body });
  if (res.status !== 207) {
    if (range && component === 'VTODO' && (res.status === 403 || res.status === 400)) return []; // calendar may not accept time-range on tasks
    throw new CalDavError(`读取“${calendar.displayName}”失败：收到 HTTP ${res.status}。`, 'REPORT', res.status);
  }
  const resources = [];
  for (const block of allTagBlocks(res.text, 'response')) {
    const hrefRaw = firstHrefOf(block) || '';
    let dataXml = tagBlock(block, 'calendar-data');
    if (!dataXml) continue;
    dataXml = dataXml.trim();
    const cdata = dataXml.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
    if (cdata) dataXml = cdata[1];
    else dataXml = decodeXmlEntities(dataXml);
    if (!dataXml.trim()) continue;
    const etagRaw = tagBlock(block, 'getetag');
    const etag = etagRaw ? decodeXmlEntities(etagRaw).trim() : '';
    let url;
    try { url = new URL(hrefRaw || calendar.href, calendar.url).toString(); } catch { continue; }
    resources.push({
      href: hrefRaw || calendar.href,
      url,
      etag,
      raw: dataXml.trim(),
      component,
      calendarId: calendar.id,
    });
  }
  return resources;
}

function localDateKey(ms) {
  const d = new Date(ms);
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function rawOverrideColor(rawEvents, recurrenceId, allDay) {
  for (const raw of rawEvents) {
    const ridProp = propOf(raw, 'RECURRENCE-ID');
    if (!ridProp) continue;
    const parsed = parseDateTimeValue(ridProp.value, ridProp.params);
    if (!parsed) continue;
    const matches = allDay
      ? localDateKey(parsed.ms) === localDateKey(recurrenceId)
      : Math.abs(parsed.ms - recurrenceId) < 1000;
    if (matches) {
      const manual = normalizeManualColor(getValue(raw, 'X-FNCAL-COLOR'));
      if (manual) return manual;
    }
  }
  return null;
}

function expandEventResource(resource, calendar, range, vendor) {
  if (!resource.raw.includes('BEGIN:VEVENT')) return [];
  const rawParsed = parseICS(resource.raw);
  const rawEvents = rawParsed.events || [];
  if (!rawEvents.length) return [];
  const rawMaster = rawEvents.find((r) => !propOf(r, 'RECURRENCE-ID')) || rawEvents[0];
  const uid = getValue(rawMaster, 'UID') || resource.href;
  const masterManual = normalizeManualColor(getValue(rawMaster, 'X-FNCAL-COLOR'));
  const categories = getValue(rawMaster, 'CATEGORIES')
    .split(/(?<!\\),/)
    .map((s) => unescapeText(s).trim())
    .filter(Boolean);

  let vendorEvents;
  try {
    vendorEvents = vendor.ics.parseICS(resource.raw);
  } catch (err) {
    if (process.env.FNCAL_WIDGET_DEBUG) console.warn('vendor ICS parse failed for', resource.href, err && err.message);
    return [];
  }
  // One CalDAV resource normally holds one UID (master + overrides). Filter
  // defensively in case an imported object groups multiple UIDs.
  let candidates = vendorEvents.filter((ev) => Number.isFinite(ev.start) && (ev.uid === uid || ev.uid === undefined));
  if (!candidates.length) candidates = vendorEvents.filter((ev) => Number.isFinite(ev.start));
  const out = [];
  for (const ev of candidates) {
    const isRecurring = Boolean(ev.recurrence);
    let occurrences;
    if (isRecurring) {
      occurrences = vendor.recurrence.expandOccurrences(ev, range.startMs, range.endMs);
    } else {
      occurrences = (ev.end > range.startMs && ev.start < range.endMs) ? [ev] : [];
    }
    for (const occ of occurrences) {
      if (!Number.isFinite(occ.start) || !Number.isFinite(occ.end)) continue;
      const allDay = Boolean(occ.allDay);
      const rid = isRecurring ? occ.recurrenceId : '';
      const overrideManual = isRecurring && occ.isException ? rawOverrideColor(rawEvents, occ.recurrenceId, allDay) : null;
      const manualColor = overrideManual || masterManual;
      const title = String(occ.title || ev.title || '').replace(/\r/g, '') || '（无标题日程）';
      out.push({
        id: `${calendar.id}|${uid}|${rid || ''}|${occ.start}`,
        kind: 'event',
        uid,
        calendarId: calendar.id,
        title,
        allDay,
        startMs: occ.start,
        endMs: occ.end,
        startDate: allDay ? localDateKey(occ.start) : null,
        endDateExclusive: allDay ? addDaysToKey(localDateKey(occ.end), 1) : null,
        startTimeKnown: !allDay,
        color: manualColor || calendar.color || normalizeCalendarColor(''),
        colorOverride: Boolean(manualColor),
        manualColor: manualColor || null,
        location: occ.location || '',
        notes: occ.description || '',
        categories,
        completed: false,
        recurringInstance: isRecurring,
        recurrenceRule: isRecurring,
        recurrenceIdMs: isRecurring ? occ.recurrenceId : null,
        seriesStartMs: ev.start,
        isException: Boolean(occ.isException),
        href: resource.href,
      });
    }
  }
  return out;
}

function expandTaskResource(resource, calendar) {
  if (!resource.raw.includes('BEGIN:VTODO')) return [];
  try {
    return extractComponents(resource.raw, calendar, resource.href).filter((item) => item.kind === 'task');
  } catch (err) {
    if (process.env.FNCAL_WIDGET_DEBUG) console.warn('task ICS parse failed for', resource.href, err && err.message);
    return [];
  }
}

async function fetchRange(config, range, maybeOptions = {}) {
  if (!range || !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs) || range.endMs <= range.startMs) {
    throw new CalDavError('同步时间范围无效', 'INTERNAL');
  }
  // Compatibility API: a ranged REPORT remains available for callers that only
  // need a window. The desktop widget uses fetchAll() for its one-shot full
  // snapshot and expandResources() locally afterwards.
  const auth = authConfig({ ...config, ...maybeOptions });
  const calendars = await discoverCalendars(config, maybeOptions);
  const jobs = [];
  for (const cal of calendars) {
    for (const comp of cal.components) jobs.push(reportCollection(auth, cal, comp, range));
  }
  const grouped = await Promise.all(jobs);
  const resources = grouped.flat();
  const items = await expandResources(resources, calendars, range);
  return { calendars, items, resources, fetchedAt: Date.now(), range: { startMs: range.startMs, endMs: range.endMs } };
}

// One-shot full sync: REPORT every collection without C:time-range, keep the
// raw VCALENDAR bodies. Month navigation expands these cached bodies locally.
async function fetchAll(config, maybeOptions = {}) {
  const auth = authConfig({ ...config, ...maybeOptions });
  const calendars = await discoverCalendars(config, maybeOptions);
  const jobs = [];
  for (const cal of calendars) {
    for (const comp of cal.components) jobs.push(reportCollection(auth, cal, comp, null));
  }
  const grouped = await Promise.all(jobs);
  const resources = grouped.flat();
  return { calendars, resources, fetchedAt: Date.now() };
}

async function expandResources(resources, calendars, range) {
  const vendor = await loadVendor();
  const byId = new Map();
  for (const resource of Array.isArray(resources) ? resources : []) {
    const calendar = calendars.find((c) => c.id === resource.calendarId);
    if (!calendar) continue;
    const items = resource.component === 'VEVENT'
      ? expandEventResource(resource, calendar, range, vendor)
      : expandTaskResource(resource, calendar);
    for (const item of items) {
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
  }
  const items = [...byId.values()];
  return items;
}

async function putResource(config, { url, raw, ifMatch, ifNoneMatch }, maybeOptions = {}) {
  const auth = authConfig({ ...config, ...maybeOptions });
  const headers = {
    Authorization: basicAuthHeader(auth.username, auth.password),
    'Content-Type': 'text/calendar; charset=utf-8',
    Accept: '*/*',
  };
  if (ifMatch) headers['If-Match'] = ifMatch;
  if (ifNoneMatch) headers['If-None-Match'] = '*';
  let res;
  try {
    res = await httpRequest(url, { method: 'PUT', headers, body: raw, insecure: auth.insecure, timeoutMs: auth.timeoutMs });
  } catch (err) {
    if (err instanceof CalDavError) throw err;
    throw describeNetworkError(err);
  }
  if (![200, 201, 204].includes(res.status)) throw writeStatusError(res.status);
  return { status: res.status, etag: res.headers.etag || res.headers.ETag || '' };
}

async function deleteResource(config, { url, ifMatch }, maybeOptions = {}) {
  const auth = authConfig({ ...config, ...maybeOptions });
  const headers = {
    Authorization: basicAuthHeader(auth.username, auth.password),
    Accept: '*/*',
  };
  if (ifMatch) headers['If-Match'] = ifMatch;
  let res;
  try {
    res = await httpRequest(url, { method: 'DELETE', headers, insecure: auth.insecure, timeoutMs: auth.timeoutMs });
  } catch (err) {
    if (err instanceof CalDavError) throw err;
    throw describeNetworkError(err);
  }
  if (![200, 202, 204].includes(res.status)) throw writeStatusError(res.status);
  return { status: res.status };
}

// Read one resource back for idempotency checks after a lost response or a
// version conflict. Never used while merely browsing months.
async function getResource(config, url, maybeOptions = {}) {
  const auth = authConfig({ ...config, ...maybeOptions });
  const headers = {
    Authorization: basicAuthHeader(auth.username, auth.password),
    Accept: 'text/calendar, */*',
  };
  let res;
  try {
    res = await httpRequest(url, { method: 'GET', headers, insecure: auth.insecure, timeoutMs: auth.timeoutMs });
  } catch (err) {
    if (err instanceof CalDavError) throw err;
    throw describeNetworkError(err);
  }
  if (res.status === 404) return { status: 404, etag: '', raw: '' };
  if (res.status !== 200) throw writeStatusError(res.status);
  return { status: 200, etag: res.headers.etag || res.headers.ETag || '', raw: String(res.body || res.text || '') };
}

// Lightweight check used by the settings dialog before saving.
async function testConnection(config, maybeOptions = {}) {
  const calendars = await discoverCalendars(config, maybeOptions);
  return { calendars };
}

module.exports = {
  CalDavError,
  normalizeServerUrl,
  normalizeCalendarColor,
  httpRequest,
  discoverCalendars,
  fetchRange,
  fetchAll,
  expandResources,
  putResource,
  deleteResource,
  getResource,
  testConnection,
  getTransportStats,
  resetTransportStats,
  loadVendor,
  formatUtcCompact,
  escapeXml,
  decodeXmlEntities,
  _internal: { tagBlock, allTagBlocks, firstHrefOf, reportCollection, authConfig, expandEventResource, expandTaskResource },
};

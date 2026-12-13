'use strict';

var https = require('https');
var querystring = require('querystring');
var zlib = require('zlib');
var origin = 'https://filmix.gg';
var cookieNames = ['FILMIXNET', 'minotaurs', 'x-a-key', 'alora', 'ishimura', 'dle_user_id', 'dle_password', 'dle_hash', 'remember_me'];
var cp1251 = 'ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—\u0098™љ›њќћџ' +
  '\u00a0ЎўЈ¤Ґ¦§Ё©Є«¬\u00ad®Ї°±Ііґµ¶·ё№є»јЅѕї' +
  'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя';

function decode(body, contentType) {
  var utf8 = body.toString('utf8');
  if (utf8.indexOf('\uFFFD') === -1 || !/charset\s*=\s*["']?(?:windows-1251|cp1251)\b/i.test(contentType || '')) { return utf8; }
  // Filmix serves both encodings, including UTF-8 bodies behind a legacy header.
  return body.toString('binary').replace(/[\x80-\xff]/g, function (character) { return cp1251.charAt(character.charCodeAt(0) - 128); });
}

function validCookie(cookie) {
  return cookie && typeof cookie.value === 'string' && cookie.value.length > 0 && cookie.value.length <= 2048 &&
    !/[\x00-\x20\x7f;,]/.test(cookie.value) && (cookie.expires === null ||
      (typeof cookie.expires === 'number' && isFinite(cookie.expires) && cookie.expires > Date.now()));
}

function cookieJar(input) {
  var jar = Object.create(null);
  cookieNames.forEach(function (name) {
    if (input && Object.prototype.hasOwnProperty.call(input, name) && validCookie(input[name])) {
      jar[name] = { value: input[name].value, expires: input[name].expires };
    }
  });
  return jar;
}

function updateCookies(jar, headers) {
  (headers || []).forEach(function (line) {
    var first = line.split(';', 1)[0];
    var equals = first.indexOf('=');
    var name = first.slice(0, equals);
    if (equals < 1 || cookieNames.indexOf(name) < 0) { return; }
    var path = /;\s*path=([^;]+)/i.exec(line);
    if (path && path[1].trim() !== '/') { return; }
    var domain = /;\s*domain=([^;]+)/i.exec(line);
    if (domain && !/^\.?filmix\.gg$/i.test(domain[1].trim())) { return; }
    var maxAge = /;\s*max-age=(-?\d+)(?:;|$)/i.exec(line);
    var expires = /;\s*expires=([^;]+)/i.exec(line);
    var entry = {
      value: first.slice(equals + 1),
      expires: maxAge ? Date.now() + Number(maxAge[1]) * 1000 : expires ? Date.parse(expires[1]) : null
    };
    if (validCookie(entry)) { jar[name] = entry; }
    else { delete jar[name]; }
  });
}

function authenticated(jar) {
  return !!(validCookie(jar.dle_user_id) && validCookie(jar.dle_password) && validCookie(jar.dle_hash));
}

function request(jar, route, fields, done, page, mode) {
  var body = fields ? querystring.stringify(fields) : null;
  var headers = {
    Accept: 'application/json, text/html, */*',
    'Accept-Language': 'ru-RU,ru;q=0.9',
    'User-Agent': 'Mozilla/5.0 (Linux; Web0S) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/38.0.2125.122 Safari/537.36',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: origin,
    Referer: origin + (page || '/'),
    'Accept-Encoding': 'gzip, deflate'
  };
  if (mode === 'document') {
    headers.Accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    delete headers['X-Requested-With'];
    delete headers.Origin;
    delete headers.Referer;
  }
  var cookies = cookieNames.filter(function (name) { return validCookie(jar[name]); }).map(function (name) { return name + '=' + jar[name].value; });
  if (cookies.length) { headers.Cookie = cookies.join('; '); }
  if (body !== null) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  var complete = false;
  var timer;
  function finish(error, status, content, location) {
    if (complete) { return; }
    complete = true;
    clearTimeout(timer);
    done(error, status, content, location);
  }
  var req = https.request({ hostname: 'filmix.gg', path: route, method: body === null ? 'GET' : 'POST', headers: headers }, function (res) {
    updateCookies(jar, res.headers['set-cookie']);
    var input = res;
    if (res.headers['content-encoding'] === 'gzip') { input = res.pipe(zlib.createGunzip()); }
    if (res.headers['content-encoding'] === 'deflate') { input = res.pipe(zlib.createInflate()); }
    var length = 0;
    var chunks = [];
    res.on('error', function (error) { finish(error); });
    input.on('error', function (error) { finish(error); });
    input.on('data', function (chunk) {
      length += chunk.length;
      if (length > 4000000) { finish(new Error('body_limit')); req.abort(); return; }
      chunks.push(chunk);
    });
    input.on('end', function () { finish(null, res.statusCode, decode(Buffer.concat(chunks), res.headers['content-type']), res.headers.location); });
  });
  req.on('error', function (error) { finish(error); });
  timer = setTimeout(function () { finish(new Error('timeout')); req.abort(); }, 11000);
  if (body === null) { req.end(); }
  else { req.end(body); }
}

module.exports = { request: request, cookieJar: cookieJar, authenticated: authenticated, updateCookies: updateCookies, decode: decode };

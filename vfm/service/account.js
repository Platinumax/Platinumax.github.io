'use strict';

function profileName(html, site) {
  var header = /<header\b[^>]*\bid=["']header["'][^>]*>/i.exec(html);
  if (!header) { return ''; }
  var menu = html.slice(header.index, header.index + 30000).split(/<\/header\s*>/i)[0];
  var link = /\bhref=["'](?:https:\/\/([a-z0-9.-]+))?\/profile\/([^/"'?#\s]{1,450})(?:\/|["'])/i.exec(menu);
  if (!link || (link[1] && link[1].toLowerCase() !== (site || 'filmix.gg'))) { return ''; }
  try {
    var name = decodeURIComponent(link[2]);
    return name.length <= 120 && !/[<>/\\\x00-\x20\x7f?#&]/.test(name) ? name : '';
  } catch (error) { return ''; }
}

function groupIn(html) {
  var group = /\b(?:var\s+)?dle_group\s*=\s*['"]?(\d{1,3})\b/.exec(html);
  return group ? Number(group[1]) : null;
}

function profile(html, site) {
  var viewer = /\bvar\s+user_data\s*=\s*\{([^{}]{1,2200})\}/.exec(html);
  var group = groupIn(html);
  if (!viewer || group === null || group === 5) { return null; }
  function flag(name) {
    var match = new RegExp('\\b' + name + '\\s*:\\s*([01])\\b').exec(viewer[1]);
    return match ? match[1] === '1' : null;
  }
  var pro = flag('is_user_pro');
  var plus = flag('is_user_pro_plus');
  var loyal = flag('is_user_loyal');
  if (pro === null || plus === null || loyal === null) { return null; }
  return { name: profileName(html, site), plan: loyal ? 'loyal' : plus ? 'pro_plus' : pro ? 'pro' : 'free', pro: pro, proPlus: plus, loyal: loyal };
}

profile.isGuest = function (html) { return groupIn(html) === 5; };
module.exports = profile;

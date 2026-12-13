'use strict';

var querystring = require('querystring');

function count(value) {
  return /^(?:0|[1-9]\d{0,8})$/.test(String(value)) ? Number(value) : null;
}

function fromPage(html, id) {
  var start = new RegExp('\\bid=["\']ratig-layer-' + id + '["\']').exec(html);
  if (!start) { return null; }
  var block = html.slice(start.index, start.index + 5000);
  var likes = /class=["'][^"']*\bratePos\b[^"']*["'][^>]*>\s*(\d+)\s*</i.exec(block);
  var dislikes = /class=["'][^"']*\brateNeg\b[^"']*["'][^>]*>\s*(\d+)\s*</i.exec(block);
  if (!likes || !dislikes || count(likes[1]) === null || count(dislikes[1]) === null) { return null; }
  var controls = block.slice(0, dislikes.index);
  var selected = 0;
  var icons = controls.match(/<i\b[^>]*\bclass=["'][^"']*["'][^>]*>/gi) || [];
  icons.forEach(function (icon) {
    var classes = /\bclass=["']([^"']+)["']/i.exec(icon)[1].split(/\s+/);
    if (classes.indexOf('active') === -1) { return; }
    if (classes.indexOf('positive') >= 0) { selected = 1; }
    if (classes.indexOf('negative') >= 0) { selected = -1; }
  });
  var skin = /\bdle_skin\s*=\s*["']([a-z0-9_-]{1,40})["']/i.exec(html);
  return { direction: selected, votes: { likes: Number(likes[1]), dislikes: Number(dislikes[1]),
    signed: Number(likes[1]) - Number(dislikes[1]) }, skin: skin && skin[1] };
}

function route(id, direction, skin) {
  return '/engine/ajax/rating.php?' + querystring.stringify({ go_rate: direction, news_id: id, skin: skin, module: 'showfull' });
}

function fromReply(body) {
  var data;
  try { data = JSON.parse(body); } catch (error) { return null; }
  if (!data || data.type !== 'success' || !data.error) { return null; }
  var likes = count(data.error.p_votes);
  var dislikes = count(data.error.n_votes);
  if (likes === null || dislikes === null) { return null; }
  var source = String(data.error.rate);
  return { likes: likes, dislikes: dislikes, signed: /^[+-]?\d{1,9}$/.test(source) ? Number(source) : likes - dislikes };
}

module.exports = { fromPage: fromPage, route: route, fromReply: fromReply };

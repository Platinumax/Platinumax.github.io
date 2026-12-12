'use strict';

var web = require('../service/catalog');
var transport = require('../service/transport');

function ratingBatch(send, options, done) {
  var page = options.page || 1;
  var year = options.year;
  var direction = options.direction;
  var route = web.selection({ category: 's0', page: page });
  if (!route || typeof year !== 'number' || year !== Math.floor(year) || year < 1902 ||
      year > new Date().getUTCFullYear() + 1 || !/^(asc|desc)$/.test(direction)) {
    done({ ok:false, code:'options', status:0 });
    return;
  }
  var target = route.route.replace(/^\/film\//, '/film/y' + year + '/');
  send(transport.cookieJar(), target, {
    dlenewssortby:'rating', dledirection:direction, set_new_sort:'dle_sort_cat', set_direction_sort:'dle_direction_cat'
  }, function (error, status, body) {
    if (error || status !== 200) {
      done({ ok:false, code:error ? 'network' : 'http', status:status || 0 }); return;
    }
    var batch = web.extract(body);
    if (!batch.cards) { done({ ok:false, code:'response', status:status }); return; }
    batch.ratings = ratings(batch.cards);
    done({ ok:true, status:status }, batch);
  }, target);
}

function ratings(html) {
  var output = [];
  var cards = html.match(/<article\b[^>]*>[\s\S]*?<\/article\s*>/gi) || [];
  cards.forEach(function (card) {
    var id = /\bdata-id=["'](\d{1,10})["']/i.exec(card);
    var signed = /<span[^>]*\bclass=["'][^"']*\bcount\b[^"']*["'][^>]*>\s*([+−-]?\d+)/i.exec(card);
    var likes = /<span[^>]*\bclass=["'][^"']*\bratePos\b[^"']*["'][^>]*>\s*(\d+)/i.exec(card);
    var dislikes = /<span[^>]*\bclass=["'][^"']*\brateNeg\b[^"']*["'][^>]*>\s*(\d+)/i.exec(card);
    if (id && signed && likes && dislikes) {
      output.push({ id:Number(id[1]), signed:Number(signed[1].replace('−','-')), likes:Number(likes[1]), dislikes:Number(dislikes[1]) });
    }
  });
  return output;
}

function translationFilters(send, selections, done) {
  if (!Array.isArray(selections) || !selections.length || selections.length > 24) {
    done({ ok:false, code:'options', status:0 }); return;
  }
  var fields = { type:'translation' };
  if (!selections.every(function (item) {
    if (!item || !/^(g|c|y|q|s)$/.test(item.group) || typeof item.id !== 'number' ||
        item.id !== Math.floor(item.id) || item.id < 1 || item.id > 99999 ||
        typeof item.label !== 'string' || !item.label.length || item.label.length > 120) { return false; }
    fields['fd[' + item.group + '][' + item.id + ']'] = item.label;
    return true;
  })) { done({ ok:false, code:'options', status:0 }); return; }
  send(transport.cookieJar(), '/api/v2/category-filters', fields, function (error, status, body) {
    if (error || status !== 200) { done({ ok:false, code:error ? 'network' : 'http', status:status || 0 }); return; }
    var data;
    try { data = JSON.parse(body); }
    catch (ignored) { done({ ok:false, code:'response', status:status }); return; }
    if (!data || Array.isArray(data) || typeof data !== 'object') { done({ ok:false, code:'response', status:status }); return; }
    var options = Object.keys(data).filter(function (key) {
      return /^f\d+$/.test(key) && typeof data[key] === 'string';
    }).map(function (key) { return { id:key,label:data[key] }; });
    done({ ok:true, status:status }, options);
  }, '/film/');
}

module.exports = { ratingBatch:ratingBatch, translationFilters:translationFilters };

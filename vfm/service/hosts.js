(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.VFMHosts = factory(); }
}(this, function () {
  'use strict';

  var builtIn = ['filmix.gg', 'filmix.moe', 'filmix.lat'];

  function normalize(value) {
    if (typeof value !== 'string' || value.length > 270) { return ''; }
    var host = value.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '');
    if (host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(host) ||
        /\.(?:localhost|local|internal|invalid|test|example|onion)$/.test(host)) { return ''; }
    return host;
  }

  function cardPath(value, selected, legacy) {
    var parsed = /^https:\/\/([a-z0-9.-]+)(\/(?:film|seria|mults|multser)\/[a-z0-9_/-]+\.html)(?:[?#].*)?$/i.exec(value);
    if (!parsed) { return ''; }
    var host = parsed[1].toLowerCase();
    return host === selected || builtIn.indexOf(host) >= 0 || (legacy && host === 'filmix.fm') ? parsed[2] : '';
  }

  return { builtIn: builtIn, normalize: normalize, cardPath: cardPath };
}));

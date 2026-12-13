'use strict';

var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

function create(directory, filename) {
  var location = path.join(directory, filename || 'filmix-session.json');

  function privatePath(filename, isDirectory) {
    var stat = fs.lstatSync(filename);
    return (isDirectory ? stat.isDirectory() : stat.isFile()) &&
      stat.uid === process.getuid() && (stat.mode & 63) === 0 && (isDirectory || stat.nlink === 1);
  }

  function removeFile(filename) {
    try { fs.unlinkSync(filename); return true; }
    catch (error) { return error.code === 'ENOENT'; }
  }

  return {
    read: function () {
      try {
        if (!privatePath(directory, true) || !privatePath(location, false) || fs.statSync(location).size > 16384) { return null; }
        return JSON.parse(fs.readFileSync(location, 'utf8'));
      } catch (error) { return null; }
    },
    write: function (cookies) {
      var temporary;
      try {
        try { fs.mkdirSync(directory, 448); }
        catch (error) { if (error.code !== 'EEXIST') { throw error; } }
        if (!privatePath(directory, true)) { return false; }
        temporary = path.join(directory, crypto.randomBytes(12).toString('hex'));
        fs.writeFileSync(temporary, JSON.stringify(cookies), { encoding: 'utf8', mode: 384, flag: 'wx' });
        if (!privatePath(temporary, false)) { return false; }
        fs.renameSync(temporary, location);
        temporary = null;
        return true;
      } catch (error) { return false; }
      finally { if (temporary) { removeFile(temporary); } }
    },
    remove: function () {
      try { if (!privatePath(directory, true)) { return false; } }
      catch (error) { return error.code === 'ENOENT'; }
      return removeFile(location);
    }
  };
}

module.exports = create;

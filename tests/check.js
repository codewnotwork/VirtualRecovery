// Checks the class link's files. No packages:  node tests/check.js
// The full check, that this is the newest game, runs in the private repo when both folders sit side by side.
const fs = require('fs'), path = require('path'), ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8'), game = read('index.html');
let bad = 0; const check = (ok, msg) => { if (!ok) { bad++; console.log('FAIL ' + msg); } };
const version = (game.match(/<title>Recovery Bench v([\d.]+)<\/title>/) || [])[1];
check(version, 'index.html has no version in its title.');
check(/^const LB_URL='https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec';$/m.test(game), 'index.html lost the class Sheet address in LB_URL. Without it, no scores or progress are saved. Use node build.js --site, which keeps it.');
check(game.trimEnd().endsWith('</html>'), 'index.html is cut off.');
for (const f of [...game.matchAll(/<link rel="(?:manifest|icon|apple-touch-icon)" href="([^"]+)"/g)].map(m => m[1]).concat('sw.js', '.nojekyll', ...JSON.parse(read('manifest.webmanifest')).icons.map(i => i.src))) check(fs.existsSync(path.join(ROOT, f)), `${f} is missing.`);
check(game.includes('rel="manifest"'), 'index.html has no manifest link, so Save for offline can\'t install. Use node build.js --site.');
console.log(bad ? `${bad} failed` : `ok   Recovery Bench ${version}`);
process.exit(bad ? 1 : 0);

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const iconsDir = path.join(dist, 'icons');

if (!fs.existsSync(dist)) {
  console.error('dist/ not found. Run expo export --platform web first.');
  process.exit(1);
}

fs.mkdirSync(iconsDir, { recursive: true });
fs.copyFileSync(path.join(root, 'public', 'manifest.json'), path.join(dist, 'manifest.json'));
const swSrc = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');
const buildId = String(Date.now());
fs.writeFileSync(path.join(dist, 'sw.js'), swSrc.replace('__BUILD_ID__', buildId), 'utf8');
if (fs.existsSync(path.join(root, 'public', '_redirects'))) {
  fs.copyFileSync(path.join(root, 'public', '_redirects'), path.join(dist, '_redirects'));
}
fs.copyFileSync(path.join(root, 'assets', 'logo-ph-192.png'), path.join(iconsDir, 'icon-192.png'));
fs.copyFileSync(path.join(root, 'assets', 'logo-ph-512.png'), path.join(iconsDir, 'icon-512.png'));

const indexPath = path.join(dist, 'index.html');
if (fs.existsSync(indexPath)) {
  let html = fs.readFileSync(indexPath, 'utf8');
  const pwaHead = `
    <link rel="manifest" href="/manifest.json" />
    <link rel="apple-touch-icon" href="/icons/icon-192.png" />
    <meta name="theme-color" content="#060913" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
    <meta name="apple-mobile-web-app-title" content="CM Tools AI" />
  `;
  if (!html.includes('rel="manifest"')) {
    html = html.replace('</head>', `${pwaHead}\n</head>`);
    fs.writeFileSync(indexPath, html, 'utf8');
  }
}

console.log('PWA assets & manifest injected into dist/ successfully.');

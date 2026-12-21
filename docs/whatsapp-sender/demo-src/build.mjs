// Builds docs/whatsapp-sender/demo.html from src.html: injects MailFlow's compiled stylesheet, the Outfit font, the Masai logo and lucide icons.
import fs from 'node:fs';
import path from 'node:path';

const root = 'C:/Users/abhis/code/mailflow';
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const cssDir = 'C:/Users/abhis/mailflow-live/.next/static/css';
const mediaDir = 'C:/Users/abhis/mailflow-live/.next/static/media';

let src = fs.readFileSync(path.join(here, 'src.html'), 'utf8');

// 1. the app's stylesheet (tokens, tailwind utilities, glass-nav, nav-pill, panel, btn-*, badge-*)
const cssFile = fs.readdirSync(cssDir).filter(f => f.endsWith('.css')).find(f => fs.readFileSync(path.join(cssDir, f), 'utf8').includes('.glass-nav'));
const css = fs.readFileSync(path.join(cssDir, cssFile), 'utf8');

// 2. Outfit, the latin file (one variable font for every weight)
const fontCss = fs.readdirSync(cssDir).map(f => fs.readFileSync(path.join(cssDir, f), 'utf8')).find(x => x.includes('__Outfit'));
const fontUrl = [...fontCss.matchAll(/@font-face\{[^}]*url\(([^)]*)\)[^}]*unicode-range:u\+00\?\?/g)][0][1];
const font = fs.readFileSync(path.join(mediaDir, path.basename(fontUrl))).toString('base64');

// 3. logos
const logo = f => fs.readFileSync(path.join(root, 'public/brand', f)).toString('base64');

// 4. lucide icons -> inner svg markup
const ICON_NAMES = ['search', 'moon', 'sun', 'bell', 'plus', 'download', 'upload', 'info', 'flask-conical', 'pencil', 'chevrons-left',
  'home', 'layout-dashboard', 'inbox', 'zap', 'reply', 'megaphone', 'pen-line', 'book-open', 'workflow', 'layers',
  'message-circle', 'list-checks', 'layout-template', 'settings-2', 'database', 'contact', 'mail-x', 'shield-check', 'heart-pulse', 'line-chart', 'bar-chart-3', 'history',
  'check-circle-2', 'send', 'gauge', 'settings', 'building-2', 'network', 'users', 'folder-kanban', 'mail', 'scroll-text', 'sliders-horizontal'];
const iconDir = path.join(root, 'node_modules/lucide-react/dist/esm/icons');
function iconNode(name, depth = 0) {
  const text = fs.readFileSync(path.join(iconDir, name + '.js'), 'utf8');
  const m = text.match(/createLucideIcon\("[^"]+",\s*(\[[\s\S]*?\])\);/);
  if (m) return new Function('return ' + m[1].replace(/key:\s*"[^"]*"/g, 'key:""'))();
  const re = text.match(/from ['"]\.\/([^'"]+)\.js['"]/);
  if (re && depth < 3) return iconNode(re[1], depth + 1);
  throw new Error('cannot read icon ' + name);
}
const attrs = o => Object.entries(o).filter(([k]) => k !== 'key').map(([k, v]) => `${k}="${v}"`).join(' ');
const icons = {};
for (const n of ICON_NAMES) icons[n] = iconNode(n).map(([tag, a]) => `<${tag} ${attrs(a)}/>`).join('');

src = src.replace('__FONT__', font)
  .replace('/*__CSS__*/', () => css)
  .replace('__LOGO_LIGHT__', logo('masai-logo.png'))
  .replace('__LOGO_DARK__', logo('masai-logo-dark.png'))
  .replace('__ICONS__', () => JSON.stringify(icons));

const out = path.join(root, 'docs/whatsapp-sender/demo.html');
fs.writeFileSync(out, src);
console.log('wrote', out, Math.round(src.length / 1024) + ' KB');

// 5. which class names the page uses that the app's stylesheet does not have?
const used = new Set();
for (const m of fs.readFileSync(path.join(here, 'src.html'), 'utf8').matchAll(/class="([^"]+)"/g)) m[1].split(/\s+/).forEach(t => t && !t.includes('${') && used.add(t));
for (const m of fs.readFileSync(path.join(here, 'src.html'), 'utf8').matchAll(/class="([^"]*)\$\{[^}]*\}([^"]*)"/g)) [m[1], m[2]].forEach(s => s.split(/\s+/).forEach(t => t && used.add(t)));
const esc = t => t.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
const demoCss = fs.readFileSync(path.join(here, 'src.html'), 'utf8').split('<style>')[3] || '';
const missing = [...used].filter(t => !css.includes('.' + esc(t)) && !demoCss.includes('.' + t));
console.log('classes not in the app stylesheet nor the demo block:', missing.join(' '));

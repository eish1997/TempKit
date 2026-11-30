import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2];
// Online 1.0.6 changes the ink document title; immutable approved offline packages stay unchanged.
const online = process.argv.includes('--online');
if (!output || !path.isAbsolute(output)) throw new Error('An absolute package output directory is required');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const definitions = {
  ink: {
    entry: 'ink.html',
    panel: {label: '画笔', icon: 'pencil', action: 'toggle', contextAction: 'clear'},
    actions: ['toggle', 'clear', 'color', 'width'],
    services: ['theme', 'ink-session'],
    shortcut: {action: 'ink', modifiers: 1, key: 87},
    files: ['ink.html', 'ink.css', 'ink.js', 'ink-colors.js', 'ink-geometry.js', 'ink-tools.css',
      'pencil-cursor.png', 'pencil-eraser-cursor.png', 'pencil-grip-cursor.png'],
  },
  notes: {
    entry: 'note.html',
    panel: {label: '便签', icon: 'sticky-note', action: 'overview', contextAction: 'create'},
    actions: ['overview', 'create', 'focus-recent'],
    services: ['theme', 'notes'],
    shortcut: {action: 'note', modifiers: 1, key: 83},
    files: ['note.html', 'note.css', 'note.js', 'note-appearance.css', 'note-appearance.js',
      'note-editor.bundle.js', 'note-editor.css', 'note-icons.js', 'notes-overview.js', 'board-notes.css', 'notes-panel.html', 'notes-panel.js', 'notes-panel.css'],
  },
};
// Paths in the package are flat. Dependencies used by the rich editor travel with it.
const licenses = path.join(desktop, 'ui/vendor/licenses');
const editorLicenses = fs.readdirSync(licenses).filter(name => name.endsWith('.txt') && !name.startsWith('arke')).sort();
const catalog = [];
fs.mkdirSync(output, {recursive: true});
for (const [id, {entry, files, panel, actions, services, shortcut}] of Object.entries(definitions)) {
  const paths = files.map(name => [name, path.join(desktop, 'ui', name)]);
  if (id === 'notes') {
    for (const name of editorLicenses) paths.push(['license-' + name, path.join(licenses, name)]);
  }
  const assets = paths.map(([name, source]) => ({name, bytes: fs.readFileSync(source)}));
  if(online && id==='ink'){
    const document=assets.find(asset=>asset.name==='ink.html');
    document.bytes=Buffer.from(document.bytes.toString('utf8').replace('<title>QuickGen ·','<title>TempKit ·'));
  }
  if (id === 'ink') {
    const source = assets.find(asset => asset.name === 'ink-colors.js');
    const context = {window: {}};
    vm.runInNewContext(source.bytes.toString('utf8'), context);
    const {palette, widths} = context.window.quickgenInkColors;
    const options = [
      ...palette.map(([value, label], index) => ({field:'color', value, label, key:String((index+1)%10)})),
      ...widths.map(([value, label]) => ({field:'width', value, label})),
    ];
    assets.push({name:'panel-options.json', bytes:Buffer.from(JSON.stringify(options))});
  }
  const metadata = {id, version: id === 'ink' ? (online?'1.0.6':'1.0.5') : '1.0.4', hostApi: 1, entry, contributions: {panel, actions, services, shortcut}};
  const bytes = Buffer.from(JSON.stringify({...metadata,
    files: assets.map(({name, bytes}) => ({name, data: bytes.toString('base64')})),
  }));
  const digest = hash(bytes);
  const filename = path.join(output, id + '-' + metadata.version + '-' + digest.slice(0, 12) + '.qgtool');
  if (!fs.existsSync(filename)) fs.writeFileSync(filename, bytes, {flag: 'wx'});
  if (hash(fs.readFileSync(filename)) !== digest) throw new Error('Existing package differs: ' + filename);
  catalog.push({...metadata, sha256: digest, files: Object.fromEntries(assets.map(
    ({name, bytes}) => [name, hash(bytes)]))});
}
const manifest = JSON.stringify(catalog, null, 2) + '\n';
const catalogPath = path.join(output, 'official-tools.json');
if (fs.existsSync(catalogPath)) {
  if (fs.readFileSync(catalogPath, 'utf8') !== manifest) throw new Error('Use a fresh output for a changed catalog');
} else {
  fs.writeFileSync(catalogPath, manifest, {flag: 'wx'});
}

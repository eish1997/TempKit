import { createHash } from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const cliArgs = process.argv.slice(2).filter(arg => arg !== '--online');
const target = cliArgs[0]?.startsWith('--tool=') ? cliArgs.shift().slice(7) : undefined;
const [output] = cliArgs;
if (cliArgs.length !== 1) throw new Error('Expected one absolute output directory');
if (!output || !path.isAbsolute(output)) throw new Error('An absolute package output directory is required');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const supported = ['ink', 'notes'];
if (target !== undefined && !supported.includes(target)) {
  throw new Error('Expected ink or notes as the package target');
}
// Paths in the package are flat. Dependencies used by the rich editor travel with it.
const licenses = path.join(desktop, 'ui/vendor/licenses');
const catalog = [];
fs.mkdirSync(output, {recursive: true});
for (const id of target === undefined ? supported : [target]) {
  const manifest = JSON.parse(fs.readFileSync(path.join(desktop, 'plugins', id, 'manifest.json'), 'utf8'));
  const {files, ...metadata} = manifest;
  if (metadata.id !== id) throw new Error('Plugin manifest identity mismatch');
  const paths = files.map(file => typeof file === 'string'
    ? [file, path.join(desktop, 'ui', file)]
    : [file.name, path.join(desktop, 'plugins', id, file.source)]);
  if (id === 'notes') {
    const editorLicenses = fs.readdirSync(licenses).filter(name => name.endsWith('.txt') && !name.startsWith('arke')).sort();
    for (const name of editorLicenses) paths.push(['license-' + name, path.join(licenses, name)]);
  }
  const assets = paths.map(([name, source]) => ({name, bytes: fs.readFileSync(source)}));
  if(id==='ink'){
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

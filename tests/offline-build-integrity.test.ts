import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {offlineBuild} from '../server/offline-build';

test('offline manifest hashes final on-disk bytes after late asset URL substitution',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'storybook-offline-build-'));await mkdir(join(dir,'assets'));
 const early='const worker="__LATE_ASSET_URL__";',final='const worker="./browser-worker-final.js";';
 const files:Record<string,string>={'index.html':'<script src="./assets/main.js"></script>','assets/main.js':final,'assets/style.css':'body{color:black}','manifest.webmanifest':'{}','app-icon.svg':'<svg/>','app-icon-192.png':'test192','app-icon-512.png':'test512'};
 for(const [name,body] of Object.entries(files))await writeFile(join(dir,name),body);
 const plugin=offlineBuild();assert.equal(typeof plugin.writeBundle,'function');
 await (plugin.writeBundle as Function).call({}, {dir},{'index.html':{type:'asset',source:files['index.html']},'assets/main.js':{type:'chunk',code:early},'assets/style.css':{type:'asset',source:files['assets/style.css']},'sw.js':{type:'asset',source:'placeholder'}});
 const sw=await readFile(join(dir,'sw.js'),'utf8'),manifest=JSON.parse(sw.match(/const INTEGRITY=(.*);/)![1]);
 const precacheFiles=JSON.parse(sw.match(/const FILES=(\[[^\]]+\])/)![1]);
 const version=sw.match(/VERSION="([^"]+)"/)![1];
 assert.ok(version.startsWith('v2-'),'cache version must be bumped to v2-*');
 assert.ok(precacheFiles.includes('./'),'precache must use ./ for root entry');
 assert.ok(!precacheFiles.includes('index.html'),'precache must not include index.html');
 assert.equal(manifest['assets/main.js'],createHash('sha256').update(final).digest('hex'));assert.notEqual(manifest['assets/main.js'],createHash('sha256').update(early).digest('hex'));assert.equal(manifest['sw.js'],undefined);
 for(const [name,hash] of Object.entries(manifest))assert.equal(createHash('sha256').update(await readFile(join(dir,name))).digest('hex'),hash);
});

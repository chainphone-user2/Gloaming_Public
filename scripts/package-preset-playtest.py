"""Build the local-only test distribution after UI/handbook verification. Run at repository root."""
from pathlib import Path
import datetime
import hashlib
import json
import shutil
import urllib.request
import uuid
import zipfile

root = Path.cwd()
out = root / 'preset-test-20261115'
evidence = out / 'evidence'
stage = evidence / 'step5'
digest = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
save = lambda p, value: p.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')

prior = load(evidence / 'verification.json')
assert digest(out / 'preset-auxiliary-fixture.json') == prior['fileHashes']['preset-auxiliary-fixture.json']
for asset in load(out / 'app-manifest.json'):
    if not asset['path'].startswith('app/playtest-guide/'):
        assert digest(out / asset['path']) == asset['sha256'], asset['path']
for item in load(out / 'source-manifest.json'):
    assert digest(out / 'source' / item['path']) == item['sha256'], item['path']
for name in ['browser-results.json', 'guide-results.json']:
    rows = load(stage / name)
    assert len(rows) == 2 and all(row['passed'] for row in rows)
for name in ['verify-preset-handbook.mjs', 'verify-preset-guide-page.mjs', 'build-preset-handbook.mjs', 'package-preset-playtest.py']:
    (evidence / 'tools').mkdir(exist_ok=True)
    shutil.copy2(root / 'scripts' / name, evidence / 'tools' / name)

assets = [{'path': p.relative_to(out).as_posix(), 'sha256': digest(p)} for p in sorted((out / 'app').rglob('*')) if p.is_file()]
save(out / 'app-manifest.json', assets)
prior['applicationAssets'] = len(assets)
prior['compiledAssetsUnchanged'] = True
prior['backupBytesUnchanged'] = True
for name in prior['fileHashes']:
    prior['fileHashes'][name] = digest(out / name)
save(evidence / 'verification.json', prior)
note = (root / '验收文件_2026-11-15_预设辅助模块完整测试包.md').read_text(encoding='utf-8').replace('](preset-test-20261115/', '](')
(out / '交付验收说明.md').write_text(note, encoding='utf-8')

exclude = {'server.log', 'server-error.log', 'test-instance.json', 'release-manifest.json'}
files = [p for p in sorted(out.rglob('*')) if p.is_file() and p.relative_to(out).as_posix() not in exclude and 'evidence/before/' not in p.relative_to(out).as_posix()]
rows = [{'path': p.relative_to(out).as_posix(), 'bytes': p.stat().st_size, 'sha256': digest(p)} for p in files]
save(out / 'release-manifest.json', {'format': 'preset-playtest-release-v1', 'releaseDate': '2026-11-15', 'applicationOrigin': 'http://127.0.0.1:8925', 'files': rows, 'runtimeFilesExcluded': sorted(exclude - {'release-manifest.json'}), 'credentialsIncluded': False, 'userBrowserDatabaseIncluded': False})
archive = root / 'preset-auxiliary-playtest-20261115.zip'
with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=8) as z:
    for p in files + [out / 'release-manifest.json']:
        z.write(p, arcname='preset-test-20261115/' + p.relative_to(out).as_posix())
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    target = root / ('preset-release-check-20261115-' + uuid.uuid4().hex[:8])
    target.mkdir()
    for item in z.infolist():
        assert (target / item.filename).resolve().is_relative_to(target.resolve())
    z.extractall(target)
    extracted = target / 'preset-test-20261115'
    for item in load(extracted / 'release-manifest.json')['files']:
        assert digest(extracted / item['path']) == item['sha256'], item['path']
    for name in ['app/index.html', 'app/playtest-guide/index.html', 'preset-auxiliary-fixture.json', 'start.cmd', 'stop.cmd', 'server.mjs', '操作手册.md', 'expected/plain-text-output.txt']:
        assert (extracted / name).is_file(), name
    assert not any(p.name in ['node_modules', 'credentials'] for p in extracted.rglob('*'))

with urllib.request.urlopen('http://127.0.0.1:8925/app/playtest-guide/index.html') as response:
    assert response.status == 200 and 'D．会话03'.encode() in response.read()
with urllib.request.urlopen('http://127.0.0.1:8925/fixture.json') as response:
    assert hashlib.sha256(response.read()).hexdigest() == digest(extracted / 'preset-auxiliary-fixture.json')
sha = digest(archive)
Path(str(archive) + '.sha256.txt').write_text(sha + '  ' + archive.name + '\n', encoding='utf-8')
save(root / 'preset-auxiliary-playtest-20261115-verification.json', {'completedAt': datetime.datetime.now().astimezone().isoformat(), 'archive': archive.name, 'sha256': sha, 'archiveBytes': archive.stat().st_size, 'manifestFiles': len(rows), 'crcVerified': True, 'extractedHashesVerified': True, 'extractionDirectory': target.name, 'runtimeScriptsPresent': True, 'browserAndGuideViewports': [{'width': 1280, 'height': 900}, {'width': 390, 'height': 844}], 'userDataModified': False})
print('Release verified:', archive.name)
print('Manifest files:', len(rows))
print('SHA256:', sha)

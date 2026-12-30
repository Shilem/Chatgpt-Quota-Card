import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as cp from 'node:child_process';
import { mkdtemp, mkdir, symlink, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock, validateBackup, sha256, asarIntegrityHash, inspectAsarBuffer, inspectAsarFile, patchAsarBuffer, assertUnchanged } from '../bin/patch-codex-quota-card.mjs';

const CORE = new URL('../bin/patch-codex-quota-card.mjs', import.meta.url);

test('检查和应用在读取 ASAR 前拒绝版本、构建号或 Bundle ID 不匹配', async () => {
  const { targetClient } = JSON.parse(await readFile(new URL('../release-manifest.json', import.meta.url), 'utf8'));
  const [major, minor, patch] = targetClient.version.split('.');
  const { root, app } = await fixture();
  try {
    for (const [version, build, bundle] of [
      [`${major}.${minor}.${Number(patch) - 1}`, targetClient.build, targetClient.bundleIdentifier],
      [`${major}.${minor}.${Number(patch) + 1}`, targetClient.build, targetClient.bundleIdentifier],
      [targetClient.version, String(Number(targetClient.build) + 1), targetClient.bundleIdentifier],
      [targetClient.version, targetClient.build, 'com.example.other'],
      [targetClient.version, targetClient.build, targetClient.bundleIdentifier],
    ]) {
      const plist = `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>${build}</string></dict></plist>`;
      await writeFile(join(app, 'Contents/Info.plist'), plist);
      for (const action of ['check', 'apply']) {
        const result = cp.spawnSync(process.execPath, [fileURLToPath(CORE), action, '--app', app, '--allow-updated-signature'], { encoding: 'utf8' });
        assert.equal(result.status, 1, result.stderr);
        if (bundle !== targetClient.bundleIdentifier) {
          assert.match(result.stderr, /Bundle ID com\.example\.other 不受支持/);
          assert.doesNotMatch(result.stderr, /ENOENT/);
        } else if (version !== targetClient.version || build !== targetClient.build) {
          assert.match(result.stderr, /客户端版本不匹配/);
          assert.ok(result.stderr.includes(`${version}（构建号 ${build}）`), result.stderr);
          assert.ok(result.stderr.includes(`${targetClient.version}（构建号 ${targetClient.build}）`), result.stderr);
          assert.doesNotMatch(result.stderr, /ENOENT/);
        } else {
          assert.match(result.stderr, /ENOENT.*(?:(?:app|webview)\.asar|Codex Framework)/);
        }
      }
      assert.equal(await readFile(join(app, 'Contents/Info.plist'), 'utf8'), plist);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function fixture() {
  const root = await mkdtemp('/private/tmp/quota-core-safety-');
  const app = join(root, 'Client (Test).app');
  await mkdir(join(app, 'Contents'), { recursive: true });
  await writeFile(join(app, 'Contents/Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Client</string></dict></plist>');
  return { root, app };
}
async function processGuard(processes, failure = false) {
  const context = vm.createContext({ process, Buffer, console });
  const module = new vm.SourceTextModule(await readFile(CORE, 'utf8') + '\nexport { assertAppNotRunning };', {
    context, identifier: CORE.href, initializeImportMeta: meta => { meta.url = CORE.href; },
  });
  await module.link(async specifier => {
    const ns = specifier === 'node:child_process' ? { ...cp, spawnSync(file, args, options) {
      if (file.endsWith('/ps')) return { status: failure ? 1 : 0, stdout: processes.map(p => `${p.pid} ${p.path}`).join('\n'), stderr: failure ? 'process table unavailable' : '' };
      if (file.endsWith('/pgrep')) {
        const pids = processes.filter(p => new RegExp(args[1]).test(p.path)).map(p => p.pid);
        return { status: failure ? 3 : pids.length ? 0 : 1, stdout: pids.join('\n'), stderr: failure ? 'process table unavailable' : '' };
      }
      return cp.spawnSync(file, args, options);
    } } : await import(new URL(specifier, CORE).href);
    return new vm.SyntheticModule(Object.keys(ns), function () { for (const key of Object.keys(ns)) this.setExport(key, ns[key]); }, { context });
  });
  await module.evaluate();
  return module.namespace.assertAppNotRunning;
}

test('同一客户端真实路径和符号链接共享互斥锁', async () => {
  const { root, app } = await fixture();
  let release, duplicate;
  try {
    const alias = join(root, 'alias.app'); await symlink(app, alias);
    release = await acquireLock(app, root);
    await assert.rejects(async () => { duplicate = await acquireLock(alias, root); }, /已有补丁进程/);
  } finally { if (duplicate) await duplicate(); if (release) await release(); await rm(root, { recursive: true, force: true }); }
});
test('运行检测覆盖括号路径与残留辅助进程，不误匹配相似路径', async () => {
  const { root, app } = await fixture();
  try {
    for (const path of [join(app, 'Contents/MacOS/Client'), join(app, 'Contents/Frameworks/Helper.app/Contents/MacOS/Helper')]) {
      const guard = await processGuard([{ pid: 123, path }]);
      assert.throws(() => guard(app), /Codex App 仍在运行/);
    }
    const guard = await processGuard([{ pid: 123, path: app + '.other/Contents/MacOS/Client' }]);
    assert.doesNotThrow(() => guard(app));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('无法读取进程表时拒绝继续', async () => {
  const { root, app } = await fixture();
  try { const guard = await processGuard([], true); assert.throws(() => guard(app)); }
  finally { await rm(root, { recursive: true, force: true }); }
});
test('流式源文件复查拒绝ASAR、plist或Framework变化和读取失败', async () => {
  const root = await mkdtemp('/private/tmp/quota-race-');
  try {
    const bytes = Buffer.from('original');
    const paths = ['app.asar', 'Info.plist', 'Framework'].map(name => join(root, name));
    for (const path of paths) await writeFile(path, bytes);
    const before = { asarPath: paths[0], actualHash: sha256(bytes), plistPath: paths[1], plist: bytes, fuses: { frameworkPath: paths[2], frameworkBytes: bytes } };
    await assertUnchanged(before);
    for (const path of paths) {
      await writeFile(path, 'changed');
      await assert.rejects(assertUnchanged(before), /竞态覆盖/);
      await writeFile(path, bytes);
    }
    await rm(paths[2]); await assert.rejects(assertUnchanged(before), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

function fixtureAsar({ invalidHook = false } = {}) {
  const text = 'import{v as monthly}from"./crseajay.js";function managedPlan(p){return p!=null&&managed.includes(p)}var managed;function init(){managed=[`business`,`enterprise`,`enterprise_cbp_usage_based`,`edu`,`hc`]}function card(p){void`codex-quota-card-patch:v7`;let{data:r}=dataHook(atom),d=r===void 0?null:r,b=entries(d).find(x=>x.limitName==null),w=buckets({entry:b,keyPrefix:`sidebar-quota-card`});return(0,j.jsx)(`div`,{className:merge(`w-full`,p.className)})' + ' '.repeat(5000) + '}function gate(p){let{authMethod:a}=auth();return(0,j.jsx)(card,{className:p.className})}function sidebar(){return(0,j.jsx)(gate,{},`usage-alert`)}';
  const bytes = Buffer.from(invalidHook ? text.replace('dataHook(atom)', 'unrecognizedHook(atom,extra)') : text);
  const blockSize = 1024, blocks = [];
  for (let i = 0; i < bytes.length; i += blockSize) blocks.push(sha256(bytes.subarray(i, i + blockSize)));
  const header = Buffer.from(JSON.stringify({ files: { 'card.js': { size: bytes.length, offset: '0', integrity: { algorithm: 'SHA256', hash: sha256(bytes), blockSize, blocks } } } }));
  const prefix = Buffer.alloc(16); prefix.writeUInt32LE(4); prefix.writeUInt32LE(8 + header.length, 4); prefix.writeUInt32LE(header.length, 12);
  return Buffer.concat([prefix, header, bytes]);
}
test('按需读取与内存检查一致，补丁不改变原始快照且重写完整性有效', async () => {
  const root = await mkdtemp('/private/tmp/quota-asar-read-');
  try {
    const original = fixtureAsar(), hash = sha256(original), path = join(root, 'app.asar');
    const patched = patchAsarBuffer(original, { rewriteIntegrity: true });
    assert.equal(sha256(original), hash);
    assert.notEqual(sha256(patched.buffer), hash);
    assert.equal(patched.buffer.length, original.length);
    assert.equal(patched.integrity.after.valid, true);
    const corrupted = Buffer.from(patched.buffer); corrupted[corrupted.length - 5] = 120;
    for (const bytes of [original, patched.buffer, corrupted]) {
      await writeFile(path, bytes);
      const streamed = await inspectAsarFile(path);
      assert.equal(streamed.actualHash, sha256(bytes));
      assert.equal(streamed.actualIntegrityHash, asarIntegrityHash(bytes));
      try { assert.deepEqual(streamed.structure, inspectAsarBuffer(bytes)); }
      catch (error) { if (error.code === 'ERR_ASSERTION') throw error; assert.equal(streamed.structureError, error.message); }
    }
    await writeFile(path, original.subarray(0, 12));
    await assert.rejects(inspectAsarFile(path), /越界/);
    const invalid = Buffer.from(original); invalid.writeUInt32LE(0xffffffff, 4);
    await writeFile(path, invalid); await assert.rejects(inspectAsarFile(path), /越界/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('结构不兼容仍保留真实目标哈希诊断，且禁止补丁写入', async () => {
  const root = await mkdtemp('/private/tmp/quota-asar-invalid-');
  try {
    const bytes = fixtureAsar({ invalidHook: true }), path = join(root, 'app.asar');
    await writeFile(path, bytes);
    const streamed = await inspectAsarFile(path);
    assert.match(streamed.structureError, /额度状态 Hook/);
    assert.equal(streamed.structure, undefined);
    assert.equal(streamed.entryDiagnostic.file.path, 'card.js');
    assert.equal(streamed.entryDiagnostic.entryIntegrity.valid, true);
    assert.throws(() => inspectAsarBuffer(bytes), error => {
      assert.deepEqual(error.entryDiagnostic, streamed.entryDiagnostic);
      return /额度状态 Hook/.test(error.message);
    });
    assert.throws(() => patchAsarBuffer(bytes, { rewriteIntegrity: true }), /额度状态 Hook/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('旧v2备份从已校验plist取得build，跨build或清单build矛盾必须拒绝', async () => {
  const root = await mkdtemp('/private/tmp/quota-backup-build-');
  try {
    const asar = fixtureAsar(), bundleIdentifier = 'com.openai.codex', version = '26.1.1';
    const plist = Buffer.from(`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundleIdentifier}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleVersion</key><string>42</string><key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict><key>hash</key><string>${asarIntegrityHash(asar)}</string></dict></dict></dict></plist>`);
    const manifest = { manifestVersion: 2, tool: 'codex-quota-card-patcher', bundleIdentifier, version, targetPath: 'Contents/Resources/app.asar', asar: { file: 'app.asar', size: asar.length, sha256: sha256(asar) }, plist: { file: 'Info.plist', size: plist.length, sha256: sha256(plist) } };
    await writeFile(join(root, 'app.asar'), asar); await writeFile(join(root, 'Info.plist'), plist);
    await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest));
    await validateBackup(root, { bundleIdentifier, version, build: '42' });
    await assert.rejects(validateBackup(root, { bundleIdentifier, version, build: '43' }), /构建号/);
    await assert.rejects(validateBackup(root, { bundleIdentifier, version }), /构建号/);
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ ...manifest, build: '43' }));
    await assert.rejects(validateBackup(root, { bundleIdentifier, version, build: '42' }), /构建号/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

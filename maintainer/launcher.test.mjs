import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = new URL('../', import.meta.url);
const source = await readFile(new URL('应用企业月额度卡片.command', ROOT), 'utf8');
const common = await readFile(new URL('bin/launcher-common.zsh', ROOT), 'utf8');
const restoreSource = await readFile(new URL('恢复额度卡片备份.command', ROOT), 'utf8');
for (const scenario of [
  { name: '取消备份选择', input: 'q\n', calls: [], code: 0 },
  { name: '取消恢复确认', input: '1\nn\n', calls: ['validate-backup'], code: 0 },
  { name: '备份不匹配禁止恢复', input: '1\ny\n', invalid: 1, calls: ['validate-backup'], code: 1 },
  { name: '有效备份确认后恢复', input: '1\ny\n', calls: ['validate-backup', 'restore'], code: 0 },
  { name: '恢复失败保持错误码', input: '1\ny\n', restore: 7, calls: ['validate-backup', 'restore'], code: 7 },
]) {
  test(scenario.name, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-restore-launcher-'));
    try {
      await mkdir(join(dir, 'bin'));
      await mkdir(join(dir, 'backups', 'fixture'), { recursive: true });
      for (const file of ['manifest.json', 'app.asar', 'Info.plist']) await writeFile(join(dir, 'backups', 'fixture', file), 'fixture');
      await writeFile(join(dir, 'restore.command'), restoreSource);
      await writeFile(join(dir, 'bin/launcher-common.zsh'), `
initialize_launcher() {
  style_bold='' style_reset='' style_green='' style_yellow='' style_red='' style_dim='' style_blue=''
  release_version=test app_path='/Applications/Test Client.app' node_path=mock_node
}
print_banner() {}
validate_runtime() {}
verify_release_integrity() {}
print_backup_storage() {}
pause_before_close() {}
launcher_error() { echo "$1"; exit 1; }
mock_node() {
  echo "$2" >> "$CALL_LOG"
  [[ "$3" == --app && "$4" == "$app_path" && "$5" == --backup && "$6" == "$backup_dir/fixture" ]] || return 9
  if [[ "$2" == validate-backup ]]; then return $INVALID; fi
  [[ "$2" == restore ]] || return 9
  return $RESTORE_EXIT
}
`);
      const log = join(dir, 'calls');
      await writeFile(log, '');
      const result = spawnSync('/bin/zsh', [join(dir, 'restore.command')], { encoding: 'utf8', input: scenario.input, timeout: 10000, env: { ...process.env, CALL_LOG: log, INVALID: String(scenario.invalid ?? 0), RESTORE_EXIT: String(scenario.restore ?? 0) } });
      assert.equal(result.status, scenario.code, result.stdout + result.stderr);
      assert.deepEqual((await readFile(log, 'utf8')).split('\n').filter(Boolean), scenario.calls);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}
for (const mode of ['success', 'denied', 'remaining', 'ps-error', 'empty']) {
  test(`强杀目标范围及退出复查：${mode}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-force-test-'));
    try {
      await writeFile(join(dir, 'common.zsh'), common.replace('/bin/ps', 'mock_ps'));
      const result = spawnSync('/bin/zsh', ['-c', `
source "$TEST_DIR/common.zsh"
app_path='/Applications/Test Client.app'
mock_ps() {
  [[ "$MODE" == ps-error ]] && return 1
  print -r -- "$EUID 98 /Applications/Test Client.app.other/Contents/MacOS/Codex"
  print -r -- "$EUID 97 /Applications/Other.app/Contents/MacOS/Codex"
  print -r -- "$EUID 96 /usr/bin/echo /Applications/Test Client.app/Contents/MacOS/Codex"
  print -r -- "$((EUID + 1)) 95 /Applications/Test Client.app/Contents/MacOS/Codex"
  if [[ "$MODE" != empty && ! -f "$TEST_DIR/gone" ]]; then
    print -r -- "$EUID 42 /Applications/Test Client.app/Contents/MacOS/Codex"
    print -r -- "$EUID 43 /Applications/Test Client.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper"
  fi
}
kill() {
  print -r -- "$*" >> "$TEST_DIR/killed"
  [[ "$MODE" == denied ]] && return 1
  [[ "$MODE" == success && "$3" == 43 ]] && touch "$TEST_DIR/gone"
  return 0
}
sleep() {}
force_quit_target_client
`], { encoding: 'utf8', timeout: 5000, env: { ...process.env, TEST_DIR: dir, MODE: mode } });
      assert.equal(result.status, ['success', 'empty'].includes(mode) ? 0 : 1, result.stdout + result.stderr);
      const killed = await readFile(join(dir, 'killed'), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
      assert.equal(killed, ['ps-error', 'empty'].includes(mode) ? '' : mode === 'denied' ? '-KILL -- 42\n' : '-KILL -- 42\n-KILL -- 43\n');
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}
for (const scenario of [
  { name: '正常退出返回成功但有残留时强杀', input: 'y\n', remaining: '42', calls: ['check', 'quit', 'force', 'apply', 'open'], code: 0 },
  { name: '正常退出后残留强杀失败禁止应用', input: 'y\n', remaining: '42', force: 1, calls: ['check', 'quit', 'force'], code: 1 },
  { name: '退出后进程查询失败禁止应用', input: 'y\n', inspect: 1, calls: ['check', 'quit'], code: 1 },
  { name: '确认退出后应用并重新打开同一客户端', input: 'y\n', calls: ['check', 'quit', 'apply', 'open'], code: 0 },
  { name: '旧补丁升级', status: 'upgrade-ready', input: 'yes\n', calls: ['check', 'quit', 'apply', 'open'], code: 0 },
  { name: '重新打开失败保留应用成功提示和启动退出码', input: 'y\n', open: 8, calls: ['check', 'quit', 'apply', 'open'], code: 8, output: /补丁已应用，但未能重新打开/ },
  { name: '拒绝退出', input: 'n\n', calls: ['check'], code: 0 },
  { name: '默认取消', input: '\n', calls: ['check'], code: 0 },
  { name: '输入结束取消', input: '', calls: ['check'], code: 1 },
  { name: '退出失败强杀后应用', input: 'y\n', quit: 1, calls: ['check', 'quit', 'force', 'apply', 'open'], code: 0 },
  { name: '强杀失败不应用', input: 'y\n', quit: 1, force: 1, calls: ['check', 'quit', 'force'], code: 1 },
  { name: '兼容失败不退出', check: 1, calls: ['check'], code: 1 },
  { name: '已安装不退出', status: 'already-patched', calls: ['check'], code: 0 },
  { name: '未知状态不退出', status: 'unknown', calls: ['check'], code: 1 },
  { name: '补丁错误保留', input: 'y\n', apply: 7, calls: ['check', 'quit', 'apply'], code: 7 },
]) {
  test(scenario.name, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-launcher-'));
    try {
      await mkdir(join(dir, 'bin'));
      await writeFile(join(dir, 'apply.command'), source.replace('/usr/bin/osascript', 'mock_quit').replace('/usr/bin/open', 'mock_open'));
      await writeFile(join(dir, 'bin/launcher-common.zsh'), `
initialize_launcher() {
  style_bold='' style_reset='' style_green='' style_yellow='' style_red='' style_dim=''
  release_version=test node_version=test app_path='/Applications/Test Client.app' node_path=mock_node
}
print_banner() {}
validate_runtime() {}
verify_release_integrity() {}
print_backup_storage() {}
pause_before_close() {}
launcher_error() { echo "$1"; exit 1; }
inspect_target_client_pids() { print -r -- "$REMAINING"; return $INSPECT_EXIT; }
force_quit_target_client() { echo force >> "$CALL_LOG"; return $FORCE_EXIT; }
mock_node() {
  if [[ "$1" == --input-type=module ]]; then
    "$REAL_NODE" "$@"
    return $?
  fi
  echo "$2" >> "$CALL_LOG"
  if [[ "$2" == check ]]; then
    echo "状态: $CHECK_STATUS"
    return $CHECK_EXIT
  fi
  return $APPLY_EXIT
}
mock_quit() {
  [[ "$2" == '/Applications/Test Client.app' ]] || return 9
  /bin/cat > /dev/null
  echo quit >> "$CALL_LOG"
  return $QUIT_EXIT
}
mock_open() {
  [[ "$#" == 2 && "$1" == -a && "$2" == '/Applications/Test Client.app' ]] || return 9
  echo open >> "$CALL_LOG"
  return $OPEN_EXIT
}
`);
      const log = join(dir, 'calls');
      const result = spawnSync('/bin/zsh', [join(dir, 'apply.command')], {
        encoding: 'utf8', input: scenario.input ?? '', timeout: 10000,
        env: { ...process.env, REAL_NODE: process.execPath, CALL_LOG: log,
          REMAINING: scenario.remaining ?? '', INSPECT_EXIT: String(scenario.inspect ?? 0),
          CHECK_STATUS: scenario.status ?? 'ready', CHECK_EXIT: String(scenario.check ?? 0),
          QUIT_EXIT: String(scenario.quit ?? 0), FORCE_EXIT: String(scenario.force ?? 0), APPLY_EXIT: String(scenario.apply ?? 0),
          OPEN_EXIT: String(scenario.open ?? 0) },
      });
      assert.equal(result.status, scenario.code, result.stdout + result.stderr);
      assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), scenario.calls);
      if (scenario.output) assert.match(result.stdout, scenario.output);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}

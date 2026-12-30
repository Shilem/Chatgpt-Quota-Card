#!/bin/zsh

set -u

project_dir="${0:A:h}"
backup_dir="$project_dir/backups"

cd "$project_dir"
source "$project_dir/bin/launcher-common.zsh"
initialize_launcher

print_banner "Codex 侧边栏额度卡片 · $release_version"
echo
printf "%s功能介绍%s\n" "$style_bold" "$style_reset"
printf "  %s✓%s 原生企业类别账户：展示 Monthly 剩余额度和本月用量，不限邮箱域名\n" "$style_green" "$style_reset"
printf "  %s✓%s 其他账户：展示 5h、Weekly 剩余额度及重置时间\n" "$style_green" "$style_reset"
printf "  %s✓%s 仅显示文字信息，不显示进度条\n" "$style_green" "$style_reset"
printf "  %s✓%s 执行前自动检查，写入前备份，失败时自动回滚\n" "$style_green" "$style_reset"
echo
printf "%s%s风险说明%s\n" "$style_bold" "$style_yellow" "$style_reset"
printf "  %s!%s 本工具会修改 /Applications/ChatGPT.app，不是官方扩展。\n" "$style_yellow" "$style_reset"
printf "  %s!%s 修改后使用本机签名，macOS 可能弹出钥匙串授权。\n" "$style_yellow" "$style_reset"
printf "  %s!%s 客户端更新可能覆盖补丁，需要重新检查和应用。\n" "$style_yellow" "$style_reset"
printf "  %s!%s 本工具补丁后的客户端自动升级时，旧签名链可能失效；只在挂载语义、完整性与签名结构均通过后重新签名。\n" "$style_yellow" "$style_reset"
printf "  %s!%s 备份不能恢复 OpenAI 官方签名；恢复官方状态需重新安装客户端。\n" "$style_yellow" "$style_reset"
printf "  %s!%s 确认后先正常退出，失败时强制结束目标客户端；未保存内容可能丢失，请先保存工作。\n" "$style_yellow" "$style_reset"
echo
printf "%s备份位置：%s%s\n" "$style_dim" "$backup_dir" "$style_reset"
echo

printf "%s运行环境预检%s\n" "$style_bold" "$style_reset"
validate_runtime
verify_release_integrity
printf "  %s✓%s macOS 与 Node.js %s\n" "$style_green" "$style_reset" "$node_version"
printf "  %s✓%s 客户端：%s\n" "$style_green" "$style_reset" "$app_path"
print_backup_storage
echo
printf "%s客户端只读检查%s\n" "$style_bold" "$style_reset"
check_output="$("$node_path" bin/patch-codex-quota-card.mjs check --app "$app_path" --allow-updated-signature)"
check_exit=$?
printf '%s\n' "$check_output"
if [[ $check_exit -ne 0 ]]; then
  launcher_error "补丁没有执行。请查看上方检查结果中的具体原因和处理建议。"
fi
if ! check_status="$("$node_path" --input-type=module -e 'const matches = [...process.argv[2].matchAll(/^状态: ([a-z-]+)(?:（[^\n]*）)?$/gm)]; if (matches.length !== 1) throw new Error("补丁工具没有返回唯一状态"); console.log(matches[0][1]);' "$0" "$check_output")"; then
  launcher_error "无法确认客户端检查状态，补丁没有执行。"
fi
case "$check_status" in
  already-patched)
    echo "卡片已安装，无需退出客户端或重复应用。"
    pause_before_close
    exit 0
    ;;
  ready|upgrade-ready) ;;
  *) launcher_error "当前客户端不能安全应用补丁，客户端没有退出或修改。" ;;
esac
echo

while true; do
  if ! read -r "confirmation?允许退出 ChatGPT/Codex 并应用补丁（退出失败将强杀，未保存内容可能丢失）？[y/N] "; then
    echo
    printf "%s未收到确认，已安全取消；客户端没有被修改。%s\n" "$style_yellow" "$style_reset"
    pause_before_close
    exit 1
  fi
  case "${(L)confirmation}" in
    y|yes)
      break
      ;;
    n|no|"")
      printf "%s已取消；客户端没有被修改。%s\n" "$style_yellow" "$style_reset"
      pause_before_close
      exit 0
      ;;
    *)
      printf "%s请输入 y 或 n。%s\n" "$style_red" "$style_reset"
      ;;
  esac
done

echo "正在请求客户端正常退出；失败后将强制结束目标客户端……"
if ! /usr/bin/osascript - "$app_path" <<'APPLESCRIPT'
on run argv
  set targetApp to POSIX file (item 1 of argv) as text
  with timeout of 30 seconds
    if application targetApp is running then
      tell application targetApp to quit
    end if
    repeat 30 times
      if not (application targetApp is running) then return
      delay 1
    end repeat
    error "客户端未在等待时间内退出"
  end timeout
end run
APPLESCRIPT
then
  echo "正常退出失败，按你的确认强制结束目标客户端……"
  force_quit_target_client || launcher_error "强制退出失败或仍有目标进程，补丁没有执行。"
else
  # AppleScript 的 running 状态不覆盖全部辅助进程，必须独立检查。
  remaining_pids="$(inspect_target_client_pids)" || launcher_error "无法检查退出后的客户端进程，补丁没有执行。"
  if [[ -n "$remaining_pids" ]]; then
    echo "正常退出请求已完成，但仍有目标客户端进程；按你的确认强制结束……"
    force_quit_target_client || launcher_error "强制退出失败或仍有目标进程，补丁没有执行。"
  fi
fi

echo
printf "%s正在检查并应用补丁……%s\n" "$style_bold" "$style_reset"
sign_args=()
if [[ -n "${CODEX_PATCH_SIGN_IDENTITY:-}" ]]; then
  sign_args=(--sign-identity "$CODEX_PATCH_SIGN_IDENTITY")
fi

"$node_path" bin/patch-codex-quota-card.mjs apply --app "$app_path" --backup-root "$backup_dir" --allow-updated-signature "${sign_args[@]}"
exit_code=$?
echo
if [[ $exit_code -eq 0 ]]; then
  printf "%s应用完成，正在重新打开 Codex……%s\n" "$style_green" "$style_reset"
  if [[ ${#sign_args[@]} -eq 0 ]]; then
    printf "%s提示：临时签名改变了应用身份，首次启动可能出现 macOS 钥匙串重新授权弹窗。%s\n" "$style_yellow" "$style_reset"
  fi
  /usr/bin/open -a "$app_path"
  exit_code=$?
  if [[ $exit_code -ne 0 ]]; then
    printf "%s补丁已应用，但未能重新打开 Codex（退出码 %s）。请在 Finder 中手动打开。%s\n" "$style_red" "$exit_code" "$style_reset"
  fi
else
  printf "%s应用失败（退出码 %s）。上方错误和自动回滚结果会保留在窗口中。%s\n" "$style_red" "$exit_code" "$style_reset"
fi
pause_before_close
exit $exit_code

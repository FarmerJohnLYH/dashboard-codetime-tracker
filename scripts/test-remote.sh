#!/usr/bin/env bash
# Only the disposable GitHub-hosted Ubuntu runner. Nothing mounts the runner's
# home into the SSH endpoint. The SSH keys, user and project exist for one run.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${DASHBOARD_RUNNER:-} == github-hosted && ${RUNNER_OS:-} == Linux ]]
umask 077
tmp=$(mktemp -d /tmp/d-remote-XXXXXXXX)
image="dashboard-ssh-${tmp##*-}"
image=${image,,}
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null || true; fi
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
root=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$tmp/profile/User" "$tmp/extensions"
ssh-keygen -q -t ed25519 -N '' -f "$tmp/id"
# Build from an empty context. Only public keys enter the container.
docker build -t "$image" - <<'DOCKER'
FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server git ca-certificates curl wget tar gzip libstdc++6 procps && \
    rm -f /etc/ssh/ssh_host_* && mkdir -p /run/sshd && useradd -m -s /bin/bash smoke && \
    install -d -m 700 -o smoke -g smoke /home/smoke/.ssh /home/smoke/project && \
    echo dashboard-remote-fixture > /home/smoke/project/proof.txt
DOCKER
container=$(docker run -d -p 127.0.0.1::22 "$image" sh -ec '
  ssh-keygen -A >/dev/null
  exec /usr/sbin/sshd -D -e -o AllowUsers=smoke -o PermitRootLogin=no \
    -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no \
    -o AuthenticationMethods=publickey -o UsePAM=yes -o AllowAgentForwarding=no')
docker exec -i -u smoke "$container" sh -c 'umask 077; cat > /home/smoke/.ssh/authorized_keys' < "$tmp/id.pub"
port=$(docker port "$container" 22/tcp)
[[ $port =~ ^127\.0\.0\.1:[0-9]+$ ]]
port=${port##*:}
for _ in {1..30}; do
  if docker exec "$container" test -s /etc/ssh/ssh_host_ed25519_key.pub; then break; fi
  sleep 0.2
done
# Pin the exact host key retrieved inside the new container.
printf '[127.0.0.1]:%s ' "$port" > "$tmp/known_hosts"
docker exec "$container" cat /etc/ssh/ssh_host_ed25519_key.pub >> "$tmp/known_hosts"
cat > "$tmp/config" <<CONFIG
Host dashloop
  HostName 127.0.0.1
  Port $port
  User smoke
  IdentityFile $tmp/id
  IdentitiesOnly yes
  BatchMode yes
  StrictHostKeyChecking yes
  HostKeyAlgorithms ssh-ed25519
  UserKnownHostsFile $tmp/known_hosts
  GlobalKnownHostsFile /dev/null
CONFIG
ssh -F "$tmp/config" dashloop 'test -r /home/smoke/project/proof.txt'
cat > "$tmp/profile/User/settings.json" <<SETTINGS
{
  "telemetry.telemetryLevel":"off", "extensions.autoCheckUpdates":false,
  "extensions.autoUpdate":false, "workbench.startupEditor":"none", "window.restoreWindows":"none",
  "remote.SSH.defaultExtensions":["kiro.kiro-for-vscode"],
  "remote.SSH.configFile":"$tmp/config", "remote.SSH.remotePlatform":{"dashloop":"linux"},
  "remote.SSH.localServerDownload":"always", "remote.SSH.useExecServer":false
}
SETTINGS
unset VSCODE_PORTABLE VSCODE_IPC_HOOK_CLI VSCODE_IPC_HOOK ELECTRON_RUN_AS_NODE
flags=(--user-data-dir "$tmp/profile" --extensions-dir "$tmp/extensions")
code_bin=/usr/share/code/code
ELECTRON_RUN_AS_NODE=1 "$code_bin" /usr/share/code/resources/app/out/cli.js "${flags[@]}" \
  --install-extension ms-vscode-remote.remote-ssh@0.128.0 --force
export DASHBOARD_REMOTE_TMP="$tmp"
status=0
timeout 300s "$code_bin" "${flags[@]}" --extensionDevelopmentPath="$root" --extensionDevelopmentKind=ui \
  --extensionTestsPath="$root/test/remote.cjs" --skip-welcome --skip-release-notes --disable-workspace-trust \
  --disable-updates --new-window --wait --folder-uri 'vscode-remote://ssh-remote+dashloop/home/smoke/project' || status=$?
if [[ ! -f "$tmp/report.json" ]]; then echo "Missing UI extension host result (exit $status)"; exit 1; fi
cat "$tmp/report.json"
[[ $status == 0 ]]
node -e 'if (!require(process.argv[1]).passed) process.exit(1)' "$tmp/report.json"

# Prove the workspace extension was actually installed on the remote side.
docker exec -u smoke "$container" sh -ec '
  cd ~/.vscode-server/extensions
  test -f kiro.kiro-for-vscode-*/package.json
  printf "Remote extension directory: %s\n" kiro.kiro-for-vscode-*
'

#!/usr/bin/env bash
set -euo pipefail
umask 077
TASK_CONTROL="${COMPOSE_DIR:?set control tree}"
TASK_POLICY="${1:?set published nginx policy}"
TASK_VHOST="${WWW_VHOST_FILE:-/opt/1panel/www/conf.d/www.andy-y.cn.conf}"
TASK_OPENRESTY="${OPENRESTY_CONTAINER:-1Panel-openresty-yR6x}"
test -f "$TASK_POLICY"
test -f "$TASK_VHOST"
TASK_DIR="$(mktemp -d "$TASK_CONTROL/runtime/build/legacy-map.XXXXXXXX")"
cp "$TASK_VHOST" "$TASK_DIR/before.conf"
node "$TASK_CONTROL/scripts/generate-1panel-legacy-additions.js" --current "$TASK_DIR/before.conf" --policy "$TASK_POLICY" --out "$TASK_DIR/candidate.conf" > "$TASK_DIR/diff.json"
if cmp -s "$TASK_DIR/before.conf" "$TASK_DIR/candidate.conf"; then
  echo 'legacy maps already current'
  exit 0
fi
python3 - "$TASK_OPENRESTY" "$TASK_DIR/candidate.conf" <<'PY'
import subprocess,json,os,re,sys
container,candidate=sys.argv[1:];info=json.loads(subprocess.check_output(['docker','inspect',container]))[0]
text=subprocess.check_output(['docker','exec',container,'nginx','-T'],stderr=subprocess.DEVNULL).decode()
dirs={os.path.dirname(p) for p in re.findall(r'^\s*(?:access_log|error_log)\s+(/[^\s;$]+)',text,re.M) if not p.startswith('/dev/')}
assert all(p=='/var/log/nginx' or re.fullmatch(r'/www/sites/[^/]+/log',p) for p in dirs)
command=['docker','run','--rm','--network','host','--volumes-from',container+':ro']
for directory in sorted(dirs):command+=['--tmpfs',directory+':rw,size=2m,mode=1777']
command+=['-v',candidate+':/usr/local/openresty/nginx/conf/conf.d/www.andy-y.cn.conf:ro','--entrypoint','/usr/local/openresty/bin/openresty',info['Config']['Image'],'-t']
subprocess.run(command,check=True)
PY
cmp -s "$TASK_VHOST" "$TASK_DIR/before.conf"
TASK_CHANGED=0
restore_vhost() {
 TASK_EXIT=$?
 if [ "$TASK_EXIT" -ne 0 ] && [ "$TASK_CHANGED" = 1 ]; then
  cp "$TASK_DIR/before.conf" "$TASK_VHOST"
  docker exec "$TASK_OPENRESTY" openresty -t
  docker exec "$TASK_OPENRESTY" openresty -s reload
 fi
 exit "$TASK_EXIT"
}
trap restore_vhost EXIT
TASK_CHANGED=1
cp "$TASK_DIR/candidate.conf" "$TASK_VHOST"
docker exec "$TASK_OPENRESTY" openresty -t
docker exec "$TASK_OPENRESTY" openresty -s reload
printf 'legacy map additions applied; receipt=%s/diff.json\n' "$TASK_DIR"

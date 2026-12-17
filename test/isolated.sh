#!/usr/bin/env bash
set -euo pipefail
root=$PWD
img=n8nio/n8n:3.6.4
lab=$(mktemp -d)
name="eistest-$$"
cleanup(){
 docker rm -fv "$name-main" "$name-worker" "$name-db" "$name-redis" >/dev/null 2>&1 || true
 docker network rm "$name" >/dev/null 2>&1 || true
 cd "$root"
 node -e 'require("node:fs").rmSync(process.argv[1], {recursive:true})' "$lab"
}
trap cleanup EXIT
if [[ -z "${EIS_TARBALL:-}" ]]; then npm run build; EIS_TARBALL=$(npm pack --silent); fi
cp "$EIS_TARBALL" "$lab/node.tgz"
mkdir "$lab/custom"
cp test/ReadZip.node.js "$lab/custom/"
cp test/{mock,fixtures}.cjs "$lab/"
cd "$lab"
node "$root/test/lab.cjs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=int.zakupki.gov.ru' -addext 'subjectAltName=DNS:int.zakupki.gov.ru' -keyout key -out cert 2>/dev/null
mkdir nodes
npm install --prefix "$lab/nodes" --legacy-peer-deps --ignore-scripts --no-fund --no-audit --prefer-offline "$lab/node.tgz"
chmod -R a+rX "$lab"
docker network create --internal "$name" >/dev/null
args=(-e N8N_CUSTOM_EXTENSIONS=/lab/custom --network "$name" -v "$lab:/lab:ro" -v "$lab/nodes:/home/node/.n8n/nodes:ro" -e NODE_OPTIONS=--require=/lab/mock.cjs -e N8N_DIAGNOSTICS_ENABLED=false -e N8N_VERSION_NOTIFICATIONS_ENABLED=false -e N8N_TEMPLATES_ENABLED=false -e N8N_ENCRYPTION_KEY="$(openssl rand -hex 32)")
docker run --rm "${args[@]}" --entrypoint sh "$img" -ec '
 n8n start >/tmp/start 2>&1 & pid=$!
 for i in $(seq 1 90); do node -e "fetch(\"http://127.0.0.1:5678/healthz/readiness\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null && break; sleep 1; done
 kill -TERM $pid || { tail /tmp/start; exit 1; }
 wait $pid || true
 n8n import:credentials --input=/lab/credentials.json
 n8n import:workflow --input=/lab/workflows.json
 n8n execute --id=EisTestWorkflow1 --rawOutput
' >regular.log 2>&1 || { grep -vFf marker regular.log |tail -14; exit 1; }
grep -q '"complete"' regular.log
grep -q '"archive"' regular.log
grep -q '"binaryMode": "filesystem-v2"' regular.log
echo 'regular: complete'
docker run -d --name "$name-db" --network "$name" -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine >/dev/null
docker run -d --name "$name-redis" --network "$name" redis:7-alpine >/dev/null
args+=(-e EXECUTIONS_MODE=queue -e DB_TYPE=postgresdb -e DB_POSTGRESDB_HOST="$name-db" -e DB_POSTGRESDB_DATABASE=postgres -e DB_POSTGRESDB_USER=postgres -e QUEUE_BULL_REDIS_HOST="$name-redis")
for _ in {1..30}; do docker exec "$name-db" pg_isready -U postgres >/dev/null && break; sleep 1; done
docker run --rm "${args[@]}" --entrypoint sh "$img" -ec '
 n8n start >/tmp/start 2>&1 & pid=$!
 for i in $(seq 1 90); do node -e "fetch(\"http://127.0.0.1:5678/healthz/readiness\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null && break; sleep 1; done
 kill -TERM $pid || { tail /tmp/start; exit 1; }
 wait $pid || true
 n8n import:credentials --input=/lab/credentials.json
 n8n import:workflow --input=/lab/queue.json
 n8n publish:workflow --id=EisQueueWorkflow
 n8n publish:workflow --id=EisResumeWorkflow
'
docker run -d --name "$name-main" "${args[@]}" "$img" start >/dev/null
docker run -d --name "$name-worker" "${args[@]}" "$img" worker --concurrency=2 >/dev/null
for _ in {1..80}; do
 if grep -qi 'worker is now ready' < <(docker logs "$name-worker" 2>&1) && grep -qi 'Editor is now accessible' < <(docker logs "$name-main" 2>&1); then break; fi
 sleep 1
done
docker exec "$name-main" node -e 'fetch("http://127.0.0.1:5678/webhook/eis-test",{signal:AbortSignal.timeout(30000)}).then(async r=>{console.log(r.status,await r.text())})' >first.log
cursor=$(node -p "JSON.stringify(JSON.parse(require('fs').readFileSync('first.log','utf8').slice(4))[1].continuation)")
for dest in response replay; do
 docker exec "$name-main" node -e 'fetch("http://127.0.0.1:5678/webhook/eis-resume",{method:"POST",headers:{"Content-Type":"application/json"},body:process.argv[1],signal:AbortSignal.timeout(30000)}).then(async r=>{console.log(r.status,await r.text())})' "$cursor" >"$dest.log"
done
for k in main worker;do docker logs "$name-$k" >"$k.log" 2>&1;done
docker exec "$name-db" psql -U postgres -Atc 'select data from execution_data' >history.log
if grep -qFf marker ./*.log || grep -qF signed-marker ./*.log; then echo 'Secret leak';exit 1;fi
grep -qi 'Worker finished execution' worker.log
echo 'queue: complete'
node "$root/test/verify.cjs"

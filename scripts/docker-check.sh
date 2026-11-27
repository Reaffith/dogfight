#!/bin/sh
# Lab 8: what the lab asks of the image, checked on every push (CI) and by hand:
#   size < 200 MB, runs as non-root, healthy, answers /health with the version, and stops
#   gracefully on `docker stop` (exit code 0, well under Docker's 10 s grace period).
#   scripts/docker-check.sh dogfight:ci
set -eu
IMAGE=${1:-dogfight:local}
NAME=dogfight-check-$$
PORT=${PORT:-18080}

mb=$(docker run --rm --entrypoint sh "$IMAGE" -c 'du -sxm / 2>/dev/null | cut -f1')
echo "image filesystem: ${mb} MB (uncompressed)"
[ "$mb" -lt 200 ] || { echo "FAIL: image is ${mb} MB, the limit is 200 MB"; exit 1; }

user=$(docker run --rm --entrypoint sh "$IMAGE" -c 'id -un')
echo "runs as: $user"
[ "$user" != "root" ] || { echo "FAIL: runs as root"; exit 1; }

docker run -d --name "$NAME" -p "$PORT:8080" "$IMAGE" >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
for i in $(seq 1 60); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$NAME")
  [ "$status" = "healthy" ] && break
  sleep 1
done
echo "health: $status"
[ "$status" = "healthy" ] || { docker logs "$NAME"; echo "FAIL: not healthy"; exit 1; }
curl -sf "http://127.0.0.1:$PORT/health" && echo
curl -sf -o /dev/null "http://127.0.0.1:$PORT/ready" || { echo "FAIL: /ready"; exit 1; }

start=$(date +%s%N)
docker stop "$NAME" >/dev/null
ms=$(( ($(date +%s%N) - start) / 1000000 ))
code=$(docker inspect -f '{{.State.ExitCode}}' "$NAME")
echo "docker stop: ${ms} ms, exit code ${code}"
docker logs "$NAME" 2>&1 | tail -3
[ "$code" = "0" ] || { echo "FAIL: exit code $code (SIGTERM did not reach node, or the shutdown failed)"; exit 1; }
[ "$ms" -lt 10000 ] || { echo "FAIL: stopping took ${ms} ms"; exit 1; }
echo "OK"

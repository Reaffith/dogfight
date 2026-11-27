#!/bin/sh
# Lab 8 experiment: who receives SIGTERM from `docker stop`? The same server started three ways in
# the build-stage image (which still has npm). Prints how long `docker stop` took and the exit code.
#   docker build --target build -t dogfight:buildstage . && scripts/docker-signals.sh
set -u
IMAGE=${1:-dogfight:buildstage}
PORT=18091
run() {
  name=$1; shift
  docker rm -f "$name" >/dev/null 2>&1
  docker run -d --name "$name" -p "$PORT:8080" -e PORT=8080 -e HOST=0.0.0.0 -e LOG_LEVEL=warn "$IMAGE" "$@" >/dev/null
  for i in $(seq 1 50); do curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 0.2; done
  start=$(date +%s%N)
  docker stop "$name" >/dev/null
  ms=$(( ($(date +%s%N) - start) / 1000000 ))
  echo "$name | $* | ${ms} ms | exit $(docker inspect -f '{{.State.ExitCode}}' "$name")"
  docker rm -f "$name" >/dev/null
}
echo "variant | command | docker stop | exit code"
run node-exec node server/src/main.ts
run npm-exec npm start -w server
run shell-then sh -c "node server/src/main.ts; echo done"

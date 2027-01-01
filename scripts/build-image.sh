#!/bin/sh
# Builds the Docker image on this machine, as media-cabinet-prowlarr:local.
# To run it, set that as the image in compose.yaml. Another name can be given:
#   scripts/build-image.sh my-name:my-tag
set -eu
cd "$(dirname "$0")/.."
image=${1:-media-cabinet-prowlarr:local}
version=local-$(git describe --always --dirty --exclude '*' 2>/dev/null || echo unknown)
docker build --build-arg "VERSION=$version" -t "$image" .
echo "Built $image ($version)"

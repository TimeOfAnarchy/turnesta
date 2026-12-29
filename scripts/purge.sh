#!/bin/sh
# shellcheck source=common.sh
. "$(dirname -- "$0")/common.sh"

# Do not start or migrate services as a side effect of scheduled cleanup.
if [ "$server" = true ]; then
    acquire_maintenance_lock
    service=inspector
else
    service=migrator
fi
compose --profile tools run --rm --no-deps -T "$service" ops purge "$@"

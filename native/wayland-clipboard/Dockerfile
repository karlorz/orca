FROM ubuntu:20.04
ARG TARGETARCH
# APT 2.0 can return success with incomplete indexes; reject refresh warnings before installing.
RUN set -eu; \
    case "${TARGETARCH:-}" in \
      amd64) cross_packages='gcc-aarch64-linux-gnu libc6-dev-arm64-cross' ;; \
      arm64) cross_packages='gcc-x86-64-linux-gnu libc6-dev-amd64-cross' ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH:-unset}" >&2; exit 100 ;; \
    esac; \
    packages="build-essential libwayland-dev python3 libgtk-3-0 xvfb xclip ${cross_packages}"; \
    printf 'Acquire::Retries "2";\nAcquire::http::Timeout "15";\nAcquire::https::Timeout "15";\n' > /etc/apt/apt.conf.d/99-orca-apt; \
    cp /etc/apt/sources.list /tmp/orca-sources.list.orig; \
    installed=0; \
    for route in official mit; do \
      echo "APT route: ${route}" >&2; \
      cp /tmp/orca-sources.list.orig /etc/apt/sources.list; \
      if [ "${route}" = mit ]; then \
        sed -i -E \
          -e 's#http://(archive|security)\.ubuntu\.com/ubuntu#http://mirrors.mit.edu/ubuntu#g' \
          -e 's#http://ports\.ubuntu\.com/ubuntu-ports#http://mirrors.mit.edu/ubuntu-ports#g' \
          /etc/apt/sources.list; \
      fi; \
      rm -rf /var/lib/apt/lists/*; \
      update_rc=0; \
      LC_ALL=C timeout -s KILL 60s apt-get update > /tmp/orca-apt-update.log 2>&1 || update_rc=$?; \
      cat /tmp/orca-apt-update.log; \
      warnings_rc=0; \
      grep -qE '^(W|E):' /tmp/orca-apt-update.log || warnings_rc=$?; \
      if [ "${warnings_rc}" -gt 1 ]; then exit 100; fi; \
      if [ "${update_rc}" -ne 0 ] || [ "${warnings_rc}" -eq 0 ]; then \
        echo "APT route ${route}: index refresh rejected (exit ${update_rc}, log check ${warnings_rc})" >&2; \
        continue; \
      fi; \
      install_rc=0; \
      DEBIAN_FRONTEND=noninteractive timeout -s KILL 180s apt-get install -y --no-install-recommends ${packages} || install_rc=$?; \
      if [ "${install_rc}" -eq 0 ]; then installed=1; break; fi; \
      echo "APT route ${route}: package install failed (exit ${install_rc})" >&2; \
      if [ "${install_rc}" -eq 137 ]; then exit 100; fi; \
    done; \
    if [ "${installed}" -ne 1 ]; then \
      echo 'APT package acquisition failed on every route' >&2; \
      exit 100; \
    fi; \
    rm -rf /var/lib/apt/lists/* /tmp/orca-apt-update.log /tmp/orca-sources.list.orig

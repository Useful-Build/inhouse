# The runner image (P3 R0, R2's guards). The build context is app/ (so app/shared/ can be bundled); what it holds is in
# Dockerfile.dockerignore, next to this file. Build it as CI does, from app/runner/:
#   docker build -f Dockerfile -t inhouse-runner ..
# Build stage (P3 R1): bundle the root entry and the session entry with app/shared/protocol/, app/shared/files/ and app/shared/chat-title.ts, zod resolved from the
# runner's own node_modules (never app/node_modules). The Agent SDK stays external: it spawns its own CLI.
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS build
WORKDIR /runner
COPY runner/package.json runner/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY runner/src ./src
COPY shared/protocol /shared/protocol
COPY shared/files /shared/files
COPY shared/chat-title.ts /shared/chat-title.ts
RUN npm run build

# The Python libraries from PyPI (S-09, S-10): matplotlib, pandas, numpy, python-pptx and what they import, one wheel
# each, pinned by version and sha256 in image/python/requirements.txt (why PyPI and not Debian is in that file). pip
# installs exactly those (--no-deps --require-hashes --only-binary=:all:: nothing else fetched, nothing built) and runs
# only in this stage, into an empty site folder that the image then copies whole, so pip never reaches the image.
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS wheels
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3-pip=23.0.1+dfsg-1 \
 && rm -rf /var/lib/apt/lists/*
COPY runner/image/python/requirements.txt /tmp/requirements.txt
# The wheels' command-line scripts (bin/: f2py, fonttools, ...) and data files (share/: man pages) aren't for the image:
# nothing on PATH would find them, and f2py would look for a compiler the image doesn't have.
RUN pip install --no-deps --require-hashes --only-binary=:all: --no-cache-dir --disable-pip-version-check \
      --target /usr/local/lib/python3.11/dist-packages -r /tmp/requirements.txt \
 && rm -rf /usr/local/lib/python3.11/dist-packages/bin /usr/local/lib/python3.11/dist-packages/share

# LibreOffice for deck previews (src/files/convert.ts): The Document Foundation's own build, not Debian's (bookworm's
# 7.4.7 was still open to CVE-2026-63271 on Debian's tracker, read 2026-12-08). The tarball is pinned by its sha256
# (image/libreoffice/fetch.mjs keeps no other bytes and fails the build without them); it's TDF's 26.8.3 release, whose
# signature checked out against TDF's code signing
# key (C283 9ECA D940 8FBE 9531 C3E9 F434 A1EF AFEE AEA3) on 2026-12-08, from TDF's permanent archive. The build reads
# the same file from this repo's release assets: TDF's archive serves it slowly enough that the merge queue's image build
# passed its time limit, and the sha256 below still refuses any other bytes. fetch.mjs and not ADD --checksum, which
# takes one answer from the host: a wrong answer that lasted a moment failed the build, where fetch.mjs asks again
# (three tries in all) and still refuses a file that has changed. Only the debs a
# headless Impress to PDF conversion needs are kept: no Writer, no Calc, no Base, no Java bridge. This stage's files never
# reach the image: the install below reads them through a bind mount.
# To bump: take the new release's x86-64 deb tarball from downloadarchive.documentfoundation.org/libreoffice/old/, check
# its .asc with `gpg --verify` against the key above, upload it unchanged as the asset of a pre-release tagged
# runner-libreoffice-<version> (`gh release create --prerelease --latest=false`), put its sha256 and that asset's URL
# here and in test/image/libreoffice.test.ts, the folder name in convert.ts (SOFFICE), image/probes/run.ts and below,
# and let CI's runner job build and run the deck-preview probe.
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS libreoffice
COPY runner/image/libreoffice/fetch.mjs /tmp/fetch.mjs
RUN node /tmp/fetch.mjs \
    https://github.com/Useful-Build/inhouse/releases/download/runner-libreoffice-26.8.3.1/LibreOffice_26.8.3.1_Linux_x86-64_deb.tar.gz \
    e7cd3538e85818ff9dd9bb65386769fde927011242aace5a144989f4000dcabf /tmp/lo.tgz
RUN set -eu; mkdir /tmp/lo /debs; tar -xzf /tmp/lo.tgz -C /tmp/lo; \
    for d in /tmp/lo/*/DEBS/*.deb; do \
      case "$(basename "$d")" in \
        libobasis26.8-core_*|libobasis26.8-draw_*|libobasis26.8-impress_*|libobasis26.8-graphicfilter_*|libobasis26.8-images_*|libobasis26.8-en-us_*|libobasis26.8-ooofonts_*|\
        libreoffice26.8-ure_*|libreoffice26.8-impress_*|libreoffice26.8-draw_*|libreoffice26.8-en-us_*|libreoffice26.8_*) cp "$d" /debs/ ;; \
      esac; \
    done; \
    test "$(ls /debs | wc -l)" -eq 12 || { ls /debs; echo "expected the 12 kept LibreOffice debs" >&2; exit 1; }

FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
# - bubblewrap, socat: the Agent SDK's Bash sandbox on Linux (ripgrep ships inside the CLI).
# - tini: PID 1 reaps orphans, so a session's leftovers don't linger as zombies the pool's release would wait on.
# - python3 and its libraries: the file skills (PDF, Word, spreadsheet; decision Q7). Pillow and lxml (which reportlab
#   and python-docx install anyway) serve matplotlib and python-pptx too, so they are pinned here; the rest of S-09's
#   libraries, and openpyxl (pandas 3.1 needs 3.1.5, Debian has 3.0.9), come from the wheels stage above. Bash stays
#   without network, so the agent can't add more.
# - ca-certificates (which brings openssl): the system trust store the entrypoint adds Cloudflare's intercept CA to,
#   so Python and other OpenSSL tools trust the HTTPS intercept too. Pinned to bookworm-security's version
#   (packages.debian.org, read 2026-11-20).
# Pinned to bookworm's versions: a build fails loudly when Debian replaces one, and the pin is bumped then.
# Pins checked 2026-11-19; Pillow, lxml and the wheels stage's pip on 2026-12-04 (qa.debian.org's madison, bookworm and
# bookworm-security). To bump: `docker run --rm <the base image above> sh -c 'apt-get update -qq && apt-cache policy
# <package>'`, take each package's Candidate version, update it here and the date above, and let CI's runner job build.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bubblewrap=0.8.0-2+deb12u1 \
      ca-certificates=20250419~deb12u2 \
      socat=1.7.4.4-2 \
      tini=0.19.0-1+b3 \
      procps=2:4.0.2-3 \
      python3=3.11.2-1+b1 \
      python3-reportlab=3.6.12-1+deb12u1 \
      python3-pypdf=3.4.1-1+deb12u1 \
      python3-docx=0.8.11+dfsg1-5 \
      python3-pil=9.4.0-1.1+deb12u1 \
      python3-lxml=4.9.2-1+deb12u1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=wheels /usr/local/lib/python3.11/dist-packages /usr/local/lib/python3.11/dist-packages

# LibreOffice (the stage above) and what it needs from Debian, for deck previews (about +236 MB, measured 2026-12-08):
# - fonts-crosextra-carlito, fonts-crosextra-caladea, fonts-liberation: metric-compatible stand-ins for Calibri, Cambria
#   and Arial/Times, the fonts python-pptx's default theme names, so text wraps as it does in PowerPoint;
# - the X, D-Bus, NSS, cairo, GLib and CUPS libraries soffice.bin links against even headless (the build checks none is
#   missing). No JRE: nothing here pulls one in, and the build checks there is none.
# Pinned to bookworm's versions as above (checked 2026-12-08; libdbus on 2026-12-31). The conversion's own settings: macros off and locked,
# Java off (image/libreoffice/inhouse.xcd, installed as a registry layer LibreOffice reads before any user profile).
COPY runner/image/libreoffice/inhouse.xcd /tmp/inhouse.xcd
RUN --mount=type=bind,from=libreoffice,source=/debs,target=/tmp/lo-debs \
    apt-get update \
 && apt-get install -y --no-install-recommends \
      fonts-liberation=1:1.07.4-11 \
      fonts-crosextra-carlito=20220224-1 \
      fonts-crosextra-caladea=20200211-1 \
      libxinerama1=2:1.1.4-3 \
      libxrandr2=2:1.5.2-2+b1 \
      libx11-xcb1=2:1.8.4-2+deb12u2 \
      libsm6=2:1.2.3-1 \
      libice6=2:1.0.10-1 \
      libdbus-1-3=1.14.10-1~deb12u2 \
      libnss3=2:3.87.1-1+deb12u4 \
      libcairo2=1.16.0-7 \
      libglib2.0-0=2.74.6-2+deb12u9 \
      libcups2=2.4.2-3+deb12u11 \
 && dpkg -i /tmp/lo-debs/*.deb \
 && rm -rf /var/lib/apt/lists/* \
 && install -o root -g root -m 0644 /tmp/inhouse.xcd /opt/libreoffice26.8/share/registry/inhouse.xcd && rm /tmp/inhouse.xcd \
 && test -x /opt/libreoffice26.8/program/soffice \
 && ! { ldd /opt/libreoffice26.8/program/soffice.bin; ldd /opt/libreoffice26.8/program/libmergedlo.so; } | grep 'not found' \
 && ! command -v java && ! test -e /usr/lib/jvm

# The session user pool, made here so nothing writes /etc/passwd at run time: s00..s63, each with its own uid and group
# (30000 up), no login shell and no home in /etc/passwd (the runner sets HOME to the user's own folder under /users).
RUN set -eu; for n in $(seq 0 63); do \
      name=$(printf 's%02d' "$n"); id=$((30000 + n)); \
      groupadd --gid "$id" "$name"; \
      useradd --uid "$id" --gid "$id" --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$name"; \
    done

# The runner's code, root-owned and read-only. Session processes run from it (their entry and the SDK), so it stays
# world-readable; Bash can't read it (the sandbox's denyRead) and the agent's Read tool is denied it (permission rules).
WORKDIR /opt/runner
COPY runner/package.json runner/package-lock.json ./
# npm drops an optional platform package without an error when its download fails (paid run B's image build lacked the
# CLI after a 303 s install). So check for the CLI here, redo the install once from a clean node_modules, then fail loud.
# test/image/install-cli.test.ts runs this block's script against a fake npm.
RUN set -eu; \
    cli="node_modules/@anthropic-ai/claude-agent-sdk-linux-$(node -p process.arch)/claude"; \
    npm ci --omit=dev --no-audit --no-fund; \
    if ! test -x "$cli"; then \
      echo "the Agent SDK's CLI ($cli) is missing after npm ci (npm skipped an optional dependency); retrying once from a clean node_modules" >&2; \
      rm -rf node_modules; \
      npm ci --omit=dev --no-audit --no-fund; \
    fi; \
    test -x "$cli" || { echo "the Agent SDK's CLI ($cli) is still missing after the retry; failing the build" >&2; exit 1; }
COPY --from=build /runner/dist ./dist
# Our skills, as a plugin: root-owned and read-only. /work is 0711: bwrap and each session reach the session's own
# folder, but no session can list the chat ids. /users holds each pool user's own home and temp folder, made by the
# runner (src/guards/host.ts): it lists only the pool's names. The wipe runs find and ipcrm (findutils, util-linux:
# always installed).
COPY runner/image/plugin /opt/inhouse/plugin
# Libraries an HTML file the agent makes may inline (S-09): one chart library, pinned by its hash (image/lib/README.md).
# The build fails if the file isn't the reviewed one.
COPY runner/image/lib /opt/inhouse/lib
RUN echo "c17f2ce49fb9c71ef7fb39c03f868804ac5ab34730149976eebe6b7f807bef0c  /opt/inhouse/lib/chart.umd.min.js" | sha256sum -c -
# The CLI as each session starts it: image/bin/claude sets the session's process limit (RLIMIT_NPROC, prlimit from
# util-linux), then runs the SDK's own CLI for this platform, linked here as claude-cli (the build fails if it's missing).
COPY runner/image/bin/claude /opt/inhouse/bin/claude
# The entrypoint trusts Cloudflare's intercept CA (it exists only at run time): the system store and
# NODE_EXTRA_CA_CERTS. It adds that one certificate itself, on top of a copy of the bundle as built (ca-base.crt), so
# nothing after this step may change the trust store. The build fails here if a tool it needs is missing, or if a package
# brought an update-ca-certificates hook (a Java keystore, say), which the entrypoint wouldn't run.
COPY runner/image/bin/entrypoint.sh /opt/inhouse/bin/entrypoint.sh
RUN command -v openssl && command -v awk && command -v find && test -d /usr/local/share/ca-certificates \
 && test -z "$(ls -A /etc/ca-certificates/update.d)" \
 && cp /etc/ssl/certs/ca-certificates.crt /opt/inhouse/ca-base.crt
RUN cli="/opt/runner/node_modules/@anthropic-ai/claude-agent-sdk-linux-$(node -p process.arch)/claude" \
 && test -x "$cli" && test -x /usr/bin/prlimit \
 && ln -s "$cli" /opt/inhouse/bin/claude-cli
# The sandbox's seccomp filter (Unix sockets blocked, `allowAllUnixSockets: false`) needs nothing here: the pinned CLI
# carries its own apply-seccomp (the container probe saw it run with no global @anthropic-ai/sandbox-runtime, and
# checks a sandboxed command can't make a Unix socket).
RUN chown -R root:root /opt/runner /opt/inhouse \
 && chmod -R go-w,a+rX /opt/runner /opt/inhouse \
 && mkdir -m 0711 /work \
 && mkdir -m 0755 /users

# The root runner runs as root: it starts each session as that session's own pool user.
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/inhouse/bin/entrypoint.sh"]
CMD ["node", "/opt/runner/dist/main.mjs"]

#!/usr/bin/env bash
#
# Set up a Theta DEVELOPMENT box from scratch, on a hostname of its own.
#
#   ./scripts/setup-dev-box.sh dev-box.theta.dk
#
# WHY A HOSTNAME IS A REQUIRED ARGUMENT, and not a flag with a default.
# A dev box that is only reachable on localhost cannot exercise the parts of
# this app that decide how to behave from the URL, and those are exactly the
# parts that break in production:
#
#   - session cookies are set with COOKIE_SECURE=1, so they are dropped
#     entirely over plain http://,
#   - the origin check compares Origin against the request Host, so every
#     browser WRITE 403s ("Anmodningen kommer fra et ukendt sted") unless
#     CORS_ORIGINS names the origin the browser actually used,
#   - web push requires a secure context,
#   - MitID will not redirect back to a non-https callback.
#
# So the box gets a real name and a real certificate, and what you verify here
# is what stage will do. Point an A record at this machine BEFORE running this
# script — it checks, and refuses to enable the web server if the name does not
# resolve here, because a failed ACME challenge burns Let's Encrypt rate limit
# and then makes you wait.
#
# WHAT THIS BUILDS. The same stack stage runs (theta-internal/scripts/redeploy-stage.sh), in
# watch mode: Postgres in Docker, the Fastify backend, the Next.js frontend and
# the background worker as systemd *user* units, behind Caddy on your hostname.
# The units mean the box keeps serving your working tree after you log out, and
# watch mode means an edit is live without a deploy step. That is the whole
# point of the box: verify a change on a real https:// URL before it goes to
# stage, without taking stage — which other people are testing on — anywhere.
#
# Idempotent. Re-run it after pulling, or when something has drifted.
set -euo pipefail

# Pinned, not "latest": stage runs this exact version, and matching it is the
# only reason a dev box's result predicts stage's.
NODE_VERSION=22.22.0
PNPM_VERSION=10.30.1

BACKEND_PORT=4000
FRONTEND_PORT=3000

REPO_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DOMAIN=""
SKIP_PACKAGES=0
SEED_EMAIL=""
SEED_PASSWORD=""
# The database this box develops against. It is NOT theta_stage by accident:
# a box that used to run stage still has stage's database sitting next to it,
# full of real members' names and addresses, and pointing dev at it both exposes
# that data and destroys its value as the rollback copy it was kept as.
DB_NAME=theta_dev

usage() {
  sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//; $d'
  cat <<'USAGE'

Options:
  --skip-packages          Do not touch apt (you already have the host packages)
  --db NAME                Database to develop against (default: theta_dev)
  --seed EMAIL PASSWORD    Also create a known login you can actually sign in as
  -h, --help               This text
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --skip-packages) SKIP_PACKAGES=1; shift ;;
    --seed) SEED_EMAIL="${2:-}"; SEED_PASSWORD="${3:-}"; shift 3 ;;
    --db) DB_NAME="${2:?--db needs a database name}"; shift 2 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) DOMAIN="$1"; shift ;;
  esac
done

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33mWARNING: %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31mFATAL: %s\033[0m\n' "$*" >&2; exit 1; }

[ -n "$DOMAIN" ] || { usage >&2; die "no domain given. Try: $0 dev-box.theta.dk"; }
case "$DOMAIN" in
  stage.theta.dk|app.theta.dk)
    die "$DOMAIN is a shared environment, not a dev box. Pick a name of your own." ;;
  *.*) : ;;
  *) die "'$DOMAIN' is not a hostname." ;;
esac

# ---------------------------------------------------------------- preflight
say "Preflight"
[ "$(id -u)" -ne 0 ] || die "run this as your own user, not root. It needs sudo, and it puts systemd USER units in your home — as root there is no such home."
sudo -n true 2>/dev/null || sudo true || die "this needs sudo."

PUBLIC_IP="$(curl -fsS --max-time 10 -4 https://ifconfig.me 2>/dev/null || true)"
RESOLVED="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1; exit}' || true)"
echo "  this box : ${PUBLIC_IP:-unknown}"
echo "  $DOMAIN -> ${RESOLVED:-does not resolve}"

DNS_OK=0
if [ -n "$PUBLIC_IP" ] && [ "$RESOLVED" = "$PUBLIC_IP" ]; then
  DNS_OK=1
  echo "  DNS points here — Caddy can get a certificate."
else
  warn "$DOMAIN does not resolve to this box yet.
         Everything else will still be set up, but the web server will be left
         STOPPED rather than allowed to fail an ACME challenge and burn rate
         limit. Point the A record at ${PUBLIC_IP:-this box} and re-run."
fi

# ---------------------------------------------------------------- packages
if [ "$SKIP_PACKAGES" = "0" ]; then
  say "Host packages"
  export DEBIAN_FRONTEND=noninteractive
  sudo apt-get update -qq
  # ffmpeg is not optional: without it a video upload sits at
  # status='processing' for ever, the composer spins, and nothing logs an error.
  sudo apt-get install -y -qq \
      ffmpeg docker.io docker-compose-v2 postgresql-client \
      curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

  if ! command -v caddy >/dev/null 2>&1; then
    curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    sudo apt-get update -qq
    sudo apt-get install -y -qq caddy
  fi

  sudo usermod -aG docker "$USER"
  sudo systemctl enable --now docker
else
  say "Host packages — skipped (--skip-packages)"
fi

# `usermod -aG docker` does not affect THIS shell's credentials, only future
# logins. Without this the very next `docker compose` would fail on a fresh box
# and the script would look broken when it is merely early.
DOCKER="docker"
docker info >/dev/null 2>&1 || DOCKER="sudo docker"

# ---------------------------------------------------------------- node
say "Node $NODE_VERSION and pnpm $PNPM_VERSION (matching stage)"
export NVM_DIR="$HOME/.nvm"
if [ ! -s "$NVM_DIR/nvm.sh" ]; then
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
fi
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
nvm install "$NODE_VERSION" >/dev/null
nvm alias default "$NODE_VERSION" >/dev/null
corepack enable >/dev/null 2>&1 || true
corepack prepare "pnpm@$PNPM_VERSION" --activate >/dev/null 2>&1 || true
NODE_BIN="$NVM_DIR/versions/node/v$NODE_VERSION/bin"
export PATH="$NODE_BIN:$PATH"
echo "  node $(node -v), pnpm $(pnpm -v)"

# ---------------------------------------------------------------- postgres
say "Postgres"
cd "$REPO_DIR"
$DOCKER compose up -d postgres
for _ in $(seq 1 60); do
  [ "$($DOCKER inspect -f '{{.State.Health.Status}}' theta-postgres 2>/dev/null || echo none)" = "healthy" ] && break
  sleep 2
done
[ "$($DOCKER inspect -f '{{.State.Health.Status}}' theta-postgres)" = "healthy" ] \
  || die "Postgres did not come up healthy. '$DOCKER compose logs postgres' will say why."
# The superuser is `theta`. A volume created before 2026-11 has `discourse`
# instead (POSTGRES_USER only applies to a fresh volume), so add `theta` to it.
if ! $DOCKER exec theta-postgres psql -U theta -d postgres -At -c "SELECT 1" >/dev/null 2>&1; then
  $DOCKER exec theta-postgres psql -U discourse -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE ROLE theta SUPERUSER LOGIN PASSWORD 'theta'" >/dev/null
  echo "  added the theta superuser to an older volume"
fi
# The app connects as the unprivileged theta_app, not the superuser — RLS is a
# backstop only if the connecting role cannot bypass it. Migration 0001 creates
# the role, but it has to exist before anything grants to it.
$DOCKER exec theta-postgres psql -U theta -d postgres -v ON_ERROR_STOP=1 -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='theta_app') THEN CREATE ROLE theta_app LOGIN PASSWORD 'theta_app'; END IF; END \$\$;" >/dev/null
# compose creates theta_stage; anything else is ours to make. CREATE DATABASE
# cannot run inside a DO block, hence the test-then-create.
if ! $DOCKER exec theta-postgres psql -U theta -d postgres -At \
       -c "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1; then
  $DOCKER exec theta-postgres psql -U theta -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE $DB_NAME OWNER theta" >/dev/null
  echo "  created database $DB_NAME"
fi
echo "  Postgres is up; database $DB_NAME, roles theta + theta_app exist"

# ---------------------------------------------------------------- env
say "backend/.env"
# Three cases, not two. A file that exists but carries no DATABASE_URL is the
# one that bites: it looks configured, so "leave it alone" produces a box that
# cannot start, and overwriting it silently throws away whatever local keys the
# owner had put there. So: keep it if it is complete, and otherwise rebuild it
# and carry the extra keys across.
ENV_COMPLETE=0
[ -f backend/.env ] && grep -q '^DATABASE_URL=' backend/.env && ENV_COMPLETE=1

if [ "$ENV_COMPLETE" = "1" ]; then
  echo "  already configured — left alone. Delete it and re-run to regenerate."
else
  CARRIED=""
  if [ -f backend/.env ]; then
    CARRIED="backend/.env.bak-$(date -u +%Y%m%dT%H%M%SZ)"
    cp backend/.env "$CARRIED"
    warn "backend/.env had no DATABASE_URL — it cannot have been a working env.
         Saved as $CARRIED and regenerating; any key in it that the
         template does not define is carried over below."
  fi
  THETA_MASTER_KEYS="k1:$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  # Its own DM KEK too, not the published dev one: the backend binds loopback
  # here, so config.ts would accept the dev KEK — but the box is public behind
  # its reverse proxy, and DMs wrapped with a key in the repo are readable.
  DM_LOCAL_KEK="$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
  sed \
    -e "s#^DATABASE_URL=.*#DATABASE_URL=postgres://theta_app:theta_app@127.0.0.1:5432/$DB_NAME#" \
    -e "s#^DATABASE_ADMIN_URL=.*#DATABASE_ADMIN_URL=postgres://theta:theta@127.0.0.1:5432/$DB_NAME#" \
    -e "s#^CORS_ORIGINS=.*#CORS_ORIGINS=https://$DOMAIN#" \
    -e "s#^FRONTEND_URL=.*#FRONTEND_URL=https://$DOMAIN#" \
    -e "s#^COOKIE_SECURE=.*#COOKIE_SECURE=1#" \
    -e "s#^\# THETA_MASTER_KEYS=.*#THETA_MASTER_KEYS=$THETA_MASTER_KEYS#" \
    -e "s#^\# DM_LOCAL_KEK=.*#DM_LOCAL_KEK=$DM_LOCAL_KEK#" \
    -e "s#^PORT=.*#PORT=$BACKEND_PORT#" \
    -e "s#^THETA_JOBS=.*#THETA_JOBS=enqueue#" \
    -e "s#^THETA_EMAILS_ENABLED=.*#THETA_EMAILS_ENABLED=0#" \
    backend/.env.example > backend/.env
  if [ -n "$CARRIED" ]; then
    # Only keys the generated file does not already define, so a preserved
    # DATABASE_URL from a half-written file cannot quietly win.
    while IFS= read -r line; do
      key="${line%%=*}"
      case "$line" in ''|'#'*) continue ;; esac
      grep -q "^$key=" backend/.env || printf '%s\n' "$line" >> backend/.env
    done < "$CARRIED"
    echo "  carried over the keys from $CARRIED that the template does not define"
  fi
  chmod 600 backend/.env
  echo "  written for https://$DOMAIN against database $DB_NAME, with a fresh THETA_MASTER_KEYS and DM_LOCAL_KEK"
  echo "  THETA_EMAILS_ENABLED=0 — leave it that way. See the note at the end."
fi
mkdir -p backend/var/uploads

# ---------------------------------------------------------------- deps
say "Dependencies (there are TWO pnpm roots and both must be installed)"
# The repo root workspace covers next-app + packages/*; backend is deliberately
# its own workspace root with its own lockfile. Installing only at the root
# leaves backend/node_modules empty, because pnpm resolves to the nearest
# workspace root walking up.
pnpm install --frozen-lockfile
(cd backend && pnpm install --frozen-lockfile)

say "Migrations"
(cd backend && set -a && . ./.env && set +a && pnpm db:migrate)

if [ -n "$SEED_EMAIL" ]; then
  say "Seeding login $SEED_EMAIL"
  # Every migrated account carries a legacy hash whose plaintext nobody has,
  # and signup needs an invite token — so on a fresh database there is no
  # self-service way in at all.
  (cd backend && set -a && . ./.env && set +a \
     && node --experimental-strip-types tools/seed-portstage-user.ts "$SEED_EMAIL" "$SEED_PASSWORD")
fi

# ---------------------------------------------------------------- units
say "systemd user units (watch mode)"
mkdir -p "$HOME/.config/systemd/user"
UNIT_PATH="$NODE_BIN:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

cat > "$HOME/.config/systemd/user/theta-dev-backend.service" <<UNIT
[Unit]
Description=Theta Dev — Fastify backend ($DOMAIN)
After=network.target

[Service]
Type=simple
WorkingDirectory=$REPO_DIR/backend
EnvironmentFile=$REPO_DIR/backend/.env
Environment=PATH=$UNIT_PATH
Environment=NODE_OPTIONS=--max-old-space-size=512
ExecStart=$NODE_BIN/node --watch --experimental-strip-types src/index.ts
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

cat > "$HOME/.config/systemd/user/theta-dev-nextjs.service" <<UNIT
[Unit]
Description=Theta Dev — Next.js frontend ($DOMAIN)
After=network.target theta-dev-backend.service

[Service]
Type=simple
WorkingDirectory=$REPO_DIR/next-app
Environment=NODE_ENV=development
Environment=NEXT_PUBLIC_API_URL=http://127.0.0.1:$BACKEND_PORT
Environment=PORT=$FRONTEND_PORT
Environment=PATH=$UNIT_PATH
ExecStart=$NODE_BIN/node node_modules/next/dist/bin/next dev
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

# Mirrors stage's split rather than simplifying it away. THETA_JOBS defaults to
# 'all', so a backend with no setting consumes transcodes itself and runs ffmpeg
# beside the event loop — and then a transcode bug you would have seen here
# only shows up on stage, which is the one thing this box exists to prevent.
cat > "$HOME/.config/systemd/user/theta-dev-worker.service" <<UNIT
[Unit]
Description=Theta Dev — background worker (jobs + transcode)
After=network.target

[Service]
Type=simple
WorkingDirectory=$REPO_DIR/backend
EnvironmentFile=$REPO_DIR/backend/.env
Environment=THETA_JOBS=all
Environment=PATH=$UNIT_PATH
Environment=NODE_OPTIONS=--max-old-space-size=512
ExecStart=$NODE_BIN/node --watch --experimental-strip-types src/worker.ts
MemoryMax=1G
Nice=10
CPUWeight=50
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

# Without lingering, your units are killed the moment you log out — the box
# would serve your branch only while you happened to be ssh'd in.
loginctl enable-linger "$USER" >/dev/null 2>&1 || warn "could not enable lingering; services will stop when you log out."

# `systemctl --user` talks to a per-user bus, and it can only find that bus
# through XDG_RUNTIME_DIR. Log in over ssh as yourself and the session sets it
# for you, which is why this is invisible most of the time. Run the script any
# other way — `su - someone` from root, a provisioning tool, cron — and it is
# unset, and every systemctl --user call below dies with
#
#   Failed to connect to user scope bus via local transport:
#   $DBUS_SESSION_BUS_ADDRESS and $XDG_RUNTIME_DIR not defined
#
# Enabling lingering above is what starts the user manager and creates the
# directory, so by here it either exists or is seconds away.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
for _ in $(seq 1 30); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 1; done
[ -S "$XDG_RUNTIME_DIR/bus" ] || die "no user bus at $XDG_RUNTIME_DIR/bus after 30s.
       The per-user systemd instance is not running, so the services cannot be
       installed. 'loginctl enable-linger $USER' as root, then re-run."

systemctl --user daemon-reload
systemctl --user enable --now theta-dev-backend.service theta-dev-worker.service theta-dev-nextjs.service >/dev/null
echo "  backend / worker / nextjs enabled and started"

# ---------------------------------------------------------------- caddy
say "Caddy for $DOMAIN"
sudo tee /etc/caddy/Caddyfile >/dev/null <<CADDY
# $DOMAIN — a Theta DEVELOPMENT box. Written by scripts/setup-dev-box.sh.
#
# :$FRONTEND_PORT is Next.js in dev mode (theta-dev-nextjs.service); it proxies
# /api/v1 to the Fastify backend on :$BACKEND_PORT (theta-dev-backend.service).
# Background jobs and transcodes run in theta-dev-worker.service.
#
# This is NOT stage. stage.theta.dk lives on its own machine and is deployed
# with theta-internal/scripts/redeploy-stage.sh; do not add a block for it here.
$DOMAIN {
    reverse_proxy localhost:$FRONTEND_PORT
}
CADDY
sudo caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
  || die "the generated Caddyfile did not validate."

if [ "$DNS_OK" = "1" ]; then
  sudo systemctl enable --now caddy
  sudo systemctl reload caddy 2>/dev/null || sudo systemctl restart caddy
else
  sudo systemctl stop caddy 2>/dev/null || true
  sudo systemctl disable caddy 2>/dev/null || true
  warn "Caddy is installed and configured but left STOPPED, because $DOMAIN
         does not point here yet. After the A record lands:
             sudo systemctl enable --now caddy"
fi

# ---------------------------------------------------------------- verify
say "Verifying"
for _ in $(seq 1 60); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$BACKEND_PORT/health" || true)" = "200" ] && break
  sleep 2
done
echo "  backend  /health            $(curl -s "http://127.0.0.1:$BACKEND_PORT/health" || echo FAILED)"
for _ in $(seq 1 90); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$FRONTEND_PORT/" || true)" != "000" ] && break
  sleep 2
done
echo "  frontend /                  $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$FRONTEND_PORT/")"
for u in backend worker nextjs; do
  printf '  %-24s %s\n' "theta-dev-$u" "$(systemctl --user is-active "theta-dev-$u.service")"
done

if [ "$DNS_OK" = "1" ]; then
  echo "  waiting for the certificate (first run takes a few seconds)..."
  for _ in $(seq 1 40); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$DOMAIN/api/v1/meta" || echo 000)" = "200" ] && break
    sleep 3
  done
  echo "  https://$DOMAIN/api/v1/meta  $(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$DOMAIN/api/v1/meta")  (200 = the contract is being served)"
  echo "  https://$DOMAIN/api/v1/notifications  $(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://$DOMAIN/api/v1/notifications")  (401 = the auth hook ran, which is healthy)"
fi

cat <<DONE

$(printf '\033[1m==> Your box is at https://%s\033[0m' "$DOMAIN")

Edits to the working tree are live: node --watch restarts the backend and the
worker, next dev reloads the frontend. There is no deploy step on this box.

  systemctl --user restart theta-dev-backend    # after changing backend/.env
  journalctl --user -u theta-dev-backend -f     # logs (also -nextjs, -worker)
  git pull && pnpm install && (cd backend && pnpm install && pnpm db:migrate)

The database ($DB_NAME) starts EMPTY. To develop against stage's data instead
(team only — the script lives in the private theta-internal repo), from this
checkout:

  ../theta-internal/scripts/sync-from-stage.sh --scrub-emails

Read-only against stage, and it empties the job queue, push subscriptions,
sessions and reset tokens before you can drain them at real people.

To get an account you can sign in as:

  ./scripts/setup-dev-box.sh $DOMAIN --skip-packages --seed you@example.com somepassword

THETA_EMAILS_ENABLED=0 in backend/.env. Leave it. If you ever point this box at
a copy of real data, that flag is the only thing standing between a job runner
and a mail to an actual member.

When the change works here, it goes to stage the normal way — a PR to main,
then theta-internal/scripts/redeploy-stage.sh on the stage host. Stage is shared QA; it is not
where you find out whether your branch compiles.
DONE

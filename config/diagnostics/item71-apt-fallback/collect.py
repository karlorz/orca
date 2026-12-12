#!/usr/bin/env python3
"""Execute the sealed APT shell body in isolated GitHub-only fixtures."""

import hashlib
import json
import os
import platform
import selectors
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

BASE = 'bb0316e960842cc89b434a41e38b2e6cf1952e8b'
DIGEST = 'sha256:c664f8f86ed5a386b0a340d981b8f81714e21a8b9c73f658c4bea56aa179d54a'
IMAGE = 'ubuntu@' + DIGEST
CANDIDATE = 'f38b996847efa252dd8f151f984b5f930ed232c4fa5ef7419b95fdcbe150a37c'
BODY = 'c72c116bd5ebdae2dadf2fbca1ba4a27fe5859120271d7121f48397b464d58d5'
FIXTURES = {'apt-get': '4bc4ebfc045a59e714a2983fddc80f3ef360d4b869b347acf4dc86e43938f1f0',
            'descendant.sh': 'b44212614e5c5d90fc7d048ab29b2c3728a0f33fa87aa77ab399c3c8be6e3528'}
BRANCH = 'refs/heads/ci/item71-apt-fallback-diagnostic'
DIRECTORY = 'config/diagnostics/item71-apt-fallback'
WORKFLOW = '.github/workflows/fork-apt-fallback-diagnostic.yml'
FILES = [WORKFLOW] + [DIRECTORY + '/' + n for n in ('collect.py', 'apt-get', 'descendant.sh', 'Dockerfile.candidate')]
PACKAGES = ['build-essential', 'libwayland-dev', 'python3', 'libgtk-3-0', 'xvfb', 'xclip']
CROSS = {'amd64': ['gcc-aarch64-linux-gnu', 'libc6-dev-arm64-cross'], 'arm64': ['gcc-x86-64-linux-gnu', 'libc6-dev-amd64-cross']}
CONFIG = b'Acquire::Retries "2";\nAcquire::http::Timeout "15";\nAcquire::https::Timeout "15";\n'
LIMIT = 10 * 1024 * 1024
LOG_LIMIT = 1024 * 1024
OWNED = set()
STATE = {'cases': [], 'cleanup': [], 'started_utc': ''}
OUT = None
END = 0
SERIAL = 0


def utc():
    return datetime.now(timezone.utc).isoformat()


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')


def size():
    return sum(p.stat().st_size for p in OUT.rglob('*') if p.is_file())


def command(args, seconds, label, deadline=None, allowed=(0,), cleanup=False):
    global SERIAL
    SERIAL += 1
    log = OUT / 'commands' / ('%03d-%s.log' % (SERIAL, label))
    log.parent.mkdir(exist_ok=True)
    stop = min(time.monotonic() + seconds, END if cleanup else END - 30)
    if deadline is not None:
        stop = min(stop, deadline)
    check(stop > time.monotonic(), 'command budget exhausted: ' + label)
    data = bytearray()
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    selector = selectors.DefaultSelector()
    selector.register(proc.stdout, selectors.EVENT_READ)
    try:
        with log.open('wb') as stream:
            while selector.get_map():
                check(time.monotonic() < stop, 'command deadline: ' + label)
                for key, _ in selector.select(0.1):
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    room = min(LOG_LIMIT - len(data), LIMIT - 131072 - size())
                    stream.write(chunk[:max(0, room)])
                    stream.flush()
                    data.extend(chunk[:max(0, room)])
                    check(len(chunk) <= room, 'output cap: ' + label)
            proc.wait(timeout=max(0.1, stop - time.monotonic()))
        check(proc.returncode in allowed, 'exit %s from %s' % (proc.returncode, label))
        return bytes(data), proc.returncode
    finally:
        selector.close()
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
        proc.stdout.close()


def docker(*args, seconds=10, label='docker', deadline=None, allowed=(0,), cleanup=False):
    check(args and args[0] in ('pull', 'version', 'inspect', 'run', 'exec', 'cp', 'rm'), 'Docker verb refused')
    if args[0] == 'rm':
        check(len(args) == 3 and args[1] == '-f' and args[2] in OWNED, 'unowned container removal refused')
    return command(['docker', *args], seconds, label, deadline, allowed, cleanup)


def shell(name, text, label, deadline, seconds=10):
    return docker('exec', '-e', 'PATH=/usr/sbin:/usr/bin:/sbin:/bin', name, '/bin/sh', '-ec', text,
                  label=label, deadline=deadline, seconds=seconds)[0]


def remove(name):
    data, rc = docker('rm', '-f', name, seconds=5, label='cleanup', allowed=(0, 1), cleanup=True)
    check(rc == 0 or b'No such container' in data, 'owned container cleanup failed: ' + name)
    OWNED.remove(name)
    STATE['cleanup'].append(name)


def git(root, *args):
    return command(['git', '-C', str(root), *args], 10, 'git')[0].decode().strip()


def guard(root, temp):
    e = os.environ
    check(platform.system() == 'Linux' and platform.machine() == 'x86_64', 'requires Linux x64')
    for key, value in {'GITHUB_ACTIONS': 'true', 'GITHUB_REPOSITORY': 'karlorz/orca', 'GITHUB_EVENT_NAME': 'push',
                       'GITHUB_REF': BRANCH, 'GITHUB_RUN_ATTEMPT': '1'}.items():
        check(e.get(key) == value, 'environment guard: ' + key)
    sha, run = e.get('GITHUB_SHA', ''), e.get('GITHUB_RUN_ID', '')
    check(len(sha) == 40 and all(c in '0123456789abcdef' for c in sha) and run.isdigit(), 'invalid run identity')
    check(e.get('ITEM71_WORKFLOW_SHA') == sha, 'workflow/source revision mismatch')
    event = Path(e['GITHUB_EVENT_PATH']).read_bytes()
    check(len(event) <= LOG_LIMIT, 'event size cap')
    event = json.loads(event)
    check(event.get('ref') == BRANCH and event.get('after') == sha, 'event source/ref mismatch')
    check(event.get('created') is True and event.get('forced') is False and event.get('deleted') is False, 'requires first unforced branch creation')
    check(event.get('repository', {}).get('full_name') == 'karlorz/orca', 'event repository mismatch')
    check(Path(git(root, 'rev-parse', '--show-toplevel')).resolve() == root, 'wrong checkout')
    check(git(root, 'rev-parse', 'HEAD') == sha, 'checkout head mismatch')
    check(git(root, 'show', '-s', '--format=%P', 'HEAD') == BASE, 'requires exact sole parent')
    check(sorted(git(root, 'diff', '--name-status', '--no-renames', BASE, 'HEAD').splitlines()) == sorted('A\t' + p for p in FILES), 'requires exactly five added files')
    check(not git(root, 'status', '--porcelain=v1'), 'checkout must be clean')
    for path in FILES:
        check(git(root, 'ls-files', '-s', '--', path).startswith('100644 '), 'wrong file mode: ' + path)
    check(temp.is_dir() and not OUT.is_relative_to(root), 'output must be outside checkout')
    STATE['run'] = {'repository': 'karlorz/orca', 'id': run, 'attempt': 1, 'event': 'push', 'ref': BRANCH, 'source_sha': sha, 'workflow_sha': sha, 'parent': BASE}
    STATE['files'] = {p: digest((root / p).read_bytes()) for p in FILES}
    for name, expected in FIXTURES.items():
        check(STATE['files'][DIRECTORY + '/' + name] == expected, 'fixture byte mismatch: ' + name)
    return run


SETUP = '''mkdir -p /evidence /evidence/pristine-sources.list.d
cp /etc/apt/sources.list /evidence/pristine-sources.list
cp -a /etc/apt/sources.list.d/. /evidence/pristine-sources.list.d/
cp /etc/os-release /evidence/os-release
apt-config dump > /evidence/apt-config-before.txt
dpkg-query -W -f='${Package} ${Version}\\n' apt coreutils dash bash libc6 > /evidence/versions.txt
ls -l /bin/sh > /evidence/shell.txt
ls -l /etc/apt/trusted.gpg.d > /evidence/trust-before.txt
'''
POST = '''cp /etc/apt/sources.list /evidence/final.sources.list
if [ -f /etc/apt/apt.conf.d/99-orca-apt ]; then cp /etc/apt/apt.conf.d/99-orca-apt /evidence/final.config; fi
ls -A /var/lib/apt/lists > /evidence/final.lists
for p in /tmp/orca-apt-update.log /tmp/orca-sources.list.orig; do
  if [ -e "$p" ]; then basename "$p" >> /evidence/temp-files; fi
done
'''
OBSERVER = '''d=/evidence/HANG
for role in parent child; do
  pid=$(cat "$d/$role.pid")
  case "$pid" in ''|*[!0-9]*) exit 71;; esac
  if [ -e "/proc/$pid/stat" ]; then cat "/proc/$pid/stat" > "$d/$role.observed"; else printf absent > "$d/$role.observed"; fi
done
wc -c < "$d/heartbeat" > "$d/heartbeat-before"
sleep 3
wc -c < "$d/heartbeat" > "$d/heartbeat-after"
date +%s > "$d/observed-at"
'''


def sources(arch, pristine):
    if arch == 'arm64':
        official = b'deb http://ports.ubuntu.com/ubuntu-ports/ focal main universe\ndeb http://ports.ubuntu.com/ubuntu-ports/ focal-security main universe\n'
    else:
        official = pristine
    mit = official
    for a, b in [(b'http://archive.ubuntu.com/ubuntu', b'http://mirrors.mit.edu/ubuntu'),
                 (b'http://security.ubuntu.com/ubuntu', b'http://mirrors.mit.edu/ubuntu'),
                 (b'http://ports.ubuntu.com/ubuntu-ports', b'http://mirrors.mit.edu/ubuntu-ports')]:
        mit = mit.replace(a, b)
    check(mit != official and b'mirrors.mit.edu' not in official, 'distinct official/MIT sources unavailable')
    return official, mit


# Each tuple fixes outcomes for official update/install and MIT update/install.
CASES = [
    ('official-success', 'amd64', ('clean', 'clean', 'deny', 'deny'), 0, [('update', 'official', '0'), ('install', 'official', '0')]),
    ('update-fail', 'amd64', ('fail', 'deny', 'clean', 'clean'), 0, [('update', 'official', '100'), ('update', 'mit', '0'), ('install', 'mit', '0')]),
    ('warning-success', 'amd64', ('warn', 'deny', 'clean', 'clean'), 0, [('update', 'official', '0'), ('update', 'mit', '0'), ('install', 'mit', '0')]),
    ('install-fail', 'amd64', ('clean', 'fail', 'clean', 'clean'), 0, [('update', 'official', '0'), ('install', 'official', '100'), ('update', 'mit', '0'), ('install', 'mit', '0')]),
    ('both-fail', 'amd64', ('fail', 'deny', 'fail', 'deny'), 100, [('update', 'official', '100'), ('update', 'mit', '100')]),
    ('unsupported', 'mips64', ('deny', 'deny', 'deny', 'deny'), 100, []),
    ('simulated-arm64', 'arm64', ('fail', 'deny', 'clean', 'clean'), 0, [('update', 'official', '100'), ('update', 'mit', '0'), ('install', 'mit', '0')]),
    ('update-deadline', 'amd64', ('hang', 'deny', 'clean', 'clean'), 0, [('update', 'official', None), ('update', 'mit', '0'), ('install', 'mit', '0')]),
    ('install-deadline', 'amd64', ('clean', 'hang', 'deny', 'deny'), 100, [('update', 'official', '0'), ('install', 'official', None)]),
]


def read(path):
    return path.read_text().strip() if path.is_file() else None


def identity(text):
    fields = text[text.rfind(')') + 2:].split()
    check(len(fields) >= 20 and fields[19].isdigit(), 'invalid process identity')
    return fields[0], fields[19]


def verify(ev, expected, arch, rc, official, mit, log, number, slug):
    release = dict(line.split('=', 1) for line in (ev / 'os-release').read_text().splitlines() if '=' in line)
    check(release.get('ID') == 'ubuntu' and release.get('VERSION_ID', '').strip('"') == '20.04', 'fixture base is not Ubuntu20.04')
    calls = int(read(ev / 'call-count') or '0')
    check(calls == len(expected), 'unexpected fixture calls')
    for n, (verb, route, status) in enumerate(expected, 1):
        prefix = ev / 'calls' / str(n)
        check(read(Path(str(prefix) + '.verb')) == verb and read(Path(str(prefix) + '.route')) == route, 'wrong fixture route/verb')
        check(read(Path(str(prefix) + '.exit')) == status, 'wrong fixture exit')
        check((ev / 'sources' / ('%d-before.list' % n)).read_bytes() == (official if route == 'official' else mit), 'source mapping changed')
        if verb == 'install':
            want = ['install', '-y', '--no-install-recommends'] + PACKAGES + CROSS[arch]
            check(Path(str(prefix) + '.argv').read_text().splitlines() == want, 'package argv changed')
            check(read(Path(str(prefix) + '.clean-marker')) == '1', 'install lacked clean index')
            check(Path(str(prefix) + '.installed').is_file() == (status == '0'), 'per-call install completion mismatch')
        else:
            check(read(ev / 'lists' / ('%d-before.txt' % n)) == '', 'stale indexes survived refresh')
    installed = ev / 'installed.marker'
    check(installed.is_file() == (rc == 0), 'installed state disagrees with result')
    last_route = expected[-1][1] if expected else 'official'
    check((ev / 'final.sources.list').read_bytes() == (official if last_route == 'official' else mit), 'final sources mismatch')
    if slug != 'unsupported':
        check((ev / 'final.config').read_bytes() == CONFIG, 'acquisition policy changed')
    if rc == 0:
        check(read(ev / 'final.lists') == '' and not (ev / 'temp-files').exists(), 'successful cleanup incomplete')
    if slug == 'unsupported':
        check(b'Unsupported TARGETARCH: mips64' in log, 'unsupported architecture rejection missing')
        check(not (ev / 'final.config').exists() and not (ev / 'temp-files').exists(), 'unsupported architecture performed acquisition setup')
    if number == 3:
        check(b'W: Failed to fetch' in log and b'log check 0' in log, 'warning-success rejection missing')
    if number in (8, 9):
        check(b'exit 137' in log, 'production deadline status missing')
        d = ev / ('hang-1' if number == 8 else 'hang-2')
        observations = {}
        for role in ('parent', 'child'):
            before = identity((d / (role + '.stat')).read_text())
            observed = read(d / (role + '.observed'))
            check(observed is not None, 'process observer missing')
            after = None if observed == 'absent' else identity(observed)
            check(after is None or after[1] != before[1] or after[0] == 'Z', 'timed-out process still active')
            observations[role] = 'absent' if after is None else ('reused' if after[1] != before[1] else 'zombie')
        check(0 <= int(read(d / 'canary_at')) - int(read(d / 'last-beat')) <= 5, 'descendant stopped before production timeout')
        check(int(read(d / 'heartbeat-before')) > 0 and read(d / 'heartbeat-before') == read(d / 'heartbeat-after'), 'heartbeat continued after timeout')
        check(int(read(d / 'observed-at')) >= int(read(d / 'canary_at')) and not (d / 'canary').exists(), 'delayed canary not stopped')
        if number == 9:
            check(b'APT route: mit' not in log, 'install timeout attempted fallback')
        return observations
    return {}


def run_case(number, spec, root, fixture_root, body, run):
    slug, arch, outcomes, expected_rc, expected = spec
    deadline = time.monotonic() + ({8: 95, 9: 215}.get(number, 20))
    started = time.monotonic()
    name = 'item71-apt-%s-1-%d' % (run, number)
    fix = fixture_root / str(number)
    case_out = OUT / 'cases' / ('%02d-%s' % (number, slug))
    fix.mkdir()
    case_out.mkdir(parents=True)
    (fix / 'bin').mkdir()
    (fix / 'expect').mkdir()
    for f in ('apt-get', 'descendant.sh'):
        shutil.copyfile(root / DIRECTORY / f, fix / 'bin' / f)
        (fix / 'bin' / f).chmod(0o755)
    (fix / 'candidate').write_bytes((root / DIRECTORY / 'Dockerfile.candidate').read_bytes())
    (fix / 'body').write_bytes(body)
    scenario = dict(zip(('update_official', 'install_official', 'update_mit', 'install_mit'), outcomes))
    scenario['canary_delay'] = str(62 if number == 8 else 182)
    (fix / 'scenario.env').write_text(''.join('%s=%s\n' % pair for pair in scenario.items()))
    existing, existing_rc = docker('inspect', name, label='name-precheck', deadline=deadline, allowed=(0, 1))
    check(existing_rc == 1 and b'No such' in existing, 'existing container name refused')
    OWNED.add(name)
    try:
        docker('run', '-d', '--name', name, '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
               '--pids-limit', '64', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '-v', str(fix) + ':/fixture:ro',
               IMAGE, '/bin/sh', '-c', 'while :; do sleep 1; done', label='start', deadline=deadline)
        raw = docker('inspect', '--format', '{{json .HostConfig}}', name, label='isolation', deadline=deadline)[0]
        cfg = json.loads(raw)
        check(cfg['NetworkMode'] == 'none' and cfg['CapDrop'] == ['ALL'] and any(x in ('no-new-privileges', 'no-new-privileges:true') for x in cfg['SecurityOpt']), 'container security mismatch')
        check(cfg['PidsLimit'] == 64 and cfg['Memory'] == cfg['MemorySwap'] == 268435456 and cfg['NanoCpus'] == 1000000000, 'container resources mismatch')
        check(cfg['Binds'] == [str(fix) + ':/fixture:ro'], 'unexpected container mounts')
        shell(name, SETUP, 'base-config', deadline)
        docker('cp', name + ':/evidence/pristine-sources.list', str(case_out / 'pristine.sources'), label='pristine-copy', deadline=deadline)
        pristine = (case_out / 'pristine.sources').read_bytes()
        official, mit = sources(arch, pristine)
        (case_out / 'official.sources').write_bytes(official)
        (case_out / 'mit.sources').write_bytes(mit)
        (fix / 'expect' / 'official.sources.list').write_bytes(official)
        (fix / 'expect' / 'route.hashes').write_text('official=%s\nmit=%s\n' % (digest(official), digest(mit)))
        target = arch if arch in CROSS else 'amd64'
        (fix / 'expect' / 'install.argv').write_text('\n'.join(['install', '-y', '--no-install-recommends'] + PACKAGES + CROSS[target]) + '\n')
        (fix / 'expect' / 'cross.txt').write_text('\n'.join(CROSS[target]) + '\n')
        shell(name, 'rm -f /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources\ncp /fixture/expect/official.sources.list /etc/apt/sources.list\n: > /var/lib/apt/lists/item71-stale.marker\nsha256sum /fixture/body /fixture/candidate', 'prepare', deadline)
        hashes = shell(name, 'sha256sum /fixture/body /fixture/candidate', 'body-hashes', deadline).decode().splitlines()
        check(hashes == [BODY + '  /fixture/body', CANDIDATE + '  /fixture/candidate'], 'in-container tested bytes differ')
        log, rc = docker('exec', '-e', 'PATH=/fixture/bin:/usr/sbin:/usr/bin:/sbin:/bin', '-e', 'TARGETARCH=' + arch,
                         name, '/bin/sh', '-c', body.decode(), label='product', deadline=deadline,
                         seconds={8: 75, 9: 195}.get(number, 10), allowed=(0, 100))
        check(rc == expected_rc, 'unexpected product exit')
        shell(name, POST, 'post-state', deadline)
        if number in (8, 9):
            shell(name, OBSERVER.replace('HANG', 'hang-1' if number == 8 else 'hang-2'), 'process-observer', deadline)
        docker('cp', name + ':/evidence', str(case_out / 'evidence'), label='evidence', deadline=deadline)
        check(size() < LIMIT - 131072, 'evidence size cap')
        observations = verify(case_out / 'evidence', expected, target, rc, official, mit, log, number, slug)
        return {'case': number, 'name': slug, 'status': 'passed', 'product_exit': rc, 'processes': observations, 'seconds': round(time.monotonic() - started, 3), 'simulated_arm64': number == 7}
    except Exception:
        print('::error::APT diagnostic case %d failed; preserving partial evidence' % number, flush=True)
        if not (case_out / 'evidence').exists():
            try:
                docker('cp', name + ':/evidence', str(case_out / 'evidence'), seconds=5, label='partial-evidence')
            except Exception as partial:
                save(case_out / 'partial-copy-failure.json', {'error': str(partial)})
        raise
    finally:
        remove(name)
        shutil.rmtree(fix)


def main():
    global OUT, END
    END = time.monotonic() + 900
    root = Path(os.environ.get('GITHUB_WORKSPACE', '.')).resolve()
    temp = Path(os.environ.get('RUNNER_TEMP', '/nonexistent')).resolve()
    OUT = temp / 'item71-apt-artifact'
    fixture_root = temp / 'item71-apt-fixtures'
    check(not OUT.exists() and not fixture_root.exists(), 'existing output/fixture directories refused')
    OUT.mkdir()
    STATE['started_utc'] = utc()
    failed = None
    try:
        run = guard(root, temp)
        fixture_root.mkdir()
        candidate = (root / DIRECTORY / 'Dockerfile.candidate').read_bytes()
        check(digest(candidate) == CANDIDATE, 'sealed candidate mismatch')
        header = b'FROM ubuntu:20.04\nARG TARGETARCH\n# APT 2.0 can return success with incomplete indexes; reject refresh warnings before installing.\nRUN '
        check(candidate.startswith(header), 'sealed instruction header mismatch')
        body = candidate[len(header):]
        check(digest(body) == BODY, 'exact RUN body mismatch')
        STATE['candidate_sha256'], STATE['body_sha256'] = CANDIDATE, BODY
        STATE['runner'] = {'python': sys.version, 'platform': platform.platform(), 'machine': platform.machine()}
        docker('version', label='docker-version')
        docker('pull', IMAGE, seconds=180, label='pull')
        info = json.loads(docker('inspect', '--format', '{{json .}}', IMAGE, label='base-image')[0])
        check(info['Os'] == 'linux' and info['Architecture'] == 'amd64' and any(x.endswith('@' + DIGEST) for x in info['RepoDigests']), 'base digest/platform mismatch')
        STATE['base'] = {k: info[k] for k in ('Id', 'Os', 'Architecture', 'RepoDigests')}
        for number, spec in enumerate(CASES, 1):
            STATE['active_case'] = number
            STATE['cases'].append(run_case(number, spec, root, fixture_root, body, run))
            save(OUT / 'run.json', STATE)
    except Exception as exc:
        failed = str(exc)
        print('::error::APT diagnostic failed: ' + failed.replace('\n', ' '), flush=True)
    finally:
        for name in list(OWNED):
            try:
                remove(name)
            except Exception as exc:
                failed = (failed or '') + '; cleanup: ' + str(exc)
        if fixture_root.exists():
            shutil.rmtree(fixture_root)
    STATE['finished_utc'] = utc()
    STATE['status'] = 'failed' if failed else 'accepted'
    if size() >= LIMIT - 131072:
        failed = failed or 'artifact cap before final manifest'
        for path in sorted((p for p in OUT.rglob('*') if p.is_file()), key=lambda p: p.stat().st_size, reverse=True):
            if size() < LIMIT - 131072:
                break
            removed = path.stat().st_size
            with path.open('wb'):
                pass
            STATE.setdefault('omitted_oversize_evidence', []).append({'path': str(path.relative_to(OUT)), 'bytes': removed})
    STATE['status'] = 'failed' if failed else 'accepted'
    if failed:
        STATE['failure'] = failed
    save(OUT / ('failure.json' if failed else 'accepted-manifest.json'), STATE)
    checksums = {str(p.relative_to(OUT)): digest(p.read_bytes()) for p in OUT.rglob('*') if p.is_file()}
    save(OUT / 'checksums.json', checksums)
    check(size() <= LIMIT, 'final artifact cap')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())

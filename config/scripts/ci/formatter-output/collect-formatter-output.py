#!/usr/bin/env python3
"""Collect one pinned formatter result on a GitHub-hosted runner."""

import argparse
import base64
import hashlib
import http.client
import io
import json
import os
import platform
import re
import resource
import signal
import ssl
import subprocess
import sys
import tarfile
import time
from datetime import datetime, timezone
from pathlib import Path

REPO = 'karlorz/orca'
REF = 'refs/heads/ci/item71-formatter-output'
SOURCE = 'b3cc85cddf0f88dd612781e033000303a70be078'
TREE = 'da9be1e2c4a6632369915eae9aab6198c23ff6c2'
BASE = 'c1826e7de557fa0cb9862620bfb102f61cf0e794'
WORKFLOW = '.github/workflows/fork-formatter-output.yml'
DRIVER = 'config/scripts/ci/formatter-output/collect-formatter-output.py'
TARGET = 'config/scripts/fork-linux-validation-provenance.test.mjs'
INPUTS = {
    TARGET: '615f9cf4685038622895f108cc60563e875562d84d23a300801a446fb9d8476f',
    '.oxfmtrc.json': '924d1aded025641855ecfbc8f819c86e3685cede0e5ad6cfaa23cb225f1c8f70',
    'pnpm-lock.yaml': '5377920ac211653598b5aa67ee448749e5f66a5730b91ca6c932634706262288',
    'package.json': '7911fd2a0fbbf011e96078e5f0f8bd9f88ab470b179abbe76514b2062e3c392f'
}
PACKAGES = [
    ('oxfmt', '0.79.0', '/oxfmt/-/oxfmt-0.79.0.tgz',
     '92iLHGxAgtYk6jLp/1ZBnEeABveNduHZgMDQj7tyqO9iafuJG3q+YHJq0R5Aa4YT+E6xswMQXdmPZYMwynS8ig=='),
    ('@oxfmt/binding-linux-arm64-gnu', '0.79.0',
     '/@oxfmt/binding-linux-arm64-gnu/-/binding-linux-arm64-gnu-0.79.0.tgz',
     'XhRehATEWjwX7VVEgDUD+7pfHYncQIJaEU0qsHvEKtu9XX0QYzcKvXhU9+URfiGX9WRh3wy2Ow+YCc3EeHtImg=='),
    ('tinypool', '2.2.0', '/tinypool/-/tinypool-2.2.0.tgz',
     'jBrmx4lYmaC9k/mgPbylxs7kBUxHtD8256up+HjLaDFfXScKJQyil+SWXSvhAtT7XHo+yTVlpB81PGmHP8oLSQ==')
]
BINDINGS = (
    'android-arm-eabi android-arm64 darwin-arm64 darwin-x64 freebsd-x64 '
    'linux-arm-gnueabihf linux-arm-musleabihf linux-arm64-gnu linux-arm64-musl '
    'linux-ppc64-gnu linux-riscv64-gnu linux-riscv64-musl linux-s390x-gnu '
    'linux-x64-gnu linux-x64-musl openharmony-arm64 win32-arm64-msvc '
    'win32-ia32-msvc win32-x64-msvc'
).split()
MIB = 1024 * 1024
CHILD_ENV = {key: os.environ[key] for key in ('PATH', 'HOME', 'LANG', 'LC_ALL') if key in os.environ}
CHILD_ENV['NAPI_RS_ENFORCE_VERSION_CHECK'] = '1'
COMMANDS = []


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def read_file(path, cap=8 * MIB):
    require(path.is_file() and not path.is_symlink(), 'Expected regular file')
    require(path.stat().st_size <= cap, 'Input size cap exceeded')
    data = path.read_bytes()
    require(len(data) <= cap, 'Input changed while reading')
    return data


def git(root, *args):
    result = subprocess.run(['git', *args], cwd=root, env=CHILD_ENV,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    require(result.returncode == 0, 'Git inspection failed')
    return result.stdout


def request(host, path, cap):
    connection = http.client.HTTPSConnection(host, timeout=20, context=ssl.create_default_context())
    start = time.monotonic()
    try:
        connection.request('GET', path, headers={'User-Agent': 'item71-formatter-output',
                                                'Accept-Encoding': 'identity'})
        response = connection.getresponse()
        require(response.status == 200, 'HTTPS status ' + str(response.status) + ' from ' + host)
        data = bytearray()
        while True:
            require(time.monotonic() - start < 90, 'Download deadline exceeded')
            chunk = response.read(65536)
            if not chunk:
                break
            data.extend(chunk)
            require(len(data) <= cap, 'Download size cap exceeded')
        return bytes(data)
    finally:
        connection.close()


def check_pr():
    value = json.loads(request('api.github.com', '/repos/karlorz/orca/pulls/61', 2 * MIB))
    state = {'state': value['state'], 'draft': value['draft'],
             'head': value['head']['sha'], 'base': value['base']['sha']}
    require(state == {'state': 'open', 'draft': False, 'head': SOURCE, 'base': BASE},
            'PR61 identity changed')
    return state


def extract(data, destination):
    destination.mkdir(parents=True, exist_ok=False)
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        members = archive.getmembers()
        require(len(members) <= 10000, 'Archive entry cap exceeded')
        names = set()
        files = []
        total = 0
        for member in members:
            raw = member.name.rstrip('/')
            parts = raw.split('/')
            require(raw and '\\' not in raw and '\x00' not in raw and
                    parts[0] == 'package' and all(p not in ('', '.', '..') for p in parts),
                    'Unsafe archive path')
            require(raw not in names, 'Duplicate archive entry')
            names.add(raw)
            require(member.isdir() or member.isfile(), 'Archive links or special files rejected')
            require(member.size >= 0, 'Negative archive entry size')
            if member.isdir():
                require(member.size == 0, 'Directory data rejected')
                continue
            require(len(parts) > 1, 'Invalid archive root file')
            total += member.size
            require(total <= 100 * MIB, 'Expanded tool cap exceeded')
            files.append((member, parts[1:]))
        for member, parts in files:
            target = destination.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            require(not target.exists(), 'Archive path conflict')
            source = archive.extractfile(member)
            require(source is not None, 'Archive member unreadable')
            with source, target.open('xb') as output:
                count = 0
                while True:
                    chunk = source.read(65536)
                    if not chunk:
                        break
                    count += len(chunk)
                    require(count <= member.size, 'Archive entry overflow')
                    output.write(chunk)
                require(count == member.size, 'Archive entry truncated')
    return total


def assemble_tools(temp):
    tools = temp / 'item71-formatter-tools' / 'node_modules'
    tools.mkdir(parents=True, exist_ok=False)
    evidence = []
    total = 0
    for name, version, url_path, integrity in PACKAGES:
        data = request('registry.npmjs.org', url_path, 25 * MIB)
        actual = base64.b64encode(hashlib.sha512(data).digest()).decode('ascii')
        require(actual == integrity, 'Locked package integrity mismatch')
        destination = tools.joinpath(*name.split('/'))
        expanded = extract(data, destination)
        total += expanded
        require(total <= 100 * MIB, 'Aggregate expanded tool cap exceeded')
        package = json.loads(read_file(destination / 'package.json', MIB))
        require(package.get('name') == name and package.get('version') == version,
                'Package identity mismatch')
        if name == 'oxfmt':
            require(package.get('dependencies') == {'tinypool': '2.2.0'}, 'Dependency map changed')
            expected = {'@oxfmt/binding-' + binding: '0.79.0' for binding in BINDINGS}
            require(package.get('optionalDependencies') == expected, 'Binding map changed')
            require(package.get('bin') == {'oxfmt': 'bin/oxfmt'}, 'CLI entry changed')
        else:
            require(not package.get('dependencies') and not package.get('optionalDependencies'),
                    'Unexpected transitive dependencies')
        if name.startswith('@oxfmt/'):
            require(package.get('os') == ['linux'] and package.get('cpu') == ['arm64'] and
                    package.get('libc') == ['glibc'], 'Binding platform mismatch')
            require(package.get('main') == 'oxfmt.linux-arm64-gnu.node', 'Binding entry changed')
        evidence.append({'name': name, 'version': version, 'url': 'https://registry.npmjs.org' + url_path,
                         'sha512': 'sha512-' + integrity, 'sha256': digest(data),
                         'compressedBytes': len(data), 'expandedBytes': expanded})
    return tools / 'oxfmt' / 'bin' / 'oxfmt', evidence


def limit_output():
    resource.setrlimit(resource.RLIMIT_FSIZE, (MIB, MIB))


def command(output, label, argv, source, expected):
    stdout_path = output / (label + '.stdout.log')
    stderr_path = output / (label + '.stderr.log')
    started = timestamp()
    with stdout_path.open('xb') as stdout, stderr_path.open('xb') as stderr:
        process = subprocess.Popen(argv, cwd=source, env=CHILD_ENV, stdout=stdout,
                                   stderr=stderr, start_new_session=True, preexec_fn=limit_output)
        try:
            code = process.wait(timeout=60)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=10)
            raise RuntimeError('Command timeout')
    require(stdout_path.stat().st_size + stderr_path.stat().st_size <= MIB, 'Command log cap exceeded')
    COMMANDS.append({'label': label, 'argv': [str(v) for v in argv], 'expected': expected,
                     'exitCode': code, 'startedAt': started, 'completedAt': timestamp()})
    require(code == expected, 'Unexpected command exit: ' + label)
    return read_file(stdout_path, MIB).decode('utf-8', 'strict').strip()


def main():
    parser = argparse.ArgumentParser()
    for name in ('source', 'helper', 'output'):
        parser.add_argument('--' + name, required=True)
    args = parser.parse_args()
    source, helper, output = (Path(getattr(args, key)).resolve() for key in ('source', 'helper', 'output'))
    temp = Path(os.environ['RUNNER_TEMP']).resolve()
    expected_env = {'GITHUB_REPOSITORY': REPO, 'GITHUB_EVENT_NAME': 'push', 'GITHUB_REF': REF,
                    'GITHUB_RUN_ATTEMPT': '1', 'RUNNER_OS': 'Linux', 'RUNNER_ARCH': 'ARM64',
                    'RUNNER_ENVIRONMENT': 'github-hosted', 'GITHUB_SERVER_URL': 'https://github.com',
                    'GITHUB_API_URL': 'https://api.github.com'}
    require(all(os.environ.get(k) == v for k, v in expected_env.items()), 'Job environment mismatch')
    sha = os.environ['GITHUB_SHA']
    require(re.fullmatch('[0-9a-f]{40}', sha) is not None and
            os.environ.get('GITHUB_WORKFLOW_SHA') == sha and
            os.environ.get('GITHUB_WORKFLOW_REF') == REPO + '/' + WORKFLOW + '@' + REF and
            re.fullmatch('[1-9][0-9]*', os.environ.get('GITHUB_RUN_ID', '')) is not None,
            'Workflow identity mismatch')
    require(platform.system() == 'Linux' and platform.machine() == 'aarch64', 'Runtime architecture mismatch')
    require(source != helper and not source.is_relative_to(helper) and not helper.is_relative_to(source),
            'Checkout directories overlap')
    require(output == temp / 'item71-formatter-artifact' and not output.exists() and
            not output.is_relative_to(source) and not output.is_relative_to(helper), 'Output path mismatch')
    require(Path(__file__).resolve() == helper / DRIVER, 'Driver origin mismatch')
    output.mkdir()
    event = json.loads(read_file(Path(os.environ['GITHUB_EVENT_PATH']), 16 * MIB))
    require(event.get('repository', {}).get('full_name') == REPO and event.get('ref') == REF and
            event.get('created') is True and event.get('deleted') is False and
            event.get('forced') is False and event.get('before') == '0' * 40 and
            event.get('after') == sha, 'Expected a fresh non-forced helper branch push')
    require(git(helper, 'rev-parse', 'HEAD').decode().strip() == sha, 'Helper checkout mismatch')
    parents = git(helper, 'rev-list', '--parents', '-n', '1', 'HEAD').decode().split()
    require(parents == [sha, SOURCE], 'Expected exactly one fixed helper parent')
    changed = git(helper, 'diff', '--no-renames', '--name-status', 'HEAD^', 'HEAD').decode().splitlines()
    require(set(changed) == {'A\t' + WORKFLOW, 'A\t' + DRIVER} and len(changed) == 2,
            'Helper diff scope mismatch')
    helper_blobs = {}
    for path in (WORKFLOW, DRIVER):
        require(git(helper, 'show', 'HEAD:' + path) == read_file(helper / path), 'Helper worktree changed')
        helper_blobs[path] = git(helper, 'rev-parse', 'HEAD:' + path).decode().strip()
    require(not git(helper, 'status', '--porcelain', '--untracked-files=all'), 'Helper checkout dirty')
    require(git(source, 'rev-parse', 'HEAD').decode().strip() == SOURCE and
            git(source, 'rev-parse', 'HEAD^{tree}').decode().strip() == TREE, 'Source identity mismatch')
    require(not git(source, 'status', '--porcelain', '--untracked-files=all'), 'Source checkout dirty')
    for path, expected in INPUTS.items():
        require(digest(read_file(source / path)) == expected, 'Input checksum mismatch: ' + path)
    before = check_pr()
    node = temp / 'item71-node' / 'bin' / 'node'
    require(node.is_file() and not node.is_symlink(), 'Pinned Node executable missing')
    require(command(output, '00-node-version', [node, '--version'], source, 0) == 'v24.24.0', 'Node version mismatch')
    formatter, packages = assemble_tools(temp)
    cli = [node, formatter]
    version = command(output, '01-formatter-version', cli + ['--version'], source, 0)
    require(set(re.findall(r'\d+\.\d+\.\d+', version)) == {'0.79.0'}, 'Formatter version mismatch')
    original = read_file(source / TARGET, 2 * MIB)
    (output / 'original.mjs').write_bytes(original)
    command(output, '02-original-check', cli + ['--check', TARGET], source, 1)
    command(output, '03-write', cli + ['--write', TARGET], source, 0)
    formatted = read_file(source / TARGET, 2 * MIB)
    formatted.decode('utf-8', 'strict')
    require(formatted and b'\x00' not in formatted and original.endswith(b'\n') == formatted.endswith(b'\n') and
            (b'\r\n' in original) == (b'\r\n' in formatted), 'Formatted text invariant failed')
    diff_args = ('diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '--', TARGET)
    patch = git(source, *diff_args)
    require(patch and patch.count(b'diff --git ') == 1 and b'GIT binary patch' not in patch,
            'Expected one nonempty text diff')
    command(output, '04-formatted-check', cli + ['--check', TARGET], source, 0)
    command(output, '05-repeat-write', cli + ['--write', TARGET], source, 0)
    command(output, '06-repeat-check', cli + ['--check', TARGET], source, 0)
    require(read_file(source / TARGET, 2 * MIB) == formatted and git(source, *diff_args) == patch,
            'Formatter output is not stable')
    require(git(source, 'status', '--porcelain', '--untracked-files=all').decode().splitlines() == [' M ' + TARGET],
            'Unexpected source changes')
    require(not git(source, 'diff', '--cached', '--name-only'), 'Unexpected staged source changes')
    require(not git(source, 'diff', '--summary'), 'Source mode or type changed')
    require(git(source, 'rev-parse', 'HEAD').decode().strip() == SOURCE and
            git(source, 'rev-parse', 'HEAD^{tree}').decode().strip() == TREE, 'Source moved')
    for path, expected in INPUTS.items():
        if path != TARGET:
            require(digest(read_file(source / path)) == expected, 'Non-target input changed')
    after = check_pr()
    (output / 'formatted.mjs').write_bytes(formatted)
    (output / 'patch.diff').write_bytes(patch)
    labels = [item['label'] for item in COMMANDS]
    allowed = {'original.mjs', 'formatted.mjs', 'patch.diff'} | {
        label + suffix for label in labels for suffix in ('.stdout.log', '.stderr.log')
    }
    require({p.name for p in output.iterdir()} == allowed, 'Artifact path allowlist mismatch')
    files = {p.name: {'sha256': digest(read_file(p)), 'bytes': p.stat().st_size} for p in output.iterdir()}
    manifest = {'accepted': True, 'createdAt': timestamp(), 'repository': REPO,
                'source': {'sha': SOURCE, 'tree': TREE, 'files': INPUTS, 'target': TARGET},
                'helper': {'sha': sha, 'tree': git(helper, 'rev-parse', 'HEAD^{tree}').decode().strip(),
                           'parent': SOURCE, 'blobs': helper_blobs},
                'workflow': {k: os.environ.get(k, '') for k in ('GITHUB_WORKFLOW_SHA', 'GITHUB_WORKFLOW_REF',
                             'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'GITHUB_JOB', 'GITHUB_EVENT_NAME')},
                'runner': {'os': platform.system(), 'arch': platform.machine(), 'python': platform.python_version(),
                           'image': os.environ.get('ImageOS', ''), 'imageVersion': os.environ.get('ImageVersion', ''),
                           'node': 'v24.24.0', 'nodeArchiveSha256': '1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31'},
                'pr61': {'before': before, 'after': after}, 'packages': packages,
                'commands': COMMANDS, 'files': files}
    data = json.dumps(manifest, indent=2, sort_keys=True).encode() + b'\n'
    require(sum(p.stat().st_size for p in output.iterdir()) + len(data) <= 10 * MIB, 'Artifact cap exceeded')
    (output / 'manifest.json').write_bytes(data)
    print('Accepted deterministic formatter output: ' + digest(formatted))


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        print('Formatter output failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        print('Formatter output failed: ' + type(error).__name__, file=sys.stderr)
        sys.exit(1)

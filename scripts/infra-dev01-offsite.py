#!/usr/bin/env python3
"""Mirror the existing encrypted DEV backup to the existing Dokploy R2 destination.

No backup generation here. Credentials are read/decrypted in memory; only the
exclusive pedehub/supabase-dev prefix is writable/prunable by this program.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlparse

ROOT = Path('/var/backups/pedehub-supabase-dev')
STATE = ROOT / 'offsite-status.json'
PREFIX = 'pedehub/supabase-dev/'
ARCHIVE = re.compile(r'^infra-dev01_(\d{8}T\d{6}Z)\.tar\.gz\.gpg$')


def run(args, **kwargs):
    result = subprocess.run(args, capture_output=True, **kwargs)
    if result.returncode:
        # Do not echo rclone/Docker diagnostics, which can contain connection data.
        raise RuntimeError('command failed: ' + Path(args[0]).name)
    return result.stdout


def credentials():
    names = run(['docker', 'ps', '--filter', 'name=dokploy.1.', '--format', '{{.Names}}']).decode().splitlines()
    if len(names) != 1:
        raise RuntimeError('Dokploy identity is ambiguous')
    pg = run(['docker', 'ps', '--filter', 'name=dokploy-postgres.1.', '--format', '{{.Names}}']).decode().splitlines()
    if len(pg) != 1:
        raise RuntimeError('Dokploy database identity is ambiguous')
    query = """SELECT json_agg(json_build_object('accessKey',"accessKey",'secretAccessKey',"secretAccessKey",'bucket',bucket,'region',region,'endpoint',endpoint)) FROM destination WHERE name='R2 backup gestor' AND bucket='backup';"""
    rows = json.loads(run(['docker', 'exec', pg[0], 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'dokploy', '-d', 'dokploy', '-c', query]))
    if not rows or len(rows) != 1:
        raise RuntimeError('Expected existing R2 destination was not found uniquely')
    record = rows[0]
    endpoint = urlparse(record['endpoint'])
    if endpoint.scheme != 'https' or not endpoint.hostname.endswith('.r2.cloudflarestorage.com') or endpoint.username or endpoint.password or endpoint.path not in ('', '/') or endpoint.query or endpoint.fragment:
        raise RuntimeError('R2 endpoint identity mismatch')
    # Use the running Dokploy encryption secret without copying it out of its container.
    program = r"""const fs=require('fs'),c=require('crypto'),v=JSON.parse(fs.readFileSync(0,'utf8'));const s=process.env.ENCRYPTION_KEY||(process.env.ENCRYPTION_KEY_FILE?fs.readFileSync(process.env.ENCRYPTION_KEY_FILE,'utf8').trim():null)||(process.env.BETTER_AUTH_SECRET_FILE?fs.readFileSync(process.env.BETTER_AUTH_SECRET_FILE,'utf8').trim():null);if(!s)throw Error('Missing secret');const k=c.createHmac('sha256',s).update('dokploy:db-encryption:v1').digest();for(const n of ['accessKey','secretAccessKey']){if(v[n].startsWith('enc:v1:')){const b=Buffer.from(v[n].slice(7),'base64'),d=c.createDecipheriv('aes-256-gcm',k,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));v[n]=Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');}}process.stdout.write(JSON.stringify(v));"""
    record = json.loads(run(['docker', 'exec', '-i', '-u', '0', names[0], 'node', '-e', program], input=json.dumps(record).encode()))
    env = {**os.environ, 'RCLONE_S3_PROVIDER': 'Cloudflare', 'RCLONE_S3_ENDPOINT': record['endpoint'],
           'RCLONE_S3_REGION': record['region'] or 'auto', 'RCLONE_S3_ACCESS_KEY_ID': record['accessKey'],
           'RCLONE_S3_SECRET_ACCESS_KEY': record['secretAccessKey'], 'RCLONE_S3_FORCE_PATH_STYLE': 'true', 'RCLONE_S3_NO_CHECK_BUCKET': 'true',
           'RCLONE_TIMEOUT': '30s', 'RCLONE_CONTIMEOUT': '15s', 'RCLONE_RETRIES': '2', 'RCLONE_LOW_LEVEL_RETRIES': '2'}
    return env


def remote(name=''):
    if name and not ARCHIVE.fullmatch(name):
        raise ValueError('Foreign backup name rejected')
    return ':s3:backup/' + PREFIX + name


def sha256(file):
    digest = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def mirror(file, env):
    file = file.resolve(strict=True)
    if file.parent != ROOT.resolve() or not ARCHIVE.fullmatch(file.name) or file.is_symlink():
        raise ValueError('Only owned encrypted backup files are accepted')
    expected = sha256(file)
    declared = (file.parent / (file.name + '.sha256')).read_text().split()[0]
    if expected != declared:
        raise RuntimeError('Local checksum mismatch')
    run(['rclone', '--config', '/dev/null', 'copyto', str(file), remote(file.name), '--immutable'], env=env, timeout=600)
    # Validate downloaded bytes; an ETag or uploaded metadata alone is insufficient.
    child = subprocess.Popen(['rclone', '--config', '/dev/null', 'cat', remote(file.name)], env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    digest, count = hashlib.sha256(), 0
    try:
        for chunk in iter(lambda: child.stdout.read(1024 * 1024), b''):
            digest.update(chunk)
            count += len(chunk)
        code = child.wait(timeout=600)
    finally:
        if child.poll() is None:
            child.kill()
    if code or count != file.stat().st_size or digest.hexdigest() != expected:
        raise RuntimeError('External backup verification failed')
    return {'archive': file.name, 'bytes': count, 'sha256': expected}


def retention_plan(names, now, days, minimum):
    owned = sorted({name for name in names if ARCHIVE.fullmatch(name)}, reverse=True)
    protected = set(owned[:minimum])
    cutoff = now - dt.timedelta(days=days)
    return [name for name in owned if name not in protected and dt.datetime.strptime(ARCHIVE.fullmatch(name)[1], '%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc) < cutoff]


def prune(env, now):
    listing = json.loads(run(['rclone', '--config', '/dev/null', 'lsjson', remote(), '--files-only'], env=env, timeout=60))
    external = retention_plan([item['Path'] for item in listing if not item.get('IsDir')], now, 30, 7)
    for name in external:
        run(['rclone', '--config', '/dev/null', 'deletefile', remote(name)], env=env, timeout=60)
    local = retention_plan([file.name for file in ROOT.iterdir() if file.is_file() and not file.is_symlink()], now, 7, 3)
    for name in local:
        (ROOT / name).unlink()
        (ROOT / (name + '.sha256')).unlink(missing_ok=True)
    return {'externalRemoved': len(external), 'localRemoved': len(local)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    now = dt.datetime.now(dt.timezone.utc)
    try:
        env = credentials()
        result = mirror(args.archive, env)
        result.update(prune(env, now))
        result.update(status='verified', verifiedAt=now.isoformat(), prefix=PREFIX, retention={'localDays': 7, 'localMinimum': 3, 'externalDays': 30, 'externalMinimum': 7})
    except Exception as error:
        result = {'status': 'failed', 'checkedAt': now.isoformat(), 'reason': type(error).__name__}
        STATE.write_text(json.dumps(result, indent=2))
        raise SystemExit('OFFSITE_BACKUP_FAILED; see protected status and systemd failure alert')
    temporary = STATE.with_suffix('.partial')
    temporary.write_text(json.dumps(result, indent=2))
    temporary.replace(STATE)
    print(json.dumps(result))


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""Identify the one stable task of the explicitly associated Dokploy API."""
import json
import subprocess

APP_ID = '76gZMzgNE91jL716Qo9hk'
SERVICE = 'projeto-saas-delivery-dev-backend-api-oihlpm'


def select(app_name, service, containers):
    if app_name != SERVICE or service['Spec']['Name'] != SERVICE:
        raise ValueError('Dokploy application or service identity mismatch')
    if service['Spec']['Mode'].get('Replicated', {}).get('Replicas') != 1:
        raise ValueError('Expected exactly one replica')
    if service.get('UpdateStatus', {}).get('State') not in (None, 'completed'):
        raise ValueError('Service deployment in progress')
    matches = []
    for c in containers:
        labels = c['Config'].get('Labels') or {}
        if labels.get('com.docker.swarm.service.name') != SERVICE:
            continue
        if labels.get('com.docker.swarm.service.id') != service['ID'] or not c['State']['Running']:
            raise ValueError('Conflicting service identity')
        matches.append(c['Id'])
    if len(matches) != 1:
        raise ValueError('Expected exactly one running task')
    return matches[0]


def run(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()


def resolve():
    pg = run('docker', 'ps', '--filter', 'name=dokploy-postgres.1.', '--format', '{{.Names}}').splitlines()
    if len(pg) != 1:
        raise ValueError('Dokploy database identity ambiguous')
    query = "SELECT \"appName\" FROM application WHERE \"applicationId\"='" + APP_ID + "'"
    app = run('docker', 'exec', pg[0], 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'dokploy', '-d', 'dokploy', '-c', query)
    service = json.loads(run('docker', 'service', 'inspect', SERVICE))[0]
    ids = run('docker', 'ps', '--filter', 'label=com.docker.swarm.service.name=' + SERVICE, '-q').splitlines()
    containers = json.loads(run('docker', 'inspect', *ids)) if ids else []
    return select(app, service, containers)


if __name__ == '__main__':
    try:
        print(resolve())
    except Exception:
        raise SystemExit('API_IDENTITY_UNVERIFIED')

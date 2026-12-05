#!/usr/bin/env python3
"""Monitor the existing backup's external verification heartbeat and notify its owner."""
import argparse
import datetime as dt
from email.message import EmailMessage
import json
from pathlib import Path
import re
import smtplib
import ssl
import subprocess

ROOT = Path('/var/backups/pedehub-supabase-dev')


def check(now):
    data = json.loads((ROOT / 'offsite-status.json').read_text())
    if data.get('status') != 'verified':
        return False
    last = dt.datetime.fromisoformat(data['verifiedAt'])
    name = re.fullmatch(r'infra-dev01_(\d{8}T\d{6}Z)\.tar\.gz\.gpg', data.get('archive', ''))
    if not name:
        return False
    captured = dt.datetime.strptime(name[1], '%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc)
    return last.tzinfo is not None and all(dt.timedelta(0) <= now - value <= dt.timedelta(hours=30) for value in [last, captured])


def notify(test=False):
    now = dt.datetime.now(dt.timezone.utc)
    stamp = ROOT / 'last-failure-notification.json'
    if not test and stamp.exists():
        previous = dt.datetime.fromisoformat(json.loads(stamp.read_text())['sentAt'])
        if dt.timedelta(0) <= now - previous < dt.timedelta(hours=6):
            print('BACKUP_ALERT_THROTTLED')
            return
    raw = subprocess.check_output(['docker', 'inspect', 'projeto-saas-delivery-dev-supabase-swbhsd-auth-1'])
    env = dict(value.split('=', 1) for value in json.loads(raw)[0]['Config']['Env'] if '=' in value)
    message = EmailMessage()
    message['From'] = env['GOTRUE_SMTP_ADMIN_EMAIL']
    recipient = json.loads(Path('/root/.config/pedehub-infra-dev01/monitor.json').read_text())['recipient']
    if '\r' in recipient or '\n' in recipient or '@' not in recipient:
        raise ValueError('Invalid monitor recipient')
    message['To'] = recipient
    message['Subject'] = '[PedeHub DEV] ' + ('Teste do alerta de backup' if test else 'Falha ou atraso no backup externo')
    message.set_content('Teste controlado do monitoramento INFRA-DEV-01. Nenhuma falha real foi provocada.' if test else 'O backup externo do Supabase DEV falhou ou excedeu 30 horas sem verificação. Consulte pedehub-infra-dev01-backup.service, pedehub-infra-dev01-monitor.service e o status protegido na VPS. Nenhum segredo está incluído neste alerta.')
    port = int(env['GOTRUE_SMTP_PORT'])
    context = ssl.create_default_context()
    if port == 465:
        client = smtplib.SMTP_SSL(env['GOTRUE_SMTP_HOST'], port, timeout=20, context=context)
    else:
        client = smtplib.SMTP(env['GOTRUE_SMTP_HOST'], port, timeout=20)
        client.ehlo()
        client.starttls(context=context)
        client.ehlo()
    with client:
        client.login(env['GOTRUE_SMTP_USER'], env['GOTRUE_SMTP_PASS'])
        if client.send_message(message):
            raise RuntimeError('Backup alert recipient rejected')
    if not test:
        stamp.write_text(json.dumps({'sentAt': now.isoformat()}))
        stamp.chmod(0o600)
    print('BACKUP_ALERT_SMTP_ACCEPTED' + ('_TEST' if test else ''))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--notify', action='store_true')
    parser.add_argument('--test-alert', action='store_true')
    args = parser.parse_args()
    try:
        if args.notify or args.test_alert:
            notify(args.test_alert)
        elif not check(dt.datetime.now(dt.timezone.utc)):
            raise SystemExit('BACKUP_HEARTBEAT_UNHEALTHY')
        else:
            print('BACKUP_HEARTBEAT_VERIFIED')
    except Exception:
        raise SystemExit('BACKUP_MONITOR_FAILED; inspect protected configuration')


if __name__ == '__main__':
    main()

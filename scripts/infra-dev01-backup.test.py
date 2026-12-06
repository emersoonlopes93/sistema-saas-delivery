import datetime as dt
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


offsite = load('offsite', 'infra-dev01-offsite.py')
monitor = load('monitor', 'infra-dev01-monitor.py')
identity = load('identity', 'infra-dev01-api-identity.py')


class BackupSafetyTests(unittest.TestCase):
    def test_swarm_identity_and_rollouts(self):
        service = {'ID': 'svc', 'Spec': {'Name': identity.SERVICE, 'Mode': {'Replicated': {'Replicas': 1}}}}
        def container(cid, name=identity.SERVICE, sid='svc'):
            return {'Id': cid, 'State': {'Running': True}, 'Config': {'Labels': {'com.docker.swarm.service.name': name, 'com.docker.swarm.service.id': sid}}}
        official = container('old')
        preview = container('preview', 'preview-' + identity.SERVICE, 'other')
        self.assertEqual(identity.select(identity.SERVICE, service, [official]), 'old')
        self.assertEqual(identity.select(identity.SERVICE, service, [preview, official]), 'old')
        self.assertEqual(identity.select(identity.SERVICE, service, [container('new'), preview]), 'new')
        for app, candidates in [(identity.SERVICE, [preview]), ('wrong', [official]), (identity.SERVICE, [container('bad', sid='other')]), (identity.SERVICE, [official, container('new')])]:
            with self.assertRaises(ValueError):
                identity.select(app, service, candidates)
        with self.assertRaises(ValueError):
            identity.select(identity.SERVICE, {**service, 'UpdateStatus': {'State': 'updating'}}, [official])

    def test_retention_preserves_minimum_and_foreign_objects(self):
        now = dt.datetime(2026, 12, 5, tzinfo=dt.timezone.utc)
        old = ['infra-dev01_202601%02dT000000Z.tar.gz.gpg' % day for day in range(1, 11)]
        foreign = ['other-project_20260101.tar.gz.gpg', 'nested/' + old[0], '../' + old[0]]
        removed = offsite.retention_plan(old + foreign, now, 30, 7)
        self.assertEqual(removed, list(reversed(old[:3])))
        self.assertFalse(set(removed) & set(foreign))

    def test_recent_backups_survive_even_above_minimum(self):
        now = dt.datetime(2026, 12, 5, tzinfo=dt.timezone.utc)
        recent = ['infra-dev01_202612%02dT000000Z.tar.gz.gpg' % day for day in range(1, 6)]
        self.assertEqual(offsite.retention_plan(recent, now, 7, 3), [])

    def test_remote_path_cannot_escape_prefix(self):
        for name in ['../archive', 'other-project.gpg', 'nested/infra-dev01_20260101T000000Z.tar.gz.gpg']:
            with self.assertRaises(ValueError):
                offsite.remote(name)
        self.assertEqual(offsite.remote('infra-dev01_20261205T000000Z.tar.gz.gpg'), ':s3:backup/pedehub/supabase-dev/infra-dev01_20261205T000000Z.tar.gz.gpg')

    def test_corruption_blocks_external_io(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            file = root / 'infra-dev01_20261205T000000Z.tar.gz.gpg'
            file.write_bytes(b'corrupt')
            (root / (file.name + '.sha256')).write_text('0' * 64 + ' archive')
            with patch.object(offsite, 'ROOT', root), patch.object(offsite, 'run') as network:
                with self.assertRaisesRegex(RuntimeError, 'checksum'):
                    offsite.mirror(file, {})
                network.assert_not_called()

    def test_heartbeat_rejects_failed_stale_and_future_state(self):
        now = dt.datetime(2026, 12, 5, tzinfo=dt.timezone.utc)
        with tempfile.TemporaryDirectory() as directory, patch.object(monitor, 'ROOT', Path(directory)):
            file = Path(directory) / 'offsite-status.json'
            for state, ago, expected in [('verified', 1, True), ('failed', 1, False), ('verified', 31, False), ('verified', -1, False)]:
                file.write_text(json.dumps({'status': state, 'archive': 'infra-dev01_20261204T230000Z.tar.gz.gpg', 'verifiedAt': (now - dt.timedelta(hours=ago)).isoformat()}))
                self.assertEqual(monitor.check(now), expected)

    def test_rechecking_an_old_archive_cannot_hide_a_missing_daily_backup(self):
        now = dt.datetime(2026, 12, 5, tzinfo=dt.timezone.utc)
        with tempfile.TemporaryDirectory() as directory, patch.object(monitor, 'ROOT', Path(directory)):
            (Path(directory) / 'offsite-status.json').write_text(json.dumps({'status': 'verified', 'archive': 'infra-dev01_20260101T000000Z.tar.gz.gpg', 'verifiedAt': now.isoformat()}))
            self.assertFalse(monitor.check(now))


if __name__ == '__main__':
    unittest.main()

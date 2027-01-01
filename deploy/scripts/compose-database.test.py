"""Offline Compose contract checks. Uses only synthetic credentials; never starts services."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BASE = '1941b7e7862eb405ed44e0cc627b010a4eb1e48b'
with tempfile.TemporaryDirectory(prefix='herta-compose-') as temp:
    fixture = Path(temp)
    original = subprocess.check_output(['git', 'show', f'{BASE}:docker-compose.prod.yml'], cwd=ROOT)
    (fixture / 'baseline.yml').write_bytes(original)
    values = {}
    for line in (ROOT / '.env.production.example').read_text(encoding='utf-8').splitlines():
        if line and not line.startswith('#') and '=' in line:
            key, value = line.split('=', 1)
            values[key] = value or 'fixture'
    values.pop('HERTA_DATABASE_MODE', None)
    values.update(TEAM_SPLIT_RECOMMENDATION_SECRET='fixture', DISCORD_CLIENT_ID='fixture', DISCORD_CLIENT_SECRET='fixture', DISCORD_BOT_TOKEN='fixture')
    envfile = fixture / 'env'
    def render(file, changes=None, profiles=()):
        entries = {**values, **(changes or {})}
        envfile.write_text('\n'.join(f'{k}={v}' for k, v in entries.items()), encoding='utf-8')
        env = {k: v for k, v in os.environ.items() if k not in entries and k not in {'HERTA_DATABASE_MODE', 'HERTA_XP_EMITTER_ENABLED', 'HERTA_ACTIVITY_DAILY_SYNC_ENABLED', 'HERTA_MODERATION_ADMIN_SECRET', 'HERTA_SENRYU_ADMIN_SECRET', 'SAFE_BROWSING_API_KEY'}}
        profile_args = [arg for name in profiles for arg in ('--profile', name)]
        result = subprocess.run(['docker', 'compose', '--project-directory', str(ROOT), '--project-name', 'herta', '--env-file', str(envfile), '-f', str(file), *profile_args, 'config', '--format', 'json'], env=env, capture_output=True, text=True)
        if result.returncode:
            raise AssertionError('Synthetic Compose render failed: ' + result.stderr)
        return json.loads(result.stdout)
    baseline = render(fixture / 'baseline.yml')
    local = render(ROOT / 'docker-compose.prod.yml')
    migrator = local['services']['migrator']
    assert '$HERTA_DATABASE_MODE' in migrator.pop('entrypoint')[2]
    assert migrator['environment'].pop('HERTA_DATABASE_MODE') == 'local'
    baseline['services']['migrator'].pop('entrypoint', None)
    baseline = {k: v for k, v in baseline.items() if not k.startswith('x-')}
    local = {k: v for k, v in local.items() if not k.startswith('x-')}
    # New feature settings do not alter the database topology. Verify their
    # explicit default before excluding just these additions from old baseline.
    for name in ['studio', 'bot', 'worker']:
        assert local['services'][name]['environment'].pop('DAILY_BONUS_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('DAILY_BONUS_RESULT_CARD_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('DAILY_PARTICIPATION_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('DAILY_QUESTION_CARD_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('DAILY_RESULT_CARD_ENABLED') == 'false'
    # Achievement notification settings are not a database topology change.
    # The drain stays off by default; only an explicit env-file value enables it.
    assert local['services']['worker']['environment'].pop('ACHIEVEMENT_NOTIFICATIONS_ENABLED') == 'false'
    assert local['services']['worker']['environment'].pop('IVRM_API_DATABASE_URL') == values.get('IVRM_API_DATABASE_URL', '')
    # The bot receives the same ivrm_api URL for the XP emitter status
    # push (#1646). Same value as the worker; not a topology change.
    assert local['services']['bot']['environment'].pop('IVRM_API_DATABASE_URL') == values.get('IVRM_API_DATABASE_URL', '')
    assert local['services']['worker']['environment'].pop('IVRM_INTEGRATION_GUILD_ID') == values.get('IVRM_INTEGRATION_GUILD_ID', '')
    assert local['services']['worker']['environment'].pop('ACHIEVEMENT_NOTIFICATION_CHANNEL_ID') == values.get('ACHIEVEMENT_NOTIFICATION_CHANNEL_ID', '')
    # Achievement card API settings are not a database topology change.
    assert local['services']['worker']['environment'].pop('IVRM_WEB_API_BASE_URL') == values.get('IVRM_WEB_API_BASE_URL', '')
    assert local['services']['worker']['environment'].pop('HERTA_MBTI_SYNC_SECRET') == values.get('HERTA_MBTI_SYNC_SECRET', '')
    assert local['services']['worker']['environment'].pop('ACHIEVEMENT_NOTIFICATION_SCAN_INTERVAL_SECONDS') == '60'
    # Ticket bridge settings are not a database topology change. The bot
    # secret stays empty unless the operator env file provides it, and the
    # worker poller stays off by default. The worker receives the same
    # secret because its ticket poller signs attachment downloads with it.
    assert local['services']['bot']['environment'].pop('HERTA_TICKET_SECRET') == values.get('HERTA_TICKET_SECRET', '')
    assert local['services']['worker']['environment'].pop('HERTA_TICKET_SECRET') == values.get('HERTA_TICKET_SECRET', '')
    assert local['services']['worker']['environment'].pop('TICKET_DISCORD_POLLER_ENABLED') == 'false'
    assert local['services']['worker']['environment'].pop('IVRM_SERVICES_DATABASE_URL') == values.get('IVRM_SERVICES_DATABASE_URL', '')
    assert local['services']['worker']['environment'].pop('TICKET_DISCORD_POLLER_SCAN_INTERVAL_SECONDS') == '60'
    # Activity XP emitter flag is not a database topology change. It must
    # remain off by default; only an explicit env-file value enables it.
    assert local['services']['bot']['environment'].pop('HERTA_XP_EMITTER_ENABLED') == 'false'
    # Activity daily sync flag (quest board B7e) is not a database topology
    # change. It must remain off by default; only an explicit env-file value
    # enables it.
    assert local['services']['bot']['environment'].pop('HERTA_ACTIVITY_DAILY_SYNC_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('HERTA_POINTS_SECRET') == values.get('HERTA_POINTS_SECRET', '')
    # Minecraft control settings are not a database topology change.
    assert local['services']['bot']['environment'].pop('MINECRAFT_CONTROL_URL') == values.get('MINECRAFT_CONTROL_URL', '')
    assert local['services']['bot']['environment'].pop('MINECRAFT_CONTROL_SECRET') == values.get('MINECRAFT_CONTROL_SECRET', '')
    # Minecraft whitelist bot API secret is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_MINECRAFT_SYNC_SECRET') == values.get('HERTA_MINECRAFT_SYNC_SECRET', '')
    # Submission review bot API secret is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_REVIEW_BOT_SECRET') == values.get('HERTA_REVIEW_BOT_SECRET', '')
    # Deco gacha bot API secret is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_DECO_BOT_SECRET') == values.get('HERTA_DECO_BOT_SECRET', '')
    # Hoyolab checkin bot API secret is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_HOYOLAB_BOT_SECRET') == values.get('HERTA_HOYOLAB_BOT_SECRET', '')
    # Saved links bot API secret is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_SAVED_LINKS_BOT_SECRET') == values.get('HERTA_SAVED_LINKS_BOT_SECRET', '')
    # Valorant troll gacha bot API secret is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_TROLL_BOT_SECRET') == values.get('HERTA_TROLL_BOT_SECRET', '')
    # Submit bot API secret (member-applications) is not a database topology change.
    assert local['services']['bot']['environment'].pop('HERTA_SUBMIT_BOT_SECRET') == values.get('HERTA_SUBMIT_BOT_SECRET', '')
    # External game session relay secret (S1 #1245) is not a database
    # topology change. The API guard stays fail-closed while it is
    # unset; only an explicit env-file value enables the relay.
    assert local['services']['api']['environment'].pop('HERTA_EXTERNAL_GAME_SESSIONS_SECRET') == values.get('HERTA_EXTERNAL_GAME_SESSIONS_SECRET', '')
    # Phone chat relay settings (B1 #1291) are not a database topology
    # change. The secret stays empty unless the operator env file
    # provides it; the API guard stays fail-closed while it is unset.
    # The guild / thread scope lock values ride along and fall back to
    # the module defaults while unset.
    assert local['services']['api']['environment'].pop('HERTA_PHONE_CHAT_SECRET') == values.get('HERTA_PHONE_CHAT_SECRET', '')
    assert local['services']['api']['environment'].pop('HERTA_PHONE_CHAT_GUILD_ID') == values.get('HERTA_PHONE_CHAT_GUILD_ID', '')
    assert local['services']['api']['environment'].pop('HERTA_PHONE_CHAT_THREAD_ID') == values.get('HERTA_PHONE_CHAT_THREAD_ID', '')
    # Welcome admin API settings (S4 #1250) are not a database topology
    # change. The secret stays empty unless the operator env file
    # provides it; the API guard stays fail-closed while it is unset.
    # The bot internal API settings ride along for the channels /
    # test-send endpoints and fail closed the same way.
    assert local['services']['api']['environment'].pop('HERTA_WELCOME_ADMIN_SECRET') == values.get('HERTA_WELCOME_ADMIN_SECRET', '')
    # Moderation admin API settings (Epic #1238 S4) are not a database
    # topology change. The secret stays empty unless the operator env
    # file provides it; the API guard stays fail-closed while unset.
    assert local['services']['api']['environment'].pop('HERTA_MODERATION_ADMIN_SECRET') == values.get('HERTA_MODERATION_ADMIN_SECRET', '')
    # Senryu ranking projection API settings (S6 #1282) are not a
    # database topology change. The secret stays empty unless the
    # operator env file provides it; the API guard stays fail-closed
    # while it is unset.
    assert local['services']['api']['environment'].pop('HERTA_SENRYU_RANKING_SECRET') == values.get('HERTA_SENRYU_RANKING_SECRET', '')
    # Senryu admin API settings (S7b #1285) are not a database
    # topology change. The secret stays empty unless the operator
    # env file provides it; the API guard stays fail-closed while
    # it is unset.
    assert local['services']['api']['environment'].pop('HERTA_SENRYU_ADMIN_SECRET') == values.get('HERTA_SENRYU_ADMIN_SECRET', '')
    # Daily bonus card test-send admin API settings (#1273) are not a
    # database topology change. The API reuses the bot's existing
    # HERTA_POINTS_SECRET for HMAC auth; it stays empty unless the
    # operator env file provides it and the guard stays fail-closed.
    assert local['services']['api']['environment'].pop('HERTA_POINTS_SECRET') == values.get('HERTA_POINTS_SECRET', '')
    # Safe Browsing API key (Epic #1238 S1) is not a database topology
    # change. The key stays empty unless the operator env file provides
    # it; URL detection alone stays disabled while unset (fail-soft).
    assert local['services']['bot']['environment'].pop('SAFE_BROWSING_API_KEY') == values.get('SAFE_BROWSING_API_KEY', '')
    assert local['services']['api']['environment'].pop('BOT_HEALTH_URL') == values.get('BOT_HEALTH_URL', 'http://bot:3000/healthz')
    assert local['services']['api']['environment'].pop('BOT_INTERNAL_API_SECRET') == values.get('BOT_INTERNAL_API_SECRET', '')
    # Valorant portal API settings (S6) are not a database topology change.
    # The listener stays off by default; only an explicit env-file value
    # enables it. The listen host is fixed to 0.0.0.0 so nginx on the
    # compose network can reach it; the port is never published on the host.
    assert local['services']['bot']['environment'].pop('VALORANT_PORTAL_API_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('HERTA_PORTAL_API_SECRET') == values.get('HERTA_PORTAL_API_SECRET', '')
    assert local['services']['bot']['environment'].pop('VALORANT_PORTAL_API_HOST') == '0.0.0.0'
    assert local['services']['bot']['environment'].pop('VALORANT_PORTAL_API_PORT') == '3100'
    # New Year summary post settings (S5b) are not a database topology
    # change. The route rides on the same listener but stays off by
    # default; only an explicit env-file value enables it, and the
    # dedicated secret stays empty unless the operator provides it.
    assert local['services']['bot']['environment'].pop('NEW_YEAR_SUMMARY_POST_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('HERTA_NEW_YEAR_POST_SECRET') == values.get('HERTA_NEW_YEAR_POST_SECRET', '')
    # New Year summary test post settings (S5c) are not a database
    # topology change. The rehearsal route rides on the same listener
    # and also stays off by default; only an explicit env-file value
    # enables it.
    assert local['services']['bot']['environment'].pop('NEW_YEAR_SUMMARY_TEST_ENABLED') == 'false'
    # New Year opening announcement settings (S10) are not a database
    # topology change. The plain-text announcement route rides on the
    # same listener and also stays off by default; only an explicit
    # env-file value enables it. It is independent of the 1/9 summary
    # post flag.
    assert local['services']['bot']['environment'].pop('NEW_YEAR_ANNOUNCE_POST_ENABLED') == 'false'
    # Release notification settings are not a database topology change.
    # The sender stays off by default; only an explicit env-file value enables it.
    assert local['services']['bot']['environment'].pop('HERTA_RELEASE_NOTIFY_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('HERTA_RELEASE_NOTIFY_SECRET') == values.get('HERTA_RELEASE_NOTIFY_SECRET', '')
    # Voice provider configuration is not a database topology change.
    # It must remain fail-closed in every default/local deployment.
    assert local['services']['bot']['environment'].pop('VC_RECAP_TRANSCRIPTION_PROVIDER') == 'aws'
    assert local['services']['bot']['environment'].pop('VC_RECAP_OPENAI_AUDIO_CONSENT_READY') == 'false'
    assert local['services']['bot']['environment'].pop('VC_RECAP_OPENAI_SESSION_MAX_AUDIO_MINUTES') == '120'
    assert local['services']['bot']['environment'].pop('VC_RECAP_LOCAL_WHISPER_ENABLED') == 'false'
    assert local['services']['bot']['environment'].pop('VC_RECAP_LOCAL_WHISPER_TOKEN') == values['VC_RECAP_LOCAL_WHISPER_TOKEN']
    assert local['services']['bot']['environment'].pop('VC_RECAP_LOCAL_WHISPER_BACKEND') == 'python'
    assert local['services']['bot']['environment'].pop('VC_RECAP_NATIVE_WHISPER_ACCEPTED') == 'false'
    # Erasure ticket link (#750 method B) is not a database topology change.
    # It stays off by default; only an explicit env-file value enables it.
    assert local['services']['bot']['environment'].pop('VC_RECAP_ERASURE_TICKET_LINK_ENABLED') == 'false'
    assert 'whisper' not in local['services'], 'Opt-in Python Whisper must remain OFF by default'
    assert 'whisper-native' not in local['services'], 'Opt-in native Whisper must remain OFF by default'
    # Music (Lavalink) settings are not a database topology change. The
    # sidecar only exists under the opt-in `music` profile, and the bot
    # password stays empty unless the operator env file provides it.
    assert local['services']['bot']['environment'].pop('LAVALINK_HOST') == 'lavalink'
    assert local['services']['bot']['environment'].pop('LAVALINK_PORT') == '2333'
    assert local['services']['bot']['environment'].pop('LAVALINK_PASSWORD') == values.get('LAVALINK_PASSWORD', '')
    assert 'lavalink' not in local['services'], 'Opt-in Lavalink must remain OFF by default'
    assert local == baseline, 'Default-local topology changed beyond the mode guard'
    enabled = render(ROOT / 'docker-compose.prod.yml', {'DAILY_BONUS_ENABLED': 'true', 'HERTA_POINTS_SECRET': 'fixture-points'})
    assert enabled['services']['bot']['environment']['HERTA_POINTS_SECRET'] == 'fixture-points'
    assert 'HERTA_POINTS_SECRET' not in enabled['services']['studio']['environment']
    assert 'HERTA_POINTS_SECRET' not in enabled['services']['worker']['environment']
    external = render(ROOT / 'docker-compose.external.yml', {
        'HERTA_DATABASE_MODE': 'external', 'HERTA_DATABASE_PRIVATE_IP': '10.0.0.2',
        'HERTA_DATABASE_CA_FILE': str(fixture / 'ca.crt'), 'MIGRATION_DATABASE_URL': 'postgresql://migrator-fixture',
        'POSTGRES_DB': '', 'POSTGRES_USER': '', 'POSTGRES_PASSWORD': '',
    })
    assert 'postgres' not in external['services'] and 'postgres_data' not in external['volumes']
    for name, service in external['services'].items():
        assert 'postgres' not in service.get('depends_on', {})
        if name in ['api', 'studio', 'bot', 'worker', 'migrator']:
            hosts = service['extra_hosts']
            assert (hosts.get('ivrm-db-postgres.internal') == '10.0.0.2' if isinstance(hosts, dict) else 'ivrm-db-postgres.internal=10.0.0.2' in hosts)
            assert any(v['target'] == '/run/ivrm/postgresql-ca.crt' and v['read_only'] for v in service['volumes'])
        if name in ['api', 'studio', 'bot', 'worker']:
            assert 'MIGRATION_DATABASE_URL' not in service['environment']
            assert service['environment']['DATABASE_URL'] == values['DATABASE_URL']
    assert external['services']['migrator']['environment']['DATABASE_URL'] == 'postgresql://migrator-fixture'
    command = external['services']['migrator']['command'][2]
    assert 'migrate status' in command and 'migrate deploy' not in command and 'timeout 30' in command
    assert external['services']['bot']['depends_on']['migrator']['condition'] == 'service_completed_successfully'
    # Music profile contract (#1197): production deploys always activate the
    # `music` profile via herta_compose, so both production entrypoints must
    # render lavalink and yt-cipher under that profile, wired together, with
    # no host-published ports. Without this the sidecars silently stay on
    # stale containers while the rest of the deploy succeeds.
    def assert_music_services(rendered):
        services = rendered['services']
        assert 'lavalink' in services, 'lavalink missing under profile music'
        assert 'yt-cipher' in services, 'yt-cipher missing under profile music'
        lavalink = services['lavalink']
        cipher = services['yt-cipher']
        assert lavalink['profiles'] == ['music']
        assert cipher['profiles'] == ['music']
        assert lavalink['image'] == 'ghcr.io/lavalink-devs/lavalink:4.3.0'
        assert cipher['image'] == 'ghcr.io/kikkia/yt-cipher:master'
        assert cipher['pull_policy'] == 'always'
        assert 'yt-cipher' in lavalink['depends_on']
        # The remote cipher password must be the same value on both sides.
        assert cipher['environment']['API_TOKEN'] == lavalink['environment']['YT_CIPHER_PASSWORD']
        assert not lavalink.get('ports'), 'lavalink must not publish host ports'
        assert not cipher.get('ports'), 'yt-cipher must not publish host ports'
    assert_music_services(render(ROOT / 'docker-compose.prod.yml', profiles=('music',)))
    assert_music_services(render(ROOT / 'docker-compose.external.yml', {
        'HERTA_DATABASE_MODE': 'external', 'HERTA_DATABASE_PRIVATE_IP': '10.0.0.2',
        'HERTA_DATABASE_CA_FILE': str(fixture / 'ca.crt'), 'MIGRATION_DATABASE_URL': 'postgresql://migrator-fixture',
        'POSTGRES_DB': '', 'POSTGRES_USER': '', 'POSTGRES_PASSWORD': '',
    }, profiles=('music',)))
print('Compose local baseline and external isolation checks passed')

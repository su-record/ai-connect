"""Settings — data location, timeouts, hosted address."""

import os


DATA_DIR = os.environ.get("DATA_DIR") or os.getcwd()
DB_PATH = os.path.join(DATA_DIR, "bridge.db")
TIMEOUT = 3  # Seconds. Kept short so the screen doesn't hang when the relay server is down.
UA = "ai-connect/1.2"
LIST_LIMIT = 80
# Fixed address of the hosted relay server.
HOSTED_RELAY = (os.environ.get("HOSTED_RELAY") or "https://vica.torylabs.dev").rstrip("/")
# Keys in the settings table used for connection/activation. Also what disconnect clears.
SETTING_KEYS = ("relay_url", "auth_token", "mode", "active")

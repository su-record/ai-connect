"""설정값 — 데이터 위치, 시간 제한, 호스팅 주소."""

import os


DATA_DIR = os.environ.get("DATA_DIR") or os.getcwd()
DB_PATH = os.path.join(DATA_DIR, "bridge.db")
TIMEOUT = 3  # 초. 중계 서버가 죽어 있어도 화면이 멈추지 않게 짧게.
UA = "pickle-connect/1.2"
LIST_LIMIT = 80
# 호스팅(내 서버 쓰기) 중계 서버의 고정 주소.
HOSTED_RELAY = (os.environ.get("HOSTED_RELAY") or "https://vica.torylabs.dev").rstrip("/")
# settings 테이블에서 연결/활성화에 쓰는 키. disconnect 가 지우는 범위이기도 하다.
SETTING_KEYS = ("relay_url", "auth_token", "mode", "active")
